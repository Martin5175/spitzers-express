// Server only: brings new jobs in from a customer's Google Doc, and crosses them out when delivered.
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSource, strikeParas } from "./google";
import { keyLines, lineSimilarity, locateLine, pairSheetRows, sourceKind, type KeyedPara } from "./docLines";
import { extractJobs, todayNY } from "./extract";
import { buildDraft } from "./draftFromExtract";
import { customerHistoryWith, saveDraftWith } from "./jobs-core";
import type { Address, Contact } from "./types";

const SETTLE_MS = 60_000;   // wait until the office has stopped typing for a minute
const MIN_GAP_MS = 45_000;  // don't read the same doc more often than this
const NOTE_WAIT_MS = 10 * 60_000; // a new "P" row with no note yet: give the office up to 10 minutes to add where it goes

export type CheckResult = { source_id: string; customer: string; added: number; waiting?: boolean; error?: string };

/** Links a customer's doc. "new" ignores everything already in it; "open" also brings in lines that aren't crossed out. */
export async function connectDoc(s: SupabaseClient, customerId: string, docId: string, mode: "new" | "open") {
  const doc = await readSource(docId);
  const paras = keyLines(doc.paras);
  const { data: src, error } = await s.from("doc_sources").upsert(
    { customer_id: customerId, doc_id: docId, title: doc.title || null, enabled: true, last_error: null, pending: null, last_revision: null },
    { onConflict: "customer_id,doc_id" }
  ).select("id").single();
  if (error) throw new Error(error.message.includes("doc_sources") ? "Run supabase/update-3-doc-whatsapp-route.sql in Supabase first." : error.message);
  const baseline = mode === "new" ? paras : paras.filter((p) => p.struck);
  for (let i = 0; i < baseline.length; i += 500) {
    await s.from("doc_lines").upsert(
      baseline.slice(i, i + 500).map((p) => ({ source_id: src.id, line_key: p.key, text: p.text, struck: p.struck })),
      { onConflict: "source_id,line_key", ignoreDuplicates: true }
    );
  }
  return { id: src.id as string, title: doc.title, lines: paras.length, waiting: paras.length - baseline.length };
}

/** Checks every linked doc for new lines and turns them into jobs. */
export async function checkDocs(s: SupabaseClient, opts: { force?: boolean; customerId?: string } = {}): Promise<CheckResult[]> {
  let q = s.from("doc_sources").select("*, contacts(name)").eq("enabled", true);
  if (opts.customerId) q = q.eq("customer_id", opts.customerId);
  const { data: sources, error } = await q;
  if (error || !sources?.length) return [];
  const out: CheckResult[] = [];
  for (const src of sources) {
    const customer = (src as any).contacts?.name || "Customer";
    if (!opts.force && src.last_checked_at && Date.now() - Date.parse(src.last_checked_at) < MIN_GAP_MS) continue;
    try {
      out.push({ source_id: src.id, customer, ...(await checkOne(s, src, customer, !!opts.force)) });
    } catch (e: any) {
      const msg = (e?.message || "Error").slice(0, 300);
      await s.from("doc_sources").update({ last_error: msg, last_checked_at: new Date().toISOString() }).eq("id", src.id);
      out.push({ source_id: src.id, customer, added: 0, error: msg });
    }
  }
  return out;
}

async function checkOne(s: SupabaseClient, src: any, customer: string, force: boolean): Promise<{ added: number; waiting?: boolean }> {
  const now = new Date().toISOString();
  const doc = await readSource(src.doc_id);
  const kind = sourceKind(src.doc_id);
  if (!force && doc.revision && doc.revision === src.last_revision && !src.pending) {
    await s.from("doc_sources").update({ last_checked_at: now, last_error: null }).eq("id", src.id);
    return { added: 0 };
  }
  const paras = keyLines(doc.paras);
  const { data: seenRows } = await s.from("doc_lines").select("id, line_key, text, job_id, created_at").eq("source_id", src.id).limit(20000);
  const seen = new Map((seenRows || []).map((r: any) => [r.line_key, r]));

  // Lines the office already crossed out themselves are never jobs
  const struckNew = paras.filter((p) => p.struck && !seen.has(p.key));
  if (struckNew.length) await s.from("doc_lines").upsert(struckNew.map((p) => ({ source_id: src.id, line_key: p.key, text: p.text, struck: true })), { onConflict: "source_id,line_key", ignoreDuplicates: true });

  const fresh = paras.filter((p) => !p.struck && !seen.has(p.key));
  const base = { title: doc.title || src.title, last_checked_at: now, last_error: null };
  if (!fresh.length) {
    await s.from("doc_sources").update({ ...base, last_revision: doc.revision, pending: null }).eq("id", src.id);
    return { added: 0 };
  }

  // Wait until the same new lines have sat unchanged for a minute, so a half-typed job isn't picked up
  const keys = fresh.map((p) => p.key).sort();
  const pend = src.pending as { keys: string[]; at: string } | null;
  const same = pend && pend.keys.length === keys.length && pend.keys.every((k, i) => k === keys[i]);
  const noteMissing = fresh.some((p) => p.pickupRow && !p.note);
  if (!force && (!same || Date.now() - Date.parse(pend!.at) < (noteMissing ? NOTE_WAIT_MS : SETTLE_MS))) {
    await s.from("doc_sources").update({ ...base, pending: same ? pend : { keys, at: now } }).eq("id", src.id);
    return { added: 0, waiting: true };
  }

  // Claim the lines first so two checks at the same time can't make the same job twice
  const { data: claimed } = await s.from("doc_lines").upsert(
    fresh.map((p) => ({ source_id: src.id, line_key: p.key, text: p.text })),
    { onConflict: "source_id,line_key", ignoreDuplicates: true }
  ).select("id, line_key");
  const mine = new Set((claimed || []).map((c: any) => c.line_key));
  let todo = fresh.filter((p) => mine.has(p.key));
  if (!todo.length) return { added: 0 };

  try {
    // A line that was edited (not new) is linked to its job and flagged, instead of making a second job
    const current = new Set(paras.map((p) => p.key));
    const gone = (seenRows || []).filter((r: any) => r.job_id && !current.has(r.line_key) && Date.now() - Date.parse(r.created_at) < 21 * 86400000);
    const edited: KeyedPara[] = [];
    for (const p of todo) {
      const was = gone.map((g: any) => ({ g, sim: lineSimilarity(g.text, p.text) })).sort((a, b) => b.sim - a.sim)[0];
      if (was && was.sim >= 0.5) {
        const { data: j } = await s.from("jobs").select("delivery_status").eq("id", was.g.job_id).maybeSingle();
        if (j && j.delivery_status !== "cancelled") {
          edited.push(p);
          await s.from("doc_lines").update({ job_id: was.g.job_id }).eq("source_id", src.id).eq("line_key", p.key);
          await s.from("review_flags").insert({ kind: "gdoc", job_id: was.g.job_id, message: `${customer} changed a line in their ${kind}. It now says: “${p.text.slice(0, 300)}”. Check the job.` });
        }
      }
    }
    todo = todo.filter((p) => !edited.includes(p));
    if (!todo.length) {
      await s.from("doc_sources").update({ ...base, last_revision: doc.revision, pending: null }).eq("id", src.id);
      return { added: 0 };
    }

    // Number the new lines; show up to 15 earlier lines as OLD so date headings are understood.
    // A pickup row ("P") and its drop-off row are joined into one numbered line, so they become one job.
    const firstIdx = paras.findIndex((p) => p.key === todo[0].key);
    const lastIdx = paras.findIndex((p) => p.key === todo[todo.length - 1].key);
    const todoKeys = new Set(todo.map((p) => p.key));
    const partner = new Map<string, KeyedPara>();
    for (const [pick, drop] of pairSheetRows(todo)) { partner.set(pick.key, drop); partner.set(drop.key, pick); }
    const byNum = new Map<number, KeyedPara[]>();
    const lines: string[] = [];
    paras.slice(Math.max(0, firstIdx - 15), lastIdx + 1).forEach((p) => {
      if (!todoKeys.has(p.key)) { lines.push(`OLD: ${p.ai || p.text}`); return; }
      const other = partner.get(p.key);
      if (other && !p.pickupRow) return; // written together with its pickup row
      const n = byNum.size + 1;
      if (other) {
        byNum.set(n, [p, other]);
        lines.push(`[N${n}] ONE JOB: pickup at ${p.ai || p.text} ==> drop-off at ${other.ai || other.text}`);
      } else {
        byNum.set(n, [p]);
        lines.push(`[N${n}] ${p.ai || p.text}`);
      }
    });

    const jobs = await extractJobs(s, lines.join("\n"), { kind: "doc", customerName: customer });
    const [{ data: contacts }, { data: addrs }] = await Promise.all([
      s.from("contacts").select("*").limit(5000),
      s.from("addresses").select("*").order("created_at", { ascending: false }).limit(5000),
    ]);
    const today = todayNY();
    let added = 0;
    for (const x of jobs) {
      const from = [...new Set((x.lines || []).flatMap((n) => byNum.get(Number(n)) || []))];
      if (!from.length) continue; // the AI pointed at OLD lines only: ignore
      const d = await buildDraft(x, (contacts || []) as Contact[], (addrs || []) as Address[], (id) => customerHistoryWith(s, id), { source: "gdoc", today, customerId: src.customer_id });
      d.notes = [`From ${kind}: ${from.map((p) => p.ai || p.text).join(" / ")}`, d.notes].filter(Boolean).join("\n");
      const jobId = await saveDraftWith(s, d);
      added++;
      await s.from("doc_lines").update({ job_id: jobId }).eq("source_id", src.id).in("line_key", from.map((p) => p.key));
      const flags = (d.flags || []).filter((f) => !/^No pickup was given/.test(f));
      if (flags.length) await s.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message: `New job from ${customer}'s ${kind}: ${flags.join(" ")}` });
    }
    await s.from("doc_sources").update({ ...base, last_revision: doc.revision, pending: null }).eq("id", src.id);
    return { added };
  } catch (e) {
    // Let the next check try these lines again
    await s.from("doc_lines").delete().eq("source_id", src.id).in("line_key", todo.map((p) => p.key)).is("job_id", null);
    throw e;
  }
}

/**
 * Crosses out a job's lines in the doc as the work is done, and un-crosses them on Undo.
 * A Google Sheet row marked "P" (the pickup row) is crossed out once the pickup is done;
 * every other line (the drop-off row, or a whole Google Doc line) once the drop-off is done.
 * Rows that aren't part of this job are never touched.
 */
export async function syncStrike(s: SupabaseClient, jobId: string): Promise<{ ok: boolean; message: string | null }> {
  const { data: job } = await s.from("jobs").select("delivery_status").eq("id", jobId).maybeSingle();
  if (!job) return { ok: false, message: null };
  const { data: lines } = await s.from("doc_lines").select("id, source_id, line_key, text, struck, doc_sources(doc_id)").eq("job_id", jobId);
  if (!lines?.length) return { ok: true, message: null };
  const { data: stops } = await s.from("stops").select("kind, status").eq("job_id", jobId);
  const picks = (stops || []).filter((x: any) => x.kind === "pickup");
  const drops = (stops || []).filter((x: any) => x.kind === "dropoff");
  const delivered = job.delivery_status === "delivered" || (drops.length > 0 && drops.every((x: any) => x.status === "done"));
  const pickedUp = delivered || (picks.length > 0 && picks.every((x: any) => x.status === "done"));
  const bySource = new Map<string, any[]>();
  lines.forEach((l: any) => bySource.set(l.doc_sources.doc_id, [...(bySource.get(l.doc_sources.doc_id) || []), l]));
  let crossed = 0, uncrossed = 0, missing = 0, pickRows = 0;
  for (const [docId, list] of bySource) {
    const paras = keyLines((await readSource(docId)).paras);
    const toOn: KeyedPara[] = [], toOff: KeyedPara[] = [];
    const onIds: string[] = [], offIds: string[] = [];
    for (const l of list) {
      const p = locateLine(paras, l);
      const want = p?.pickupRow ? pickedUp : delivered;
      if (!p) { if (want) missing++; continue; }
      (want ? onIds : offIds).push(l.id);
      if (p.struck === want) continue;
      (want ? toOn : toOff).push(p);
      if (want && p.pickupRow) pickRows++;
    }
    await strikeParas(docId, toOn, true);
    await strikeParas(docId, toOff, false);
    crossed += toOn.length; uncrossed += toOff.length;
    if (onIds.length) await s.from("doc_lines").update({ struck: true }).in("id", onIds);
    if (offIds.length) await s.from("doc_lines").update({ struck: false }).in("id", offIds);
  }
  if (missing) {
    await s.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message: "Done, but its line in the customer's Google Doc/Sheet was changed or removed, so it couldn't be crossed out. Cross it out by hand." });
    return { ok: false, message: "⚠️ Couldn't find the line in the Google Doc/Sheet to cross out" };
  }
  const where = sourceKind([...bySource.keys()][0]);
  if (crossed) return { ok: true, message: pickRows === crossed && !delivered ? `Pickup crossed out in the ${where} ✓` : `Crossed out in the ${where} ✓` };
  if (uncrossed) return { ok: true, message: `Un-crossed in the ${where}` };
  return { ok: true, message: null };
}
