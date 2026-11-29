// Server only: brings new jobs in from a customer's Google Doc, and crosses them out when delivered.
import type { SupabaseClient } from "@supabase/supabase-js";
import { getDoc, setStrike } from "./google";
import { keyLines, lineSimilarity, locateLine, paragraphsFromDoc, type KeyedPara } from "./docLines";
import { extractJobs, todayNY } from "./extract";
import { buildDraft } from "./draftFromExtract";
import { customerHistoryWith, saveDraftWith } from "./jobs-core";
import type { Address, Contact } from "./types";

const SETTLE_MS = 60_000;   // wait until the office has stopped typing for a minute
const MIN_GAP_MS = 45_000;  // don't read the same doc more often than this

export type CheckResult = { source_id: string; customer: string; added: number; waiting?: boolean; error?: string };

/** Links a customer's doc. "new" ignores everything already in it; "open" also brings in lines that aren't crossed out. */
export async function connectDoc(s: SupabaseClient, customerId: string, docId: string, mode: "new" | "open") {
  const doc = await getDoc(docId);
  const paras = keyLines(paragraphsFromDoc(doc));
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
  return { id: src.id as string, title: (doc.title as string) || "Google Doc", lines: paras.length, waiting: paras.length - baseline.length };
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
  const doc = await getDoc(src.doc_id);
  if (!force && doc.revisionId && doc.revisionId === src.last_revision && !src.pending) {
    await s.from("doc_sources").update({ last_checked_at: now, last_error: null }).eq("id", src.id);
    return { added: 0 };
  }
  const paras = keyLines(paragraphsFromDoc(doc));
  const { data: seenRows } = await s.from("doc_lines").select("id, line_key, text, job_id, created_at").eq("source_id", src.id).limit(20000);
  const seen = new Map((seenRows || []).map((r: any) => [r.line_key, r]));

  // Lines the office already crossed out themselves are never jobs
  const struckNew = paras.filter((p) => p.struck && !seen.has(p.key));
  if (struckNew.length) await s.from("doc_lines").upsert(struckNew.map((p) => ({ source_id: src.id, line_key: p.key, text: p.text, struck: true })), { onConflict: "source_id,line_key", ignoreDuplicates: true });

  const fresh = paras.filter((p) => !p.struck && !seen.has(p.key));
  const base = { title: doc.title || src.title, last_checked_at: now, last_error: null };
  if (!fresh.length) {
    await s.from("doc_sources").update({ ...base, last_revision: doc.revisionId || null, pending: null }).eq("id", src.id);
    return { added: 0 };
  }

  // Wait until the same new lines have sat unchanged for a minute, so a half-typed job isn't picked up
  const keys = fresh.map((p) => p.key).sort();
  const pend = src.pending as { keys: string[]; at: string } | null;
  const same = pend && pend.keys.length === keys.length && pend.keys.every((k, i) => k === keys[i]);
  if (!force && (!same || Date.now() - Date.parse(pend!.at) < SETTLE_MS)) {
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
          await s.from("review_flags").insert({ kind: "gdoc", job_id: was.g.job_id, message: `${customer} changed a line in their Google Doc. It now says: “${p.text.slice(0, 300)}”. Check the job.` });
        }
      }
    }
    todo = todo.filter((p) => !edited.includes(p));
    if (!todo.length) {
      await s.from("doc_sources").update({ ...base, last_revision: doc.revisionId || null, pending: null }).eq("id", src.id);
      return { added: 0 };
    }

    // Number the new lines; show up to 15 earlier lines as OLD so date headings are understood
    const firstIdx = paras.findIndex((p) => p.key === todo[0].key);
    const lastIdx = paras.findIndex((p) => p.key === todo[todo.length - 1].key);
    const todoKeys = new Set(todo.map((p) => p.key));
    const num = new Map<string, number>();
    const lines: string[] = [];
    paras.slice(Math.max(0, firstIdx - 15), lastIdx + 1).forEach((p) => {
      if (todoKeys.has(p.key)) { num.set(p.key, num.size + 1); lines.push(`[N${num.size}] ${p.text}`); }
      else lines.push(`OLD: ${p.text}`);
    });
    const byNum = new Map([...num].map(([k, n]) => [n, todo.find((p) => p.key === k)!]));

    const jobs = await extractJobs(s, lines.join("\n"), { kind: "doc", customerName: customer });
    const [{ data: contacts }, { data: addrs }] = await Promise.all([
      s.from("contacts").select("*").limit(5000),
      s.from("addresses").select("*").order("created_at", { ascending: false }).limit(5000),
    ]);
    const today = todayNY();
    let added = 0;
    for (const x of jobs) {
      const from = (x.lines || []).map((n) => byNum.get(Number(n))).filter(Boolean) as KeyedPara[];
      if (!from.length) continue; // the AI pointed at OLD lines only: ignore
      const d = await buildDraft(x, (contacts || []) as Contact[], (addrs || []) as Address[], (id) => customerHistoryWith(s, id), { source: "gdoc", today, customerId: src.customer_id });
      d.notes = [`From Google Doc: ${from.map((p) => p.text).join(" / ")}`, d.notes].filter(Boolean).join("\n");
      const jobId = await saveDraftWith(s, d);
      added++;
      await s.from("doc_lines").update({ job_id: jobId }).eq("source_id", src.id).in("line_key", from.map((p) => p.key));
      const flags = (d.flags || []).filter((f) => !/^No pickup was given/.test(f));
      if (flags.length) await s.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message: `New job from ${customer}'s Google Doc: ${flags.join(" ")}` });
    }
    await s.from("doc_sources").update({ ...base, last_revision: doc.revisionId || null, pending: null }).eq("id", src.id);
    return { added };
  } catch (e) {
    // Let the next check try these lines again
    await s.from("doc_lines").delete().eq("source_id", src.id).in("line_key", todo.map((p) => p.key)).is("job_id", null);
    throw e;
  }
}

/** Crosses out a job's lines in the doc when it's delivered, and un-crosses them if the delivery is undone. */
export async function syncStrike(s: SupabaseClient, jobId: string): Promise<{ ok: boolean; message: string | null }> {
  const { data: job } = await s.from("jobs").select("delivery_status").eq("id", jobId).maybeSingle();
  if (!job) return { ok: false, message: null };
  const { data: lines } = await s.from("doc_lines").select("id, source_id, line_key, text, struck, doc_sources(doc_id)").eq("job_id", jobId);
  if (!lines?.length) return { ok: true, message: null };
  const on = job.delivery_status === "delivered";
  const bySource = new Map<string, any[]>();
  lines.forEach((l: any) => bySource.set(l.doc_sources.doc_id, [...(bySource.get(l.doc_sources.doc_id) || []), l]));
  let changed = 0, missing = 0;
  for (const [docId, list] of bySource) {
    const paras = keyLines(paragraphsFromDoc(await getDoc(docId)));
    const ranges: { start: number; end: number }[] = [];
    const ids: string[] = [];
    for (const l of list) {
      const p = locateLine(paras, l);
      if (!p) { if (on) missing++; continue; }
      if (p.struck === on) { ids.push(l.id); continue; }
      ranges.push({ start: p.start, end: p.end });
      ids.push(l.id);
    }
    await setStrike(docId, ranges, on);
    changed += ranges.length;
    if (ids.length) await s.from("doc_lines").update({ struck: on }).in("id", ids);
  }
  if (missing && on) {
    await s.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message: "Delivered, but the line in the Google Doc was changed or removed, so it couldn't be crossed out. Cross it out by hand." });
    return { ok: false, message: "⚠️ Couldn't find the line in the Google Doc to cross out" };
  }
  if (!changed) return { ok: true, message: null };
  return { ok: true, message: on ? "Crossed out in the Google Doc ✓" : "Un-crossed in the Google Doc" };
}
