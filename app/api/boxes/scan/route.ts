import { after, NextResponse } from "next/server";
import { adminClient, requireUser } from "@/lib/supabase-server";
import { appUrl, flushEvents, syncShipments, type BoxRow } from "@/lib/shipments";
import { readLabels } from "@/lib/boxRead";
import { refreshJobStatusWith } from "@/lib/jobs-core";
import { missingNumbers, weekdayOf } from "@/lib/shipments-core";

export const runtime = "nodejs";
export const maxDuration = 30;

function niceDay(d?: string | null) {
  return d ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "another day";
}

export type ScanResult = { kind: "ok" | "dup" | "warn" | "error"; number?: number; message: string };

/**
 * The driver scanned a box (from its QR code, or a photo the server reads).
 * mode "in": at the pickup. mode "out": at a drop-off (stopId), so a box for another address is caught.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const s = auth.supabase;
  const { jobId, mode, stopId, code, image, number } = await req.json();
  if (!jobId || (mode !== "in" && mode !== "out")) return NextResponse.json({ error: "Missing job" }, { status: 400 });

  const { data: job } = await s.from("jobs").select("id, job_date").eq("id", jobId).single();
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });
  const { data: all } = await s.from("boxes").select("*, shipments!inner(id, status, stop_id, recipient_name, address)").eq("job_id", jobId).neq("shipments.status", "cancelled");
  const boxes = (all || []) as (BoxRow & { shipments: { id: string; stop_id: string | null; recipient_name: string; address: string } })[];

  // Which boxes are in the photo
  const found: { box?: (typeof boxes)[number]; number?: number; problem?: string }[] = [];
  if (code) {
    const box = boxes.find((b) => b.code === String(code).toUpperCase());
    if (box) found.push({ box });
    else {
      const { data: other } = await s.from("boxes").select("number, job_id, jobs(job_date)").eq("code", String(code).toUpperCase()).maybeSingle();
      found.push(!other
        ? { problem: "That QR code isn't one of our box labels." }
        : other.job_id === jobId
          ? { number: other.number, problem: `Box ${other.number}: that delivery was cancelled. Leave it.` }
          : { number: other.number, problem: `Box ${other.number} is for ${niceDay((other as any).jobs?.job_date)}, not this job. Leave it.` });
    }
  } else if (typeof image === "string" && image.startsWith("data:image/")) {
    let labels;
    try { labels = await readLabels(image); } catch (e: any) { return NextResponse.json({ results: [{ kind: "error", message: e.message }] }); }
    if (!labels.length) found.push({ problem: "Couldn't read a box number. Take it again closer, or type the number." });
    const today = weekdayOf(job.job_date);
    for (const l of labels) {
      if (l.day && l.day !== today) { found.push({ number: l.number, problem: `Box ${l.number} has the ${l.day} shape, but this job is ${today}. Wrong day? Leave it.` }); continue; }
      const box = boxes.find((b) => b.number === l.number);
      found.push(box ? { box } : { number: l.number, problem: `There's no box ${l.number} on this job.` });
    }
  } else if (Number.isInteger(Number(number)) && Number(number) > 0) {
    // typed by hand
    const box = boxes.find((b) => b.number === Number(number));
    found.push(box ? { box } : { number: Number(number), problem: `There's no box ${number} on this job.` });
  } else {
    return NextResponse.json({ error: "Nothing to scan" }, { status: 400 });
  }

  const now = new Date().toISOString();
  const results: ScanResult[] = [];
  for (const f of found) {
    if (!f.box) { results.push({ kind: f.number ? "warn" : "error", number: f.number, message: f.problem! }); continue; }
    const b = f.box;
    if (mode === "out" && stopId && b.shipments.stop_id !== stopId) {
      results.push({ kind: "warn", number: b.number, message: `Box ${b.number} goes to ${b.shipments.recipient_name}, ${b.shipments.address}. Not this stop.` });
      continue;
    }
    const already = mode === "in" ? b.scanned_in_at : b.scanned_out_at;
    if (already) { results.push({ kind: "dup", number: b.number, message: `Box ${b.number} already scanned` }); continue; }
    const patch = mode === "in" ? { scanned_in_at: now } : { scanned_out_at: now, scanned_in_at: b.scanned_in_at || now };
    await s.from("boxes").update(patch).eq("id", b.id);
    Object.assign(b, patch);
    results.push({ kind: "ok", number: b.number, message: `Box ${b.number}` + (mode === "out" ? "" : ` · ${b.shipments.recipient_name}`) });
  }

  // All boxes picked up: the pickup is done by itself
  let pickedUp = false;
  if (mode === "in" && boxes.length && missingNumbers(boxes, "in").length === 0) {
    const { data: picks } = await s.from("stops").select("id").eq("job_id", jobId).eq("kind", "pickup").eq("status", "pending");
    if (picks?.length) {
      await s.from("stops").update({ status: "done", completed_at: now }).in("id", picks.map((p: any) => p.id));
      await refreshJobStatusWith(s, jobId);
      pickedUp = true;
    }
  }

  if (results.some((r) => r.kind === "ok")) {
    const base = appUrl(req);
    await syncShipments(s, jobId, base);
    after(() => flushEvents(adminClient()).catch(() => {}));
  }
  return NextResponse.json({ results, pickedUp });
}
