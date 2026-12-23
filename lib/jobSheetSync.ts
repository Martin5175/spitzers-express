// Server only: turns rows of a customer's Jobs tab into jobs and keeps the Status column true.
import { createHash, randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { batchSheet, getSheet } from "./google";
import {
  changedFields, jobDay, matchRows, packFields, phoneColumnRequests, planWrites, priceOf, readJobRows, ROW_KEY, rowProblem, setupRequests, SKIP_ID, started,
  unpackFields, wantsCancel, writeRequests, type JobState, type RowMatch, type SheetFields, type SheetRow,
} from "./jobSheet";
import { customerHistoryWith, saveDraftWith, type Draft, type DraftStop } from "./jobs-core";
import { detectArea } from "./areas";
import { norm } from "./match";
import { suggestPrice, patternKey } from "./suggest";
import { crossByStopKey } from "./sheetInvite";
import { todayNY } from "./extract";
import type { Address, Contact } from "./types";

const SETTLE_MS = 60_000;  // a row must sit unchanged this long, so a half-typed row isn't read
const LOCK_MS = 120_000;   // a check that died lets go after this long
const LOCK_KEY = "lock";
const REMOVED_DAYS = 21;

export type JobSheetResult = { added: number; changed: number; waiting?: boolean; problems: string[] };
type Known = { line: string; fields: string; job_id: string; created_at: string; job: JobState };

/** Every row of a query (Supabase gives at most 1,000 at a time). */
export async function fetchAll<T = any>(page: (from: number, to: number) => PromiseLike<{ data: any; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if ((data || []).length < 1000) return out;
  }
}

async function readRows(bookId: string): Promise<SheetRow[]> {
  const rows = readJobRows(await getSheet(bookId));
  if (!rows) throw new Error("The Jobs tab or its headings were changed. Put the headings back, or set up the Jobs tab again.");
  return rows;
}

async function loadKnown(s: SupabaseClient, sourceId: string): Promise<{ jobs: Map<string, Known>; busy: Set<string>; stale: string[] }> {
  const lines = await fetchAll((a, b) => s.from("doc_lines").select("id, line_key, text, job_id, created_at").eq("source_id", sourceId).like("line_key", `${ROW_KEY}%`).order("id").range(a, b));
  const ids = [...new Set(lines.map((l: any) => l.job_id).filter(Boolean))] as string[];
  const state = new Map<string, JobState>();
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  await Promise.all(chunks.map(async (c) => {
    const { data, error } = await s.from("jobs").select("id, delivery_status, job_date, stops(kind, status, completed_at)").in("id", c);
    if (error) throw new Error(error.message);
    (data || []).forEach((j: any) => state.set(j.id, { ...j, stops: j.stops || [] }));
  }));
  const jobs = new Map<string, Known>();
  const busy = new Set<string>(), stale: string[] = [];
  for (const l of lines as any[]) {
    const id = l.line_key.slice(ROW_KEY.length);
    const job = l.job_id && state.get(l.job_id);
    if (job) jobs.set(id, { line: l.id, fields: l.text, job_id: l.job_id, created_at: l.created_at, job });
    else if (Date.now() - Date.parse(l.created_at) > LOCK_MS) stale.push(l.id); // a check stopped halfway: try that row again
    else busy.add(id);
  }
  return { jobs, busy, stale };
}

const match = (rows: SheetRow[], known: Map<string, Known>) => matchRows(rows, new Map([...known].map(([id, k]) => [id, k.fields])));
const states = (known: Map<string, Known>) => new Map([...known].map(([id, k]) => [id, k.job]));

async function crossesByStop(s: SupabaseClient, customerId: string): Promise<boolean> {
  const { data, error } = await s.from("app_settings").select("value").eq("key", crossByStopKey(customerId)).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.value === "on";
}

/**
 * Makes the Status column and the cross-outs match the app.
 * A cross-out can set off a message in the customer's own system that can't be taken back. So right before crossing
 * anything out, both the sheet and the jobs are read again: never from an older look, which an Undo, a sorted sheet
 * or an added row may have made wrong. Afterwards the sheet is read once more to put right anything that still moved.
 */
async function writeBack(s: SupabaseClient, sourceId: string, bookId: string, onlyJobs: boolean, byStop: boolean, first?: { rows: SheetRow[]; known: Map<string, Known> }) {
  let look = first, fresh = false;
  for (let round = 0; round < 4; round++) {
    if (!look) {
      // the sheet is read last, so as little time as possible passes before writing
      const { jobs: known } = await loadKnown(s, sourceId);
      look = { known, rows: await readRows(bookId) };
      fresh = true;
    }
    const w = planWrites(match(look.rows, look.known), states(look.known), todayNY(), { onlyJobs, byStop });
    if (!w.cells.length && !w.strikes.length) break;
    if (fresh || !w.strikes.some((x) => x.on)) await batchSheet(bookId, writeRequests(w.cells, w.strikes));
    look = undefined;
  }
}

/** After a stop is done or undone: updates this sheet's Status column now. */
export async function pushJobSheet(s: SupabaseClient, sourceId: string, bookId: string, jobId: string): Promise<{ found: boolean; state: JobState | null }> {
  const { data: src, error } = await s.from("doc_sources").select("customer_id").eq("id", sourceId).single();
  if (error) throw new Error(error.message);
  await writeBack(s, sourceId, bookId, true, await crossesByStop(s, src.customer_id));
  const [{ jobs }, rows] = await Promise.all([loadKnown(s, sourceId), readRows(bookId)]);
  const mine = [...jobs].find(([, k]) => k.job_id === jobId);
  return { found: !!mine && rows.some((r) => r.id === mine[0]), state: mine ? mine[1].job : null };
}

async function flagOnce(s: SupabaseClient, jobId: string, message: string) {
  const { data } = await s.from("review_flags").select("id").eq("job_id", jobId).eq("message", message).limit(1);
  if (!data?.length) await s.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message });
}

/** Adds the Jobs tab if it isn't there. updated: the tab was there and got the phone columns. */
export async function setupJobSheet(bookId: string): Promise<{ title: string; created: boolean; updated: boolean }> {
  const book = await getSheet(bookId);
  const title = book.properties?.title || "Google Sheet";
  if (readJobRows(book)) {
    const add = phoneColumnRequests(book);
    await batchSheet(bookId, add);
    return { title, created: false, updated: add.length > 0 };
  }
  await batchSheet(bookId, setupRequests(book, randomInt(1, 2 ** 31 - 1)));
  return { title, created: true, updated: false };
}

/** The job already made for this Job #, e.g. when the sheet was unlinked and linked again. */
async function jobByNumber(s: SupabaseClient, customerId: string, id: string): Promise<string | null> {
  const { data, error } = await s.from("jobs").select("id").eq("customer_id", customerId).eq("source", "gdoc").ilike("notes", `%${jobNote(id)}%`).limit(1);
  if (error) throw new Error(error.message);
  return data?.[0]?.id || null;
}
const jobNote = (id: string) => `From Google Sheet, job ${id}`;

/** "Only new rows from now": rows already there get "-" as their Job #, which means leave alone. */
export async function skipExisting(s: SupabaseClient, sourceId: string, bookId: string, customerId: string) {
  const { jobs } = await loadKnown(s, sourceId);
  const old: RowMatch[] = [];
  for (const m of match(await readRows(bookId), jobs)) {
    if (m.kind === "new" && !(m.id && (await jobByNumber(s, customerId, m.id)))) old.push(m);
  }
  await batchSheet(bookId, writeRequests(old.flatMap(({ row }) => [
    { sheetId: row.sheetId, row: row.row, col: row.idCol, value: SKIP_ID },
    { sheetId: row.sheetId, row: row.row, col: row.statusCol, value: "Not sent (was here before linking). To send it, clear the Job #" },
  ]), []));
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newId = () => "SE-" + Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
const print = (row: SheetRow) => createHash("sha1").update(`${row.id}|${packFields(row.fields)}`).digest("hex").slice(0, 16);
const rowName = (row: SheetRow) => `Row ${row.row + 1}`;

export async function checkJobSheet(s: SupabaseClient, src: any, customer: string, force: boolean): Promise<JobSheetResult> {
  // One check at a time per sheet, so a row can't become two jobs
  // (doc_lines allows each key once per sheet, so only one check can hold the "lock" line)
  await s.from("doc_lines").delete().eq("source_id", src.id).eq("line_key", LOCK_KEY).lt("created_at", new Date(Date.now() - LOCK_MS).toISOString());
  const { data: lock, error } = await s.from("doc_lines").upsert({ source_id: src.id, line_key: LOCK_KEY, text: "" }, { onConflict: "source_id,line_key", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  if (!lock?.length) return { added: 0, changed: 0, waiting: true, problems: [] };
  let seen: Record<string, number> = src.pending?.seen || {};
  try {
    const r = await runCheck(s, src, customer, force, seen);
    seen = r.seen;
    return r.result;
  } finally {
    await s.from("doc_sources").update({ pending: { seen } }).eq("id", src.id);
    await s.from("doc_lines").delete().eq("id", lock[0].id);
  }
}

async function runCheck(s: SupabaseClient, src: any, customer: string, force: boolean, before: Record<string, number>) {
  const bookId = String(src.doc_id).slice(6);
  const today = todayNY(), now = Date.now();
  let rows = await readRows(bookId);
  let { jobs: known, busy, stale } = await loadKnown(s, src.id);
  if (stale.length) await s.from("doc_lines").delete().in("id", stale).is("job_id", null);
  const matches = match(rows, known);

  const seen: Record<string, number> = {};
  const settled = (row: SheetRow) => { const k = print(row); seen[k] = before[k] || now; return force || now - seen[k] >= SETTLE_MS; };
  const problems: string[] = [];
  let added = 0, changed = 0, waiting = false, failure: Error | null = null;
  const ready: { m: Extract<RowMatch, { kind: "new" }>; id: string }[] = [];

  for (const m of matches) {
    if (m.kind === "skip") continue;
    const { row } = m;
    const problem = rowProblem(row.fields, today);
    if (m.kind === "new") {
      if (busy.has(row.id) || wantsCancel(row.status)) continue;
      const ok = settled(row);
      if (problem) { if (ok) problems.push(`${rowName(row)}: ${problem}`); }
      else if (ok) ready.push({ m, id: m.id || newId() });
      else waiting = true;
      continue;
    }
    const k = known.get(m.id)!;
    if (wantsCancel(row.status) && !["cancelled", "delivered"].includes(k.job.delivery_status)) {
      if (started(k.job)) await flagOnce(s, k.job_id, `${customer} asked to cancel this job in their Google Sheet, but it was already picked up. Call them.`);
      else {
        const { error } = await s.from("jobs").update({ delivery_status: "cancelled" }).eq("id", k.job_id).eq("delivery_status", "upcoming");
        if (error) throw new Error(error.message);
        await flagOnce(s, k.job_id, `${customer} cancelled this job in their Google Sheet.`);
        changed++;
      }
      continue;
    }
    if (!m.changed || ["cancelled", "delivered"].includes(k.job.delivery_status)) continue;
    const ok = settled(row);
    if (problem) { if (ok) problems.push(`${rowName(row)}: ${problem}`); continue; }
    if (!ok) { waiting = true; continue; }
    const was = unpackFields(k.fields);
    if (!was || started(k.job) || !(await updateJob(s, k.job_id, was, row.fields, today))) {
      await flagOnce(s, k.job_id, `${customer} changed this job's row in their Google Sheet, but the job was not updated. Row ${row.row + 1} now says: ${describe(row.fields)}`);
      problems.push(`${rowName(row)}: changed after pickup, job not updated`);
      continue;
    }
    const { error } = await s.from("doc_lines").update({ text: packFields(row.fields) }).eq("id", k.line);
    if (error) throw new Error(error.message);
    changed++;
  }

  // A row that disappeared: never guess, tell the driver
  const present = new Set(matches.map((m) => (m.kind === "job" ? m.id : "")));
  for (const [id, k] of known) {
    if (present.has(id) || ["cancelled", "delivered"].includes(k.job.delivery_status) || now - Date.parse(k.created_at) > REMOVED_DAYS * 86400000) continue;
    await flagOnce(s, k.job_id, `${customer} removed this job's row from their Google Sheet. The job is still on the route. Cancel it if it isn't needed.`);
  }

  if (ready.length) {
    // Write the Job #s, then read back: only a row that really carries its number becomes a job
    await batchSheet(bookId, writeRequests(ready.filter((r) => r.m.row.id !== r.id).map(({ m, id }) => ({ sheetId: m.row.sheetId, row: m.row.row, col: m.row.idCol, value: id })), []));
    rows = await readRows(bookId);
    const wrong: SheetRow[] = [];
    const [contacts, addrs, history] = await Promise.all([
      fetchAll<Contact>((a, b) => s.from("contacts").select("*").order("id").range(a, b)),
      fetchAll<Address>((a, b) => s.from("addresses").select("*").order("id").range(a, b)),
      customerHistoryWith(s, src.customer_id),
    ]);
    for (const { m, id } of ready) {
      const here = rows.filter((r) => r.id === id);
      if (here.length !== 1 || packFields(here[0].fields) !== packFields(m.row.fields)) { wrong.push(...here); waiting = true; continue; }
      const { data: claim } = await s.from("doc_lines").upsert({ source_id: src.id, line_key: ROW_KEY + id, text: packFields(m.row.fields) }, { onConflict: "source_id,line_key", ignoreDuplicates: true }).select("id");
      if (!claim?.length) continue;
      try {
        const existing = m.id ? await jobByNumber(s, src.customer_id, id) : null;
        if (existing) {
          const { error } = await s.from("doc_lines").update({ job_id: existing }).eq("id", claim[0].id);
          if (error) throw new Error(error.message);
          continue;
        }
        const d = draftFromRow(m.row.fields, { today, id, customerId: src.customer_id, contacts, addrs, history });
        const jobId = await saveDraftWith(s, d);
        const { error } = await s.from("doc_lines").update({ job_id: jobId }).eq("id", claim[0].id);
        if (error) { await s.from("jobs").delete().eq("id", jobId); throw new Error(error.message); }
        added++;
        if (d.flags?.length) await flagOnce(s, jobId, `New job from ${customer}'s Google Sheet (${id}): ${d.flags.join(" ")}`);
      } catch (e: any) {
        await s.from("doc_lines").delete().eq("id", claim[0].id).is("job_id", null);
        failure = new Error(`${rowName(m.row)} couldn't be saved: ${e?.message || "error"}`);
      }
    }
    if (wrong.length) await batchSheet(bookId, writeRequests(wrong.map((r) => ({ sheetId: r.sheetId, row: r.row, col: r.idCol, value: "" })), []));
  }

  if (ready.length || changed) { ({ jobs: known } = await loadKnown(s, src.id)); rows = await readRows(bookId); }
  await writeBack(s, src.id, bookId, false, await crossesByStop(s, src.customer_id), { rows, known });
  if (failure) throw failure;
  return { seen, result: { added, changed, waiting, problems } as JobSheetResult };
}

const describe = (f: SheetFields) => `${f.date}, from ${[f.pickupName, f.pickupAddress, f.pickupPhone].filter(Boolean).join(", ")} to ${[f.dropoffName, f.dropoffAddress, f.dropoffPhone].filter(Boolean).join(", ")}${f.items ? `, ${f.items}` : ""}${f.notes ? ` (${f.notes})` : ""}`;

/** What the driver sees on a stop: the name and phone exactly as written, and the notes. */
const stopNote = (name: string, linked: boolean, notes: string, phone: string) => [name && !linked ? `Name: ${name}` : "", phone ? `Phone: ${phone}` : "", notes].filter(Boolean).join(" · ");

/**
 * A saved contact is linked only when it is certainly the same one: the exact name, only one with that name,
 * and this address is saved on it. Otherwise the name is just shown, so nobody else can get the text.
 */
function contactFor(name: string, address: string, customerId: string, contacts: Contact[], addrs: Address[]): string | null {
  const n = norm(name);
  if (!n) return null;
  const same = contacts.filter((c) => [c.name, ...(c.aliases || [])].some((x) => norm(x) === n));
  if (same.length !== 1) return null;
  if (same[0].id === customerId) return customerId;
  return addrs.some((a) => a.contact_id === same[0].id && norm(a.line) === norm(address)) ? same[0].id : null;
}

function draftFromRow(f: SheetFields, o: { today: string; id: string; customerId: string; contacts: Contact[]; addrs: Address[]; history: Awaited<ReturnType<typeof customerHistoryWith>> }): Draft {
  const stop = (kind: "pickup" | "dropoff", name: string, address: string, phone: string): DraftStop => {
    const contact_id = contactFor(name, address, o.customerId, o.contacts, o.addrs);
    return { kind, contact_id, address_id: null, address_text: address, area: detectArea(address), instructions: stopNote(name, !!contact_id, f.notes, phone) };
  };
  const stops = [stop("pickup", f.pickupName, f.pickupAddress, f.pickupPhone), stop("dropoff", f.dropoffName, f.dropoffAddress, f.dropoffPhone)];
  const flags: string[] = [];
  let price = f.price ? String(priceOf(f.price)) : "";
  if (!price) {
    // Only the price of this very trip, never a guess from another one
    const same = o.history.jobs.filter((j) => j.stops.length === 2 && j.stops.every((x, i) => x.kind === stops[i].kind && norm(x.address_text) === norm(stops[i].address_text)));
    const p = suggestPrice(same[0] ? patternKey(same[0].stops) : "", same, [], o.history.preferred);
    if (p) price = String(p.amount); else flags.push("No price was given.");
  }
  const day = jobDay(f.date, o.today);
  return {
    job_date: "day" in day ? day.day : o.today, customer_id: o.customerId, description: f.items, notes: jobNote(o.id),
    price, invoice_requested: false, stops, flags, source: "gdoc",
  };
}

/** Puts the office's change into the job. Only what changed in the row, so the driver's own edits stay. false = can't be done safely. */
async function updateJob(s: SupabaseClient, jobId: string, was: SheetFields, now: SheetFields, today: string): Promise<boolean> {
  const { data: j, error } = await s.from("jobs").select("*, stops(*)").eq("id", jobId).single();
  if (error) throw new Error(error.message);
  const list = [...(j.stops || [])].sort((a: any, b: any) => a.seq - b.seq);
  if (list.length !== 2 || list[0].kind !== "pickup" || list[1].kind !== "dropoff" || list.some((x: any) => x.status === "done")) return false;
  const diff = new Set<string>(changedFields(was, now));
  const stops: DraftStop[] = list.map((st: any, i: number) => {
    const [nameKey, addrKey, phoneKey] = i === 0 ? (["pickupName", "pickupAddress", "pickupPhone"] as const) : (["dropoffName", "dropoffAddress", "dropoffPhone"] as const);
    const d: DraftStop = { id: st.id, kind: st.kind, contact_id: st.contact_id, address_id: st.address_id, address_text: st.address_text || "", area: st.area, instructions: st.instructions || "" };
    if (diff.has(addrKey)) { d.address_text = now[addrKey]; d.address_id = null; d.area = detectArea(now[addrKey]); }
    if (diff.has(nameKey) || diff.has(addrKey) || diff.has("notes") || diff.has(phoneKey)) {
      if (diff.has(nameKey) || diff.has(addrKey)) d.contact_id = null; // may be someone else now
      d.instructions = stopNote(now[nameKey], !!d.contact_id, now.notes, now[phoneKey]);
    }
    return d;
  });
  const day = jobDay(now.date, today);
  await saveDraftWith(s, {
    id: jobId, job_date: diff.has("date") && "day" in day ? day.day : j.job_date, customer_id: j.customer_id,
    description: diff.has("items") ? now.items : j.description || "", notes: j.notes || "",
    price: diff.has("price") && now.price ? String(priceOf(now.price)) : j.price == null ? "" : String(j.price),
    invoice_requested: j.invoice_requested, stops,
  });
  return true;
}
