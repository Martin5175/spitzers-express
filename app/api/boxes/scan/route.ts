import { after, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, requireUser } from "@/lib/supabase-server";
import { appUrl, flushEvents, moveStopsToDay, syncShipments, type BoxRow } from "@/lib/shipments";
import { readLabels } from "@/lib/boxRead";
import { refreshJobStatusWith } from "@/lib/jobs-core";
import { cleanBoxId, missingNumbers, prettyBoxId, weekdayOf } from "@/lib/shipments-core";
import { todayNY } from "@/lib/extract";

export const runtime = "nodejs";
export const maxDuration = 30;

function niceDay(d?: string | null) {
  return d ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "another day";
}

/**
 * ok / dup / warn / error, or "ask": a box from another day. The driver answers, and the app sends
 * the same box again with accept: true.
 */
export type ScanResult = { kind: "ok" | "dup" | "warn" | "error" | "ask"; number?: number; boxId?: string; message: string; ask?: { code?: string; boxId?: string } };

type Box = BoxRow & { shipments: { id: string; status: string; stop_id: string | null; recipient_name: string; address: string; delivery_date: string } };
const SEL = "*, shipments!inner(id, status, stop_id, recipient_name, address, delivery_date)";
const nameOf = (b: { label_id?: string | null; number: number }) => (b.label_id ? prettyBoxId(b.label_id) : `Box ${b.number}`);

/** A box anywhere, by its QR code or its ID (the newest one with that ID). */
async function findBox(s: SupabaseClient, by: { code?: string; id?: string }): Promise<(Box & { jobs: { job_date: string; customer_id: string | null } }) | null> {
  let q = s.from("boxes").select(SEL + ", jobs!inner(job_date, customer_id)");
  q = by.code ? q.eq("code", by.code) : q.eq("label_id", by.id!);
  const { data } = await q.order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as any) || null;
}

/** All boxes of a job are in: its pickup is done by itself. */
async function pickupIfAllIn(s: SupabaseClient, jobId: string, now: string): Promise<boolean> {
  const { data } = await s.from("boxes").select("number, scanned_in_at, scanned_out_at, shipments!inner(status)").eq("job_id", jobId).neq("shipments.status", "cancelled");
  if (!data?.length || missingNumbers(data as any, "in").length) return false;
  const { data: picks } = await s.from("stops").select("id").eq("job_id", jobId).eq("kind", "pickup").eq("status", "pending");
  if (!picks?.length) return false;
  await s.from("stops").update({ status: "done", completed_at: now }).in("id", picks.map((p: any) => p.id));
  await refreshJobStatusWith(s, jobId);
  return true;
}

/**
 * The driver scanned a box: its QR code, its ID typed in (GE121001), or a photo the server reads.
 * mode "in": at the pickup. mode "out": at a drop-off (stopId), so a box for another address is caught.
 * A box booked for another day can still be picked up today: the app asks first, and if its delivery
 * day has passed, its drop-off moves to today (no charge).
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const s = auth.supabase;
  const { jobId, mode, stopId, code, image, number, boxId, accept } = await req.json();
  if (!jobId || (mode !== "in" && mode !== "out")) return NextResponse.json({ error: "Missing job" }, { status: 400 });

  const { data: job } = await s.from("jobs").select("id, job_date").eq("id", jobId).single();
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });
  const { data: all } = await s.from("boxes").select(SEL).eq("job_id", jobId).neq("shipments.status", "cancelled");
  const boxes = (all || []) as Box[];
  const today = todayNY();
  const base = appUrl(req);
  const touched = new Set<string>(); // jobs whose boxes were scanned

  // What was scanned: each one a box on this job, or a box found elsewhere, or a problem
  type Found = { box?: Box; other?: Awaited<ReturnType<typeof findBox>>; label?: string; number?: number; problem?: string; ask?: ScanResult["ask"] };
  const found: Found[] = [];
  const lookUp = async (by: { code?: string; id?: string }) => {
    const here = boxes.find((b) => (by.code ? b.code === by.code : b.label_id === by.id));
    if (here) return found.push({ box: here });
    const other = await findBox(s, by);
    const label = by.id ? prettyBoxId(by.id) : undefined;
    if (!other) return found.push({ label, problem: by.code ? "That QR code isn't one of our box labels." : `There's no box ${label}.` });
    if (other.shipments.status === "cancelled") return found.push({ label: nameOf(other), problem: `${nameOf(other)}: that delivery was cancelled. Leave it.` });
    found.push({ other, ask: by });
  };

  const typedId = cleanBoxId(boxId);
  if (code) await lookUp({ code: String(code).toUpperCase() });
  else if (typedId) await lookUp({ id: typedId });
  else if (typeof image === "string" && image.startsWith("data:image/")) {
    let labels;
    try { labels = await readLabels(image); } catch (e: any) { return NextResponse.json({ results: [{ kind: "error", message: e.message }] }); }
    if (!labels.length) found.push({ problem: "Couldn't read a box ID. Take it again closer, or type it in." });
    const jobDay = weekdayOf(job.job_date);
    for (const l of labels) {
      if (l.id) { await lookUp({ id: l.id }); continue; }
      // old labels: the big number, only on this job
      if (l.day && l.day !== jobDay) { found.push({ number: l.number!, problem: `Box ${l.number} has the ${l.day} shape, but this job is ${jobDay}. Wrong day? Leave it.` }); continue; }
      const box = boxes.find((b) => b.number === l.number);
      found.push(box ? { box } : { number: l.number!, problem: `There's no box ${l.number} on this job.` });
    }
  } else if (Number.isInteger(Number(number)) && Number(number) > 0) {
    const box = boxes.find((b) => b.number === Number(number));
    found.push(box ? { box } : { number: Number(number), problem: `There's no box ${number} on this job.` });
  } else {
    return NextResponse.json({ error: "Nothing to scan" }, { status: 400 });
  }

  const now = new Date().toISOString();
  const results: ScanResult[] = [];
  for (const f of found) {
    if (f.problem) { results.push({ kind: f.number || f.label ? "warn" : "error", number: f.number, boxId: f.label, message: f.problem }); continue; }

    // A box booked on another job (another pickup day)
    if (f.other) {
      const o = f.other;
      if (mode === "out" && stopId && o.shipments.stop_id !== stopId) {
        results.push({ kind: "warn", boxId: nameOf(o), message: `${nameOf(o)} goes to ${o.shipments.recipient_name}, ${o.shipments.address}. Not this stop.` });
        continue;
      }
      if (mode === "in" && (o.scanned_in_at || o.scanned_out_at)) {
        results.push({ kind: "dup", boxId: nameOf(o), message: `${nameOf(o)} was already picked up (${niceDay(o.jobs.job_date)} job).` });
        continue;
      }
      if (!accept) {
        const late = o.shipments.delivery_date < today;
        results.push({
          kind: "ask", boxId: nameOf(o), ask: f.ask,
          message: `${nameOf(o)} (${o.shipments.recipient_name}) was booked for pickup ${niceDay(o.jobs.job_date)}${late ? ` and delivery ${niceDay(o.shipments.delivery_date)}` : ""}. ${mode === "in" ? "Pick it up now" : "Deliver it here now"}?${late ? " Its drop-off moves to today, no charge." : ""}`,
        });
        continue;
      }
      const patch = mode === "in" ? { scanned_in_at: now } : { scanned_out_at: now, scanned_in_at: o.scanned_in_at || now };
      await s.from("boxes").update(patch).eq("id", o.id);
      if (o.shipments.delivery_date < today && o.shipments.stop_id) await moveStopsToDay(s, [o.shipments.stop_id], today, base, "picked up late");
      touched.add(o.job_id);
      results.push({ kind: "ok", boxId: nameOf(o), message: `${nameOf(o)} · ${o.shipments.recipient_name} (from ${niceDay(o.jobs.job_date)})` });
      continue;
    }

    const b = f.box!;
    if (mode === "out" && stopId && b.shipments.stop_id !== stopId) {
      results.push({ kind: "warn", number: b.number, boxId: nameOf(b), message: `${nameOf(b)} goes to ${b.shipments.recipient_name}, ${b.shipments.address}. Not this stop.` });
      continue;
    }
    const already = mode === "in" ? b.scanned_in_at : b.scanned_out_at;
    if (already) { results.push({ kind: "dup", number: b.number, boxId: nameOf(b), message: `${nameOf(b)} already scanned` }); continue; }
    const patch = mode === "in" ? { scanned_in_at: now } : { scanned_out_at: now, scanned_in_at: b.scanned_in_at || now };
    await s.from("boxes").update(patch).eq("id", b.id);
    Object.assign(b, patch);
    touched.add(jobId);
    results.push({ kind: "ok", number: b.number, boxId: nameOf(b), message: nameOf(b) + (mode === "out" ? "" : ` · ${b.shipments.recipient_name}`) });
  }

  let pickedUp = false;
  if (mode === "in") for (const j of touched) if (await pickupIfAllIn(s, j, now)) pickedUp ||= j === jobId;

  if (touched.size) {
    for (const j of touched) await syncShipments(s, j, base);
    after(() => flushEvents(adminClient()).catch(() => {}));
  }
  return NextResponse.json({ results, pickedUp });
}
