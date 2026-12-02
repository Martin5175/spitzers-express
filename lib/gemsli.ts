// Server only: Gemsli sends deliveries through the API, gets labels back, and is told when the status changes.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { detectArea } from "./areas";
import { labelsZpl, type LabelBox } from "./labels";
import { refreshJobStatusWith } from "./jobs-core";
import { missingNumbers, newBoxCode, shipmentStatus, type ShipmentInput, type ShipmentStatus } from "./shipments-core";

export const GEMSLI_NAME = () => process.env.GEMSLI_CUSTOMER_NAME || "Gemsli";

/** Checks the "Authorization: Bearer <key>" header against GEMSLI_API_KEY. */
export function apiKeyOk(req: Request): boolean {
  const want = process.env.GEMSLI_API_KEY;
  const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!want || !got) return false;
  const a = Buffer.from(want), b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function appUrl(req?: Request): string {
  const base = process.env.PUBLIC_APP_URL || (req ? `${req.headers.get("x-forwarded-proto") || "https"}://${req.headers.get("host")}` : "");
  return base.replace(/\/$/, "");
}

export type ShipmentRow = {
  id: string; customer_id: string | null; job_id: string; stop_id: string | null; reference: string; delivery_date: string;
  recipient_name: string; recipient_phone: string | null; address: string; area: string | null; instructions: string | null; notes: string | null;
  price: number; box_count: number; status: ShipmentStatus; arriving_soon_at: string | null; picked_up_at: string | null;
  delivered_at: string | null; cancelled_at: string | null; created_at: string;
};
export type BoxRow = { id: string; shipment_id: string; job_id: string; number: number; box_of: number; code: string; scanned_in_at: string | null; scanned_out_at: string | null };

/** Gemsli's customer record. Made the first time if it isn't there (photo texts off: Gemsli tells its own customers). */
export async function gemsliContact(s: SupabaseClient): Promise<{ id: string; name: string }> {
  const name = GEMSLI_NAME();
  const { data: found } = await s.from("contacts").select("id, name, aliases").limit(5000);
  const want = name.trim().toLowerCase();
  const hit = (found || []).find((c: any) => c.name.trim().toLowerCase() === want || (c.aliases || []).some((a: string) => a.trim().toLowerCase() === want));
  if (hit) return { id: hit.id, name: hit.name };
  const { data, error } = await s.from("contacts").insert({ name, photo_text_to: "none", notes: "Sends deliveries through the API." }).select("id, name").single();
  if (error) throw error;
  return data as any;
}

/** The day's Gemsli job, with its pickup. Made if there isn't one yet; brought back if it was cancelled. */
async function dayJob(s: SupabaseClient, customer: { id: string }, date: string): Promise<string> {
  const find = async () => (await s.from("jobs").select("id, delivery_status").eq("customer_id", customer.id).eq("job_date", date).eq("source", "api").maybeSingle()).data;
  let job = await find();
  if (!job) {
    const { data, error } = await s.from("jobs").insert({ job_date: date, customer_id: customer.id, source: "api", description: "Boxes", notes: `Deliveries booked by ${GEMSLI_NAME()} through the API.` }).select("id, delivery_status").single();
    if (error) {
      job = await find(); // made at the same moment by another request
      if (!job) throw error;
    } else {
      job = data;
      const pickup = process.env.GEMSLI_PICKUP_ADDRESS || (await s.from("addresses").select("line").eq("contact_id", customer.id).order("created_at", { ascending: false }).limit(1)).data?.[0]?.line || null;
      await s.from("stops").insert({ job_id: job.id, seq: 0, kind: "pickup", contact_id: customer.id, address_text: pickup, area: detectArea(pickup), route_order: await nextRouteOrder(s, date) });
    }
  }
  if (job.delivery_status === "cancelled") await s.from("jobs").update({ delivery_status: "upcoming" }).eq("id", job.id);
  return job.id;
}

async function nextRouteOrder(s: SupabaseClient, date: string): Promise<number> {
  const { data } = await s.from("stops").select("route_order, jobs!inner(job_date)").eq("jobs.job_date", date).order("route_order", { ascending: false }).limit(1);
  return data && data.length ? Number(data[0].route_order) + 1 : 1;
}

/** A drop-off contact for the person receiving it (reused when the same name and phone come again). */
async function recipientContact(s: SupabaseClient, name: string, phone: string | null): Promise<string> {
  let q = s.from("contacts").select("id").ilike("name", name.replace(/[%_]/g, "\\$&"));
  q = phone ? q.eq("phone", phone) : q.is("phone", null);
  const { data } = await q.limit(1);
  if (data && data.length) return data[0].id;
  const { data: c, error } = await s.from("contacts").insert({ name, phone, notes: `${GEMSLI_NAME()} delivery recipient` }).select("id").single();
  if (error) throw error;
  return c.id;
}

/** Job price = all of the day's Gemsli deliveries added up. */
async function refreshJobPrice(s: SupabaseClient, jobId: string) {
  const { data } = await s.from("shipments").select("price").eq("job_id", jobId).neq("status", "cancelled");
  const total = (data || []).reduce((n: number, r: any) => n + Number(r.price), 0);
  await s.from("jobs").update({ price: Math.round(total * 100) / 100 }).eq("id", jobId);
}

/**
 * Books a delivery: adds a drop-off to that day's Gemsli job and makes one numbered box per label.
 * The same reference twice gives back the first one, so a retry never books it twice.
 */
export async function createShipment(s: SupabaseClient, input: ShipmentInput): Promise<{ shipment: ShipmentRow; boxes: BoxRow[]; existed: boolean }> {
  const customer = await gemsliContact(s);
  const same = await s.from("shipments").select("*").eq("customer_id", customer.id).eq("reference", input.reference).neq("status", "cancelled").maybeSingle();
  if (same.data) return { shipment: same.data as ShipmentRow, boxes: await boxesOf(s, same.data.id), existed: true };

  const jobId = await dayJob(s, customer, input.delivery_date);
  const area = detectArea(input.recipient.address);
  const contactId = await recipientContact(s, input.recipient.name, input.recipient.phone);
  const { data: seqRow } = await s.from("stops").select("seq").eq("job_id", jobId).order("seq", { ascending: false }).limit(1);
  const { data: stop, error: e1 } = await s.from("stops").insert({
    job_id: jobId, seq: (seqRow?.[0]?.seq ?? 0) + 1, kind: "dropoff", contact_id: contactId,
    address_text: input.recipient.address, area,
    instructions: [`📦 ${input.boxes} box${input.boxes > 1 ? "es" : ""}`, input.recipient.instructions].filter(Boolean).join(" · "),
    route_order: await nextRouteOrder(s, input.delivery_date),
  }).select("id").single();
  if (e1) throw e1;

  const { data: ship, error: e2 } = await s.from("shipments").insert({
    customer_id: customer.id, job_id: jobId, stop_id: stop.id, reference: input.reference, delivery_date: input.delivery_date,
    recipient_name: input.recipient.name, recipient_phone: input.recipient.phone, address: input.recipient.address, area,
    instructions: input.recipient.instructions, notes: input.notes, price: input.price, box_count: input.boxes,
  }).select("*").single();
  if (e2) {
    await s.from("stops").delete().eq("id", stop.id);
    if ((e2 as any).code === "23505") return createShipment(s, input); // same reference sent twice at once
    throw e2;
  }

  // Box numbers carry on from the day's last box. Two bookings at once can clash, so try again.
  let boxes: BoxRow[] = [];
  for (let attempt = 0; attempt < 6 && !boxes.length; attempt++) {
    const { data: last } = await s.from("boxes").select("number").eq("job_id", jobId).order("number", { ascending: false }).limit(1);
    const start = (last?.[0]?.number ?? 0) + 1;
    const rows = Array.from({ length: input.boxes }, (_, i) => ({ shipment_id: ship.id, job_id: jobId, number: start + i, box_of: i + 1, code: newBoxCode() }));
    const { data, error } = await s.from("boxes").insert(rows).select("*");
    if (!error) boxes = (data || []) as BoxRow[];
    else if ((error as any).code !== "23505") throw error;
  }
  if (!boxes.length) throw new Error("Couldn't number the boxes. Try again.");

  // A pickup that was already done needs another trip for the new boxes
  await s.from("stops").update({ status: "pending", completed_at: null }).eq("job_id", jobId).eq("kind", "pickup").eq("status", "done");
  await refreshJobPrice(s, jobId);
  await refreshJobStatusWith(s, jobId);
  return { shipment: ship as ShipmentRow, boxes: boxes.sort((a, b) => a.number - b.number), existed: false };
}

export async function boxesOf(s: SupabaseClient, shipmentId: string): Promise<BoxRow[]> {
  const { data } = await s.from("boxes").select("*").eq("shipment_id", shipmentId).order("number");
  return (data || []) as BoxRow[];
}

export async function findShipment(s: SupabaseClient, idOrRef: string): Promise<ShipmentRow | null> {
  const customer = await gemsliContact(s);
  const isId = /^[0-9a-f-]{36}$/i.test(idOrRef);
  let q = s.from("shipments").select("*").eq("customer_id", customer.id);
  q = isId ? q.eq("id", idOrRef) : q.eq("reference", idOrRef);
  const { data } = await q.order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as ShipmentRow) || null;
}

export function labelFor(ship: ShipmentRow, boxes: BoxRow[], base: string): string {
  return labelsZpl(boxes.map((b): LabelBox => ({
    number: b.number, boxOf: b.box_of, boxCount: ship.box_count, code: b.code, url: `${base}/b/${b.code}`,
    date: ship.delivery_date, recipientName: ship.recipient_name, address: ship.address, phone: ship.recipient_phone,
    instructions: ship.instructions, area: ship.area, reference: ship.reference, from: GEMSLI_NAME(),
    businessName: "Spitzer's Express", businessPhone: process.env.BUSINESS_PHONE || null,
  })));
}

/** What Gemsli sees about one delivery (API answers and status updates). */
export function shipmentJson(ship: ShipmentRow, boxes: BoxRow[], base: string) {
  return {
    id: ship.id,
    reference: ship.reference,
    status: ship.status,
    delivery_date: ship.delivery_date,
    recipient: { name: ship.recipient_name, phone: ship.recipient_phone, address: ship.address, instructions: ship.instructions },
    area: ship.area,
    price: Number(ship.price),
    boxes_total: ship.box_count,
    boxes: boxes.map((b) => ({ number: b.number, box_of: b.box_of, code: b.code, scanned_at_pickup: b.scanned_in_at, scanned_at_delivery: b.scanned_out_at })),
    missing_at_pickup: ship.status === "scheduled" ? [] : missingNumbers(boxes, "in"),
    picked_up_at: ship.picked_up_at,
    arriving_soon_at: ship.status === "arriving_soon" || ship.status === "delivered" ? ship.arriving_soon_at : null,
    delivered_at: ship.delivered_at,
    cancelled_at: ship.cancelled_at,
    label_url: `${base}/api/v1/shipments/${ship.id}/label`,
  };
}

/** Cancels a delivery that isn't delivered yet: the drop-off comes off the route and the price comes off the job. */
export async function cancelShipment(s: SupabaseClient, ship: ShipmentRow, base: string): Promise<{ ok: boolean; message?: string }> {
  if (ship.status === "cancelled") return { ok: true };
  if (ship.status === "delivered") return { ok: false, message: "Already delivered, can't cancel." };
  const now = new Date().toISOString();
  await s.from("shipments").update({ status: "cancelled", cancelled_at: now }).eq("id", ship.id);
  if (ship.stop_id) await s.from("stops").delete().eq("id", ship.stop_id);
  await refreshJobPrice(s, ship.job_id);
  const { count } = await s.from("shipments").select("id", { count: "exact", head: true }).eq("job_id", ship.job_id).neq("status", "cancelled");
  if (!count) await s.from("jobs").update({ delivery_status: "cancelled" }).eq("id", ship.job_id);
  else await refreshJobStatusWith(s, ship.job_id);
  return { ok: true };
}

/**
 * Works out each delivery's status on a job from the stops and box scans, saves it,
 * and queues a status update for Gemsli whenever it changed.
 */
export async function syncShipments(s: SupabaseClient, jobId: string, base: string): Promise<number> {
  const [{ data: ships }, { data: stops }, { data: boxes }] = await Promise.all([
    s.from("shipments").select("*").eq("job_id", jobId).neq("status", "cancelled"),
    s.from("stops").select("id, kind, status, completed_at").eq("job_id", jobId),
    s.from("boxes").select("*").eq("job_id", jobId),
  ]);
  const pickups = (stops || []).filter((x: any) => x.kind === "pickup");
  const pickupDone = pickups.length > 0 && pickups.every((x: any) => x.status === "done");
  let queued = 0;
  for (const ship of (ships || []) as ShipmentRow[]) {
    const stop = (stops || []).find((x: any) => x.id === ship.stop_id);
    const own = ((boxes || []) as BoxRow[]).filter((b) => b.shipment_id === ship.id).sort((a, b) => a.number - b.number);
    const status = shipmentStatus({ cancelled: false, dropoffDone: stop?.status === "done", pickupDone, arrivingSoon: !!ship.arriving_soon_at, boxes: own });
    if (status === ship.status) continue;
    const now = new Date().toISOString();
    const patch: Partial<ShipmentRow> = { status };
    if (status !== "scheduled" && !ship.picked_up_at) {
      const scans = own.map((b) => b.scanned_in_at).filter(Boolean).sort() as string[];
      patch.picked_up_at = scans[scans.length - 1] || now;
    }
    if (status === "scheduled") patch.picked_up_at = null;
    patch.delivered_at = status === "delivered" ? stop?.completed_at || now : null;
    await s.from("shipments").update(patch).eq("id", ship.id);
    await queueEvent(s, { ...ship, ...patch } as ShipmentRow, own, base);
    queued++;
  }
  return queued;
}

/** Marks the deliveries on these drop-offs "arriving soon" (the driver started that area's route). */
export async function markArrivingSoon(s: SupabaseClient, stopIds: string[], base: string): Promise<number> {
  if (!stopIds.length) return 0;
  const { data } = await s.from("shipments").select("id, job_id").in("stop_id", stopIds).in("status", ["picked_up"]).is("arriving_soon_at", null);
  if (!data?.length) return 0;
  await s.from("shipments").update({ arriving_soon_at: new Date().toISOString() }).in("id", data.map((x: any) => x.id));
  let n = 0;
  for (const jobId of new Set(data.map((x: any) => x.job_id as string))) n += await syncShipments(s, jobId, base);
  return n;
}

// ---------- Status updates to Gemsli's server ----------

export async function queueEvent(s: SupabaseClient, ship: ShipmentRow, boxes: BoxRow[], base: string) {
  if (!process.env.GEMSLI_WEBHOOK_URL) return;
  const event = `shipment.${ship.status}`;
  const { data } = await s.from("webhook_events").insert({ shipment_id: ship.id, event, payload: {} }).select("id, created_at").single();
  if (!data) return;
  const payload = { id: data.id, event, created_at: data.created_at, shipment: shipmentJson(ship, boxes, base) };
  await s.from("webhook_events").update({ payload }).eq("id", data.id);
}

export function sign(body: string, secret: string, timestamp: string): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/**
 * Sends waiting status updates, oldest first. One that fails is tried again on the next run
 * (each scan, each delivery, and the 5-minute check), up to 20 times.
 */
export async function flushEvents(s: SupabaseClient, limit = 25): Promise<{ sent: number; failed: number }> {
  const url = process.env.GEMSLI_WEBHOOK_URL;
  if (!url) return { sent: 0, failed: 0 };
  const { data } = await s.from("webhook_events").select("*").eq("status", "pending").order("created_at").limit(limit);
  let sent = 0, failed = 0;
  const blocked = new Set<string>(); // keep each delivery's updates in order
  for (const ev of data || []) {
    if (ev.shipment_id && blocked.has(ev.shipment_id)) continue;
    const body = JSON.stringify(ev.payload);
    const ts = String(Math.floor(Date.now() / 1000));
    let err: string | null = null;
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-spitzers-event": ev.event,
          "x-spitzers-timestamp": ts,
          ...(process.env.GEMSLI_WEBHOOK_SECRET ? { "x-spitzers-signature": sign(body, process.env.GEMSLI_WEBHOOK_SECRET, ts) } : {}),
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) err = `HTTP ${r.status}`;
    } catch (e: any) {
      err = e?.message || "no answer";
    }
    const attempts = ev.attempts + 1;
    if (!err) {
      await s.from("webhook_events").update({ status: "sent", attempts, sent_at: new Date().toISOString(), last_error: null }).eq("id", ev.id);
      sent++;
    } else {
      await s.from("webhook_events").update({ status: attempts >= 20 ? "failed" : "pending", attempts, last_error: err.slice(0, 300) }).eq("id", ev.id);
      if (ev.shipment_id) blocked.add(ev.shipment_id);
      failed++;
    }
  }
  return { sent, failed };
}
