"use client";
import { sb } from "./supabase-browser";
import type { Contact, Address, Stop, Job, JobMoney, JobFull } from "./types";
import type { HistJob, PreferredPrice } from "./suggest";
import { customerHistoryWith, refreshJobStatusWith, saveDraftWith, type Draft } from "./jobs-core";

export async function loadContacts(): Promise<Contact[]> {
  const { data, error } = await sb().from("contacts").select("*").order("name").limit(5000);
  if (error) throw error;
  return data as Contact[];
}

export async function loadCustomerStats(): Promise<Record<string, { jobs_90d: number; jobs_total: number; last_job: string | null; balance: number; unapplied_credit: number }>> {
  const { data } = await sb().from("customer_stats").select("*").limit(5000);
  const out: Record<string, any> = {};
  (data || []).forEach((r: any) => (out[r.customer_id] = { ...r, balance: Number(r.balance), unapplied_credit: Number(r.unapplied_credit) }));
  return out;
}

export async function loadAddresses(contactIds?: string[]): Promise<Address[]> {
  let q = sb().from("addresses").select("*").order("created_at", { ascending: false }).limit(5000);
  if (contactIds?.length) q = q.in("contact_id", contactIds);
  const { data } = await q;
  return (data || []) as Address[];
}

export async function loadJobs(filter: { date?: string; customerId?: string; ids?: string[]; limit?: number }): Promise<JobFull[]> {
  let q = sb().from("jobs").select("*, stops(*)");
  if (filter.date) q = q.eq("job_date", filter.date);
  if (filter.customerId) q = q.eq("customer_id", filter.customerId);
  if (filter.ids) q = q.in("id", filter.ids);
  q = q.order("job_date", { ascending: false }).order("created_at", { ascending: false }).limit(filter.limit || 500);
  const { data, error } = await q;
  if (error) throw error;
  const jobs = (data || []) as (Job & { stops: Stop[] })[];
  jobs.forEach((j) => j.stops.sort((a, b) => a.seq - b.seq));
  const ids = jobs.map((j) => j.id);
  const money = await loadMoney(ids);
  return jobs.map((j) => ({ ...j, price: j.price == null ? null : Number(j.price), money: money[j.id] || null }));
}

export async function loadMoney(jobIds: string[]): Promise<Record<string, JobMoney>> {
  const out: Record<string, JobMoney> = {};
  for (let i = 0; i < jobIds.length; i += 200) {
    const { data } = await sb().from("job_money").select("*").in("job_id", jobIds.slice(i, i + 200));
    (data || []).forEach((m: any) => (out[m.job_id] = { ...m, total: Number(m.total), paid: Number(m.paid), balance: Number(m.balance) }));
  }
  return out;
}

export async function customerHistory(customerId: string): Promise<{ jobs: HistJob[]; preferred: PreferredPrice[] }> {
  return customerHistoryWith(sb(), customerId);
}

export async function savePreferredPrice(customerId: string, key: string, amount: number, label?: string) {
  const { error } = await sb().from("preferred_prices").upsert(
    { customer_id: customerId, pattern_key: key, amount, label: label || null, updated_at: new Date().toISOString() },
    { onConflict: "customer_id,pattern_key" }
  );
  if (error) throw error;
}

export async function createContact(c: Partial<Contact> & { name: string }): Promise<Contact> {
  const { data, error } = await sb().from("contacts").insert({ ...c, name: c.name.trim() }).select().single();
  if (error) throw error;
  return data as Contact;
}

// ---------- Job drafts ----------
export { emptyStop, draftPatternKey, type Draft, type DraftStop } from "./jobs-core";

/** Saves a job and its stops. New addresses are remembered on the stop's contact (or the customer). */
export async function saveDraft(d: Draft): Promise<string> {
  return saveDraftWith(sb(), d);
}

export async function refreshJobStatus(jobId: string) {
  return refreshJobStatusWith(sb(), jobId);
}

/**
 * Marks a stop done / not done. For jobs from a customer's Google Doc, the job's lines in the doc are
 * crossed out once everything is delivered (and un-crossed on Undo). Returns a note for the driver, if any.
 */
export async function setStopDone(stopId: string, jobId: string, done: boolean): Promise<string | null> {
  const { error } = await sb().from("stops").update({ status: done ? "done" : "pending", completed_at: done ? new Date().toISOString() : null }).eq("id", stopId);
  if (error) throw error; // not saved: nothing may be crossed out or texted
  const r = await refreshJobStatus(jobId);
  if (r?.source === "api") {
    // Gemsli deliveries: tell Gemsli's server (picked up / delivered / undone)
    fetch("/api/shipments/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId }) }).catch(() => {});
    return null;
  }
  if (r?.source !== "gdoc") return null;
  try {
    const res = await fetch("/api/gdoc/strike", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId }) });
    const j = await res.json();
    return j.message || null;
  } catch {
    return "Couldn't reach the Google Doc. It will be crossed out next time.";
  }
}

/**
 * Jobs from a customer's sheet or doc: marking a stop crosses it out there, and some customers' systems then send a
 * message that can't be taken back. So ask first, naming the address. Other jobs go straight through.
 */
export function confirmSheetMark(source: string, done: boolean, where: string): boolean {
  if (source !== "gdoc") return true;
  return confirm(done
    ? `Picked up from ${where}?\n\nThis is marked in the customer's sheet. Their system may message people right away, and that can't be taken back.`
    : `Undo ${where}?\n\nIf the customer's system already sent a message, it can't be taken back. Marking it again may send a second one.`);
}

/** The address of a stop, to show before it is marked delivered. */
export async function stopAddress(stopId: string): Promise<string | null> {
  const { data } = await sb().from("stops").select("address_text").eq("id", stopId).maybeSingle();
  return data?.address_text || null;
}

/** Pickups of this job that aren't marked done yet (Gemsli jobs have their own box scanning). */
export async function openPickups(jobId: string): Promise<{ id: string; address_text: string | null }[]> {
  const { data } = await sb().from("jobs").select("source, stops(id, kind, status, address_text)").eq("id", jobId).maybeSingle();
  if (!data || data.source === "api") return [];
  return ((data.stops || []) as any[]).filter((x) => x.kind === "pickup" && x.status === "pending");
}

// ---------- Gemsli boxes ----------
export type BoxInfo = {
  id: string; shipment_id: string; job_id: string; number: number; box_of: number; code: string; label_id?: string | null;
  scanned_in_at: string | null; scanned_out_at: string | null;
  shipments: { stop_id: string | null; status: string; recipient_name: string; address: string; box_count: number };
};

/** Boxes on these jobs (Gemsli deliveries only), lowest number first. */
export async function loadBoxes(jobIds: string[]): Promise<BoxInfo[]> {
  if (!jobIds.length) return [];
  const { data } = await sb().from("boxes")
    .select("id, shipment_id, job_id, number, box_of, code, label_id, scanned_in_at, scanned_out_at, shipments!inner(stop_id, status, recipient_name, address, box_count)")
    .in("job_id", jobIds).neq("shipments.status", "cancelled").order("number").limit(5000);
  return (data || []) as any;
}

/** The driver started an area's route: Gemsli's customers there get "arriving soon". */
export function arrivingSoon(stopIds: string[]) {
  if (!stopIds.length) return;
  fetch("/api/shipments/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arrivingStopIds: stopIds }), keepalive: true }).catch(() => {});
}

// ---------- Photos ----------
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const max = 1280;
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), "image/jpeg", 0.75));
  } catch {
    return file;
  }
}

export async function uploadPhoto(file: File, jobId: string, stopId: string | null): Promise<string> {
  const blob = await shrink(file);
  const path = `${jobId}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb().storage.from("photos").upload(path, blob, { contentType: "image/jpeg" });
  if (error) throw error;
  const { data, error: e2 } = await sb().from("photos").insert({ job_id: jobId, stop_id: stopId, path }).select("id").single();
  if (e2) throw e2;
  return data.id as string;
}

export async function textPhoto(photoIds: string | string[]): Promise<{ ok: boolean; message: string }> {
  try {
    const ids = Array.isArray(photoIds) ? photoIds : [photoIds];
    const r = await fetch("/api/send-photo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ photoIds: ids }) });
    const j = await r.json();
    return { ok: !!j.ok, message: j.message || (j.ok ? "Photo texted" : "Photo text failed") };
  } catch {
    return { ok: false, message: "No connection. Photo saved — tap Resend later." };
  }
}

/** Sends the "delivered" text for a stop without a photo. */
export async function textDelivered(stopId: string): Promise<{ ok: boolean; message: string }> {
  try {
    const r = await fetch("/api/send-photo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stopId }) });
    const j = await r.json();
    return { ok: !!j.ok, message: j.message || (j.ok ? "Text sent" : "Text failed") };
  } catch {
    return { ok: false, message: "No connection. Marked delivered — tap Resend on the job later." };
  }
}

export async function photoUrls(paths: string[]): Promise<Record<string, string>> {
  if (!paths.length) return {};
  const { data } = await sb().storage.from("photos").createSignedUrls(paths, 3600);
  const out: Record<string, string> = {};
  (data || []).forEach((d: any) => { if (d.signedUrl) out[d.path] = d.signedUrl; });
  return out;
}

// ---------- Payments ----------
export async function recordPayment(p: { customer_id: string | null; amount: number; method: string; received_on: string; note?: string; allocations: { job_id: string; amount: number }[] }) {
  const s = sb();
  const { data, error } = await s.from("payments").insert({ customer_id: p.customer_id, amount: p.amount, method: p.method, received_on: p.received_on, note: p.note || null }).select("id").single();
  if (error) throw error;
  if (p.allocations.length) {
    const { error: e2 } = await s.from("payment_allocations").insert(p.allocations.map((a) => ({ ...a, payment_id: data.id })));
    if (e2) throw e2;
  }
  return data.id as string;
}

export async function openJobsFor(customerId: string) {
  const { data } = await sb().from("job_money").select("job_id, balance, job_date").eq("customer_id", customerId).gt("balance", 0).limit(1000);
  return (data || []).map((r: any) => ({ job_id: r.job_id, balance: Number(r.balance), job_date: r.job_date as string }));
}

/** Where things picked up at this address usually go (learned from all past jobs, any customer). */
export async function usualDropoffsFrom(pickupAddress: string): Promise<{ address_text: string; area: string | null; contact_id: string | null; count: number }[]> {
  const line = pickupAddress.trim();
  if (line.length < 4) return [];
  const s = sb();
  const { data: picks } = await s.from("stops").select("job_id").eq("kind", "pickup").ilike("address_text", line.replace(/[%_]/g, "\\$&")).limit(300);
  const ids = [...new Set((picks || []).map((p: any) => p.job_id))];
  if (!ids.length) return [];
  const counts = new Map<string, { address_text: string; area: string | null; contact_id: string | null; count: number }>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data: drops } = await s.from("stops").select("address_text, area, contact_id").eq("kind", "dropoff").in("job_id", ids.slice(i, i + 150));
    (drops || []).forEach((d: any) => {
      if (!d.address_text || d.address_text.trim().toLowerCase() === line.toLowerCase()) return;
      const k = d.address_text.trim().toLowerCase();
      const c = counts.get(k) || { address_text: d.address_text.trim(), area: d.area, contact_id: d.contact_id, count: 0 };
      c.count++;
      counts.set(k, c);
    });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 4);
}
