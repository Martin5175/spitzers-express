// Server only: API customers (Gemsli and later ones) send deliveries through the API,
// get labels and tracking numbers back, and are told when the status changes.
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { detectArea } from "./areas";
import { labelsZpl, type LabelBox } from "./labels";
import { refreshJobStatusWith } from "./jobs-core";
import { HOLD_FEE_PER_BOX_PER_DAY, boxLabelId, cleanTrackingNumber, prefixFrom, prettyBoxId, holdFee, missingNumbers, newBoxCode, shipmentStatus, shortDate, type ChangePlan, type ShipmentInput, type ShipmentStatus } from "./shipments-core";
import { looksLikeApiKey, sameText, sha256 } from "./apiKeys";

/** The name of the first API customer, whose key can also be set in Vercel (GEMSLI_API_KEY). */
export const GEMSLI_NAME = () => process.env.GEMSLI_CUSTOMER_NAME || "Gemsli";

export type ApiClient = {
  id: string; name: string; contact_id: string; login_emails: string[]; pickup_address: string | null;
  webhook_url: string | null; webhook_secret: string | null; uses_env_settings: boolean; created_at: string;
  label_title?: string | null; label_prefix?: string | null; label_logo?: string | null;
};

/** The letters this customer's box IDs start with (GE for Gemsli). */
export const prefixOf = (c: Pick<ApiClient, "name" | "label_prefix">) => (c.label_prefix || prefixFrom(c.name)).toUpperCase();

/**
 * Who is calling, from the "Authorization: Bearer <key>" header:
 * a key the customer made in the client portal, or GEMSLI_API_KEY from Vercel.
 */
export async function clientFromRequest(s: SupabaseClient, req: Request): Promise<ApiClient | null> {
  const got = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!got) return null;
  if (looksLikeApiKey(got)) {
    const { data } = await s.from("api_keys").select("id, revoked_at, api_clients(*)").eq("key_hash", sha256(got)).maybeSingle();
    if (!data || data.revoked_at || !data.api_clients) return null;
    s.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", data.id).then(() => {}, () => {});
    return data.api_clients as unknown as ApiClient;
  }
  const env = process.env.GEMSLI_API_KEY;
  if (env && sameText(env, got)) return envClient(s);
  return null;
}

/** The customer whose key is GEMSLI_API_KEY. Its customer record and API customer are made the first time. */
export async function envClient(s: SupabaseClient): Promise<ApiClient> {
  const contact = await gemsliContact(s);
  const { data } = await s.from("api_clients").select("*").eq("contact_id", contact.id).maybeSingle();
  if (data) {
    if (!data.uses_env_settings) await s.from("api_clients").update({ uses_env_settings: true }).eq("id", data.id);
    return { ...data, uses_env_settings: true } as ApiClient;
  }
  const { data: made, error } = await s.from("api_clients").insert({ name: contact.name, contact_id: contact.id, uses_env_settings: true }).select("*").single();
  if (error) {
    const again = await s.from("api_clients").select("*").eq("contact_id", contact.id).maybeSingle(); // made at the same moment
    if (again.data) return again.data as ApiClient;
    throw error;
  }
  return made as ApiClient;
}

export async function clientForContact(s: SupabaseClient, contactId: string | null): Promise<ApiClient | null> {
  if (!contactId) return null;
  const { data } = await s.from("api_clients").select("*").eq("contact_id", contactId).maybeSingle();
  return (data as ApiClient) || null;
}

/** Where this customer's status updates go, and the secret to sign them. */
export function webhookOf(c: ApiClient): { url: string; secret: string | null } | null {
  if (c.webhook_url) return { url: c.webhook_url, secret: c.webhook_secret };
  if (c.uses_env_settings && process.env.GEMSLI_WEBHOOK_URL) return { url: process.env.GEMSLI_WEBHOOK_URL, secret: process.env.GEMSLI_WEBHOOK_SECRET || null };
  return null;
}

export function appUrl(req?: Request): string {
  const base = process.env.PUBLIC_APP_URL || (req ? `${req.headers.get("x-forwarded-proto") || "https"}://${req.headers.get("host")}` : "");
  return base.replace(/\/$/, "");
}

/** Where tracking links point: TRACKING_BASE_URL (e.g. https://www.spitzersexpress.com) if set, else the app. */
export function trackingBase(base: string): string {
  return (process.env.TRACKING_BASE_URL || base).replace(/\/$/, "");
}

export type ShipmentRow = {
  id: string; customer_id: string | null; job_id: string; stop_id: string | null; reference: string; delivery_date: string;
  pickup_date: string; hold_fee: number; changed_at: string | null;
  recipient_name: string; recipient_phone: string | null; address: string; area: string | null; instructions: string | null; notes: string | null;
  price: number; box_count: number; status: ShipmentStatus; arriving_soon_at: string | null; picked_up_at: string | null;
  delivered_at: string | null; cancelled_at: string | null; created_at: string; tracking_number: string;
};
export type BoxRow = { id: string; shipment_id: string; job_id: string; number: number; box_of: number; code: string; label_id?: string | null; scanned_in_at: string | null; scanned_out_at: string | null };

/** The customer record for GEMSLI_CUSTOMER_NAME. Made the first time if it isn't there (photo texts off: Gemsli tells its own customers). */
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

/** The customer's job for the day, with its pickup. Made if there isn't one yet; brought back if it was cancelled. */
async function dayJob(s: SupabaseClient, client: ApiClient, date: string): Promise<string> {
  const customer = { id: client.contact_id };
  const find = async () => (await s.from("jobs").select("id, delivery_status").eq("customer_id", customer.id).eq("job_date", date).eq("source", "api").maybeSingle()).data;
  let job = await find();
  if (!job) {
    const { data, error } = await s.from("jobs").insert({ job_date: date, customer_id: customer.id, source: "api", description: "Boxes", notes: `Deliveries booked by ${client.name} through the API.` }).select("id, delivery_status").single();
    if (error) {
      job = await find(); // made at the same moment by another request
      if (!job) throw error;
    } else {
      job = data;
      const pickup = client.pickup_address || (client.uses_env_settings ? process.env.GEMSLI_PICKUP_ADDRESS : null) || (await s.from("addresses").select("line").eq("contact_id", customer.id).order("created_at", { ascending: false }).limit(1)).data?.[0]?.line || null;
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
async function recipientContact(s: SupabaseClient, client: ApiClient, name: string, phone: string | null): Promise<string> {
  let q = s.from("contacts").select("id").ilike("name", name.replace(/[%_]/g, "\\$&"));
  q = phone ? q.eq("phone", phone) : q.is("phone", null);
  const { data } = await q.limit(1);
  if (data && data.length) return data[0].id;
  const { data: c, error } = await s.from("contacts").insert({ name, phone, notes: `${client.name} delivery recipient` }).select("id").single();
  if (error) throw error;
  return c.id;
}

/** Holding fee per box per extra day. HOLD_FEE_PER_BOX_PER_DAY in Vercel changes it; $3 if not set. */
export function holdRate(): number {
  const v = Number(process.env.HOLD_FEE_PER_BOX_PER_DAY);
  return isFinite(v) && v >= 0 && process.env.HOLD_FEE_PER_BOX_PER_DAY ? v : HOLD_FEE_PER_BOX_PER_DAY;
}

/** Job price = all of the customer's deliveries picked up that day added up, with their holding fees. */
async function refreshJobPrice(s: SupabaseClient, jobId: string) {
  const { data } = await s.from("shipments").select("price, hold_fee").eq("job_id", jobId).neq("status", "cancelled");
  const total = (data || []).reduce((n: number, r: any) => n + Number(r.price) + Number(r.hold_fee || 0), 0);
  await s.from("jobs").update({ price: Math.round(total * 100) / 100 }).eq("id", jobId);
}

/**
 * Books a delivery: adds a drop-off to the customer's job for that day and makes one numbered box per label.
 * The same reference twice gives back the first one, so a retry never books it twice.
 * The database gives it its tracking number.
 */
export async function createShipment(s: SupabaseClient, client: ApiClient, input: ShipmentInput): Promise<{ shipment: ShipmentRow; boxes: BoxRow[]; existed: boolean }> {
  const customer = { id: client.contact_id };
  const same = await s.from("shipments").select("*").eq("customer_id", customer.id).eq("reference", input.reference).neq("status", "cancelled").maybeSingle();
  if (same.data) return { shipment: same.data as ShipmentRow, boxes: await boxesOf(s, same.data.id), existed: true };

  // The job is the pickup day's. A drop-off on a later day (boxes held) carries its own day in deliver_on.
  const jobId = await dayJob(s, client, input.pickup_date);
  const area = detectArea(input.recipient.address);
  const contactId = await recipientContact(s, client, input.recipient.name, input.recipient.phone);
  const { data: seqRow } = await s.from("stops").select("seq").eq("job_id", jobId).order("seq", { ascending: false }).limit(1);
  const { data: stop, error: e1 } = await s.from("stops").insert({
    job_id: jobId, seq: (seqRow?.[0]?.seq ?? 0) + 1, kind: "dropoff", contact_id: contactId,
    address_text: input.recipient.address, area,
    instructions: stopInstructions(input.boxes, input.recipient.instructions),
    deliver_on: input.delivery_date !== input.pickup_date ? input.delivery_date : null,
    route_order: await nextRouteOrder(s, input.delivery_date),
  }).select("id").single();
  if (e1) throw e1;

  const { data: ship, error: e2 } = await s.from("shipments").insert({
    customer_id: customer.id, job_id: jobId, stop_id: stop.id, reference: input.reference, delivery_date: input.delivery_date,
    pickup_date: input.pickup_date, hold_fee: holdFee(input.pickup_date, input.delivery_date, input.boxes, holdRate()),
    recipient_name: input.recipient.name, recipient_phone: input.recipient.phone, address: input.recipient.address, area,
    instructions: input.recipient.instructions, notes: input.notes, price: input.price, box_count: input.boxes,
  }).select("*").single();
  if (e2) {
    await s.from("stops").delete().eq("id", stop.id);
    if ((e2 as any).code === "23505") return createShipment(s, client, input); // same reference sent twice at once
    throw e2;
  }

  const boxes = await numberBoxes(s, ship.id, jobId, input.boxes, prefixOf(client), input.pickup_date);

  // A pickup that was already done needs another trip for the new boxes
  await reopenPickup(s, jobId);
  await refreshJobPrice(s, jobId);
  await refreshJobStatusWith(s, jobId);
  return { shipment: ship as ShipmentRow, boxes: boxes.sort((a, b) => a.number - b.number), existed: false };
}

function stopInstructions(boxes: number, instructions: string | null): string {
  return [`📦 ${boxes} box${boxes > 1 ? "es" : ""}`, instructions].filter(Boolean).join(" · ");
}

/**
 * Makes one numbered box per label. Numbers carry on from the job's (customer's pickup day's) last box,
 * and each box's ID is made from it: GE121001. Two bookings at once can clash, so try again.
 */
async function numberBoxes(s: SupabaseClient, shipmentId: string, jobId: string, count: number, prefix: string, pickupDate: string): Promise<BoxRow[]> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: last } = await s.from("boxes").select("number").eq("job_id", jobId).order("number", { ascending: false }).limit(1);
    const start = (last?.[0]?.number ?? 0) + 1;
    const rows = Array.from({ length: count }, (_, i) => ({ shipment_id: shipmentId, job_id: jobId, number: start + i, box_of: i + 1, code: newBoxCode(), label_id: boxLabelId(prefix, pickupDate, start + i) }));
    const { data, error } = await s.from("boxes").insert(rows).select("*");
    if (!error) return ((data || []) as BoxRow[]).sort((a, b) => a.number - b.number);
    if ((error as any).code !== "23505") throw error;
  }
  throw new Error("Couldn't number the boxes. Try again.");
}

async function reopenPickup(s: SupabaseClient, jobId: string) {
  await s.from("stops").update({ status: "pending", completed_at: null }).eq("job_id", jobId).eq("kind", "pickup").eq("status", "done");
}

export async function boxesOf(s: SupabaseClient, shipmentId: string): Promise<BoxRow[]> {
  const { data } = await s.from("boxes").select("*").eq("shipment_id", shipmentId).order("number");
  return (data || []) as BoxRow[];
}

/** One of this customer's deliveries, by our id, the tracking number, or the customer's reference. */
export async function findShipment(s: SupabaseClient, client: ApiClient, key: string): Promise<ShipmentRow | null> {
  const base = () => s.from("shipments").select("*").eq("customer_id", client.contact_id);
  const pick = async (q: ReturnType<typeof base>) => ((await q.order("created_at", { ascending: false }).limit(1)).data?.[0] as ShipmentRow) || null;
  if (/^[0-9a-f-]{36}$/i.test(key)) return pick(base().eq("id", key));
  const tn = cleanTrackingNumber(key);
  if (tn) {
    const hit = await pick(base().eq("tracking_number", tn));
    if (hit) return hit;
  }
  return pick(base().eq("reference", key));
}

/** Gemsli: the customer set up from the env settings, or named Gemsli (same test as update-7's SQL). */
export function isGemsli(client: Pick<ApiClient, "name" | "uses_env_settings">): boolean {
  return !!client.uses_env_settings || /^gemsli/i.test(client.name || "");
}

/** Our name on a customer's labels: only Gemsli's say S.S. Express. */
export function labelBusinessName(client: Pick<ApiClient, "name" | "uses_env_settings">): string {
  return isGemsli(client) ? "S.S. Express" : "Spitzer's Express";
}

export function labelFor(ship: ShipmentRow, boxes: BoxRow[], base: string, client: ApiClient): string {
  return labelsZpl(boxes.map((b): LabelBox => ({
    boxId: prettyBoxId(b.label_id || boxLabelId(prefixOf(client), ship.pickup_date || ship.delivery_date, b.number)),
    boxOf: b.box_of, boxCount: ship.box_count, url: `${base}/b/${b.code}`,
    date: ship.delivery_date, recipientName: ship.recipient_name, address: ship.address, phone: ship.recipient_phone,
    instructions: ship.instructions, area: ship.area, reference: ship.reference, from: client.name,
    title: client.label_title || "Spitzer's Express", logo: client.label_logo || null,
    businessPhone: process.env.BUSINESS_PHONE || "845-781-6392", business: labelBusinessName(client),
  })));
}

/** What the customer sees about one delivery (API answers and status updates). */
export function shipmentJson(ship: ShipmentRow, boxes: BoxRow[], base: string) {
  const track = trackingBase(base);
  return {
    id: ship.id,
    reference: ship.reference,
    tracking_number: ship.tracking_number,
    tracking_url: `${track}/track/${ship.tracking_number}`,
    status: ship.status,
    pickup_date: ship.pickup_date || ship.delivery_date,
    delivery_date: ship.delivery_date,
    recipient: { name: ship.recipient_name, phone: ship.recipient_phone, address: ship.address, instructions: ship.instructions },
    area: ship.area,
    price: Number(ship.price),
    hold_fee: Number(ship.hold_fee || 0),
    total: Math.round((Number(ship.price) + Number(ship.hold_fee || 0)) * 100) / 100,
    boxes_total: ship.box_count,
    boxes: boxes.map((b) => ({ box_id: b.label_id || null, number: b.number, box_of: b.box_of, code: b.code, tracking_url: `${track}/b/${b.code}`, scanned_at_pickup: b.scanned_in_at, scanned_at_delivery: b.scanned_out_at })),
    missing_at_pickup: ship.status === "scheduled" ? [] : missingNumbers(boxes, "in"),
    picked_up_at: ship.picked_up_at,
    arriving_soon_at: ship.status === "arriving_soon" || ship.status === "delivered" ? ship.arriving_soon_at : null,
    delivered_at: ship.delivered_at,
    cancelled_at: ship.cancelled_at,
    changed_at: ship.changed_at || null,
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

// ---------- Late drop-offs ----------

/**
 * The driver didn't get to these stops on their day: they move to `today`. Deliveries on them get
 * today as their delivery date and the customer is told (shipment.updated). No charge: a holding fee
 * only comes from a change the customer makes. A note goes on the job.
 */
export async function moveStopsToDay(s: SupabaseClient, stopIds: string[], today: string, base: string, why = "not delivered that day"): Promise<number> {
  if (!stopIds.length) return 0;
  const { data: stops } = await s.from("stops").select("id, job_id, status, deliver_on, jobs(job_date, notes)").in("id", stopIds).eq("status", "pending");
  const list = (stops || []) as any[];
  if (!list.length) return 0;
  await s.from("stops").update({ deliver_on: today }).in("id", list.map((x) => x.id));

  const { data: ships } = await s.from("shipments").select("*").in("stop_id", list.map((x) => x.id)).not("status", "in", "(delivered,cancelled)").lt("delivery_date", today);
  const now = new Date().toISOString();
  for (const ship of (ships || []) as ShipmentRow[]) {
    const { data: fresh } = await s.from("shipments").update({ delivery_date: today, changed_at: now }).eq("id", ship.id).select("*").single();
    if (fresh) await queueEvent(s, fresh as ShipmentRow, await boxesOf(s, ship.id), base, "shipment.updated");
  }

  const nice = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  for (const jobId of new Set(list.map((x) => x.job_id as string))) {
    const mine = list.filter((x) => x.job_id === jobId);
    const was = mine[0].deliver_on || mine[0].jobs?.job_date;
    const line = `${nice(today)}: ${mine.length} stop${mine.length > 1 ? "s" : ""} moved to today from ${was ? nice(was) : "an earlier day"} (${why}, no charge).`;
    const notes = mine[0].jobs?.notes;
    await s.from("jobs").update({ notes: notes ? `${notes}\n${line}` : line }).eq("id", jobId);
  }
  return list.length;
}

// ---------- Route locks and the driver's pop-ups ----------

const areaOf = (a: string | null | undefined) => a || "Other";

/** When the driver started that area's route that day (tapped "Get route"), or null. */
export async function routeLockedAt(s: SupabaseClient, day: string, area: string | null): Promise<string | null> {
  const { data } = await s.from("route_locks").select("locked_at").eq("day", day).eq("area", areaOf(area)).maybeSingle();
  return data?.locked_at || null;
}

export async function driverAlert(s: SupabaseClient, a: { kind: "changed" | "cancelled"; title: string; body: string; job_id: string | null; stop_id: string | null }) {
  await s.from("driver_alerts").insert(a);
}

/** "Chaim Cohen, 12 Forest Rd, Monroe · boxes 5–8 · Thu Dec 10" */
function who(ship: ShipmentRow, boxes: BoxRow[]): string {
  const nums = boxes.map((b) => b.number).sort((a, b) => a - b);
  const range = nums.length ? ` · box${nums.length > 1 ? "es" : ""} ${nums.length > 1 ? `${nums[0]}–${nums[nums.length - 1]}` : nums[0]}` : "";
  return `${ship.recipient_name}, ${ship.address}${range} · ${shortDate(ship.delivery_date)}`;
}

export function cancelAlert(clientName: string, ship: ShipmentRow, boxes: BoxRow[]) {
  return {
    kind: "cancelled" as const,
    title: `❌ ${clientName} cancelled a delivery`,
    body: `${who(ship, boxes)}\nIt was taken off your route.`,
    job_id: ship.job_id, stop_id: ship.stop_id,
  };
}

export type ChangeResult =
  | { ok: true; shipment: ShipmentRow; boxes: BoxRow[]; labelsChanged: boolean }
  | { ok: false; status: number; error: string };

/**
 * Applies a change the customer sent (already checked by planChange).
 * Refused once the driver started the route for the delivery's area that day, or the area/day it would move to.
 */
export async function changeShipment(s: SupabaseClient, client: ApiClient, ship: ShipmentRow, plan: ChangePlan, base: string): Promise<ChangeResult> {
  const newArea = plan.addressChanged ? detectArea(plan.address) : ship.area;
  const phone = process.env.BUSINESS_PHONE || "845-781-6392";
  const busy = (day: string, area: string | null) =>
    `The driver already started the ${areaOf(area)} route for ${day}, so this delivery can't be changed through the API now. Call ${phone}.`;
  if (await routeLockedAt(s, ship.delivery_date, ship.area)) return { ok: false, status: 409, error: busy(ship.delivery_date, ship.area) };
  if ((plan.delivery_date !== ship.delivery_date || areaOf(newArea) !== areaOf(ship.area)) && (await routeLockedAt(s, plan.delivery_date, newArea)))
    return { ok: false, status: 409, error: busy(plan.delivery_date, newArea) };

  if (!plan.lines.length) return { ok: true, shipment: ship, boxes: await boxesOf(s, ship.id), labelsChanged: false };

  const oldBoxes = await boxesOf(s, ship.id);
  const oldJob = ship.job_id;
  const jobId = plan.pickupMoved ? await dayJob(s, client, plan.pickup_date) : oldJob;

  // The stop: new job, address, person, day
  const stopPatch: Record<string, unknown> = {
    address_text: plan.address, area: newArea,
    instructions: stopInstructions(plan.box_count, plan.instructions),
    deliver_on: plan.delivery_date !== plan.pickup_date ? plan.delivery_date : null,
  };
  if (plan.recipientChanged) stopPatch.contact_id = await recipientContact(s, client, plan.recipient_name, plan.recipient_phone);
  if (plan.delivery_date !== ship.delivery_date) stopPatch.route_order = await nextRouteOrder(s, plan.delivery_date);
  if (jobId !== oldJob) {
    const { data: seqRow } = await s.from("stops").select("seq").eq("job_id", jobId).order("seq", { ascending: false }).limit(1);
    stopPatch.job_id = jobId;
    stopPatch.seq = (seqRow?.[0]?.seq ?? 0) + 1;
  }
  if (ship.stop_id) await s.from("stops").update(stopPatch).eq("id", ship.stop_id);

  const { data: fresh, error } = await s.from("shipments").update({
    job_id: jobId, pickup_date: plan.pickup_date, delivery_date: plan.delivery_date,
    recipient_name: plan.recipient_name, recipient_phone: plan.recipient_phone, address: plan.address, area: newArea,
    instructions: plan.instructions, notes: plan.notes, price: plan.price, box_count: plan.box_count,
    hold_fee: holdFee(plan.pickup_date, plan.delivery_date, plan.box_count, holdRate()),
    changed_at: new Date().toISOString(),
  }).eq("id", ship.id).select("*").single();
  if (error) throw error;

  // New boxes (new numbers) when the count or the pickup day changed
  let boxes = oldBoxes;
  if (plan.boxesChanged || jobId !== oldJob) {
    await s.from("boxes").delete().eq("shipment_id", ship.id);
    boxes = await numberBoxes(s, ship.id, jobId, plan.box_count, prefixOf(client), plan.pickup_date);
    await reopenPickup(s, jobId);
  }

  await refreshJobPrice(s, jobId);
  await refreshJobStatusWith(s, jobId);
  if (jobId !== oldJob) {
    await refreshJobPrice(s, oldJob);
    const { count } = await s.from("shipments").select("id", { count: "exact", head: true }).eq("job_id", oldJob).neq("status", "cancelled");
    if (!count) await s.from("jobs").update({ delivery_status: "cancelled" }).eq("id", oldJob);
    else await refreshJobStatusWith(s, oldJob);
  }

  const shipment = fresh as ShipmentRow;
  await queueEvent(s, shipment, boxes, base, "shipment.updated");
  const forDriver = plan.lines.filter((l) => !l.startsWith("Price:"));
  if (forDriver.length) {
    await driverAlert(s, {
      kind: "changed",
      title: `✏️ ${client.name} changed a delivery`,
      body: `${who({ ...ship }, oldBoxes)}\n${forDriver.join("\n")}${plan.labelsChanged && ship.status !== "scheduled" ? "\nThe label on the box still shows the old details." : ""}${jobId !== oldJob || plan.boxesChanged ? "\nNew box numbers: " + boxes.map((b) => b.number).join(", ") : ""}`,
      job_id: jobId, stop_id: ship.stop_id,
    });
  }
  return { ok: true, shipment, boxes, labelsChanged: plan.labelsChanged };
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

// ---------- Status updates to the customer's server ----------

export async function queueEvent(s: SupabaseClient, ship: ShipmentRow, boxes: BoxRow[], base: string, eventName?: string) {
  const client = await clientForContact(s, ship.customer_id);
  if (!client || !webhookOf(client)) return;
  const event = eventName || `shipment.${ship.status}`;
  const { data } = await s.from("webhook_events").insert({ shipment_id: ship.id, client_id: client.id, event, payload: {} }).select("id, created_at").single();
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
/** Sends one update now. Gives back null if it went through, otherwise what went wrong. */
export async function postWebhook(hook: { url: string; secret: string | null }, event: string, payload: unknown): Promise<string | null> {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  try {
    const r = await fetch(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-spitzers-event": event,
        "x-spitzers-timestamp": ts,
        ...(hook.secret ? { "x-spitzers-signature": sign(body, hook.secret, ts) } : {}),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    return r.ok ? null : `HTTP ${r.status}`;
  } catch (e: any) {
    return e?.message || "no answer";
  }
}

export async function flushEvents(s: SupabaseClient, limit = 25): Promise<{ sent: number; failed: number }> {
  const { data } = await s.from("webhook_events").select("*, shipments(customer_id)").eq("status", "pending").order("created_at").limit(limit);
  let sent = 0, failed = 0;
  const blocked = new Set<string>(); // keep each delivery's updates in order
  const clients = new Map<string, ApiClient | null>();
  const clientOf = async (ev: any): Promise<ApiClient | null> => {
    const key = ev.client_id || "contact:" + (ev.shipments?.customer_id || "");
    if (!clients.has(key)) {
      const c = ev.client_id
        ? ((await s.from("api_clients").select("*").eq("id", ev.client_id).maybeSingle()).data as ApiClient | null)
        : await clientForContact(s, ev.shipments?.customer_id || null);
      clients.set(key, c);
    }
    return clients.get(key)!;
  };
  for (const ev of data || []) {
    if (ev.shipment_id && blocked.has(ev.shipment_id)) continue;
    const client = await clientOf(ev);
    const hook = client ? webhookOf(client) : null;
    const err = hook ? await postWebhook(hook, ev.event, ev.payload) : "No webhook address set";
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
