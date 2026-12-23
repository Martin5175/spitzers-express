// Job saving that works both in the browser and on the server (Google Doc / WhatsApp jobs).
import type { SupabaseClient } from "@supabase/supabase-js";
import { detectArea } from "./areas";
import { patternKey, type HistJob, type PreferredPrice } from "./suggest";

export type JobSource = "manual" | "voice" | "gdoc" | "whatsapp";

export type DraftStop = {
  id?: string;
  kind: "pickup" | "dropoff";
  contact_id: string | null;
  address_id: string | null;
  address_text: string;
  area: string | null;
  instructions: string;
  status?: "pending" | "done";
  suggested?: string[]; // which fields were suggested rather than told
};
export type Draft = {
  id?: string;
  job_date: string;
  customer_id: string | null;
  description: string;
  notes: string;
  price: string;
  priceWhy?: string;
  invoice_requested: boolean;
  stops: DraftStop[];
  suggested?: string[];
  flags?: string[];
  source?: JobSource;
};

export function emptyStop(kind: "pickup" | "dropoff"): DraftStop {
  return { kind, contact_id: null, address_id: null, address_text: "", area: null, instructions: "", suggested: [] };
}

export function draftPatternKey(d: Draft) {
  return patternKey(d.stops.map((s) => ({ kind: s.kind, contact_id: s.contact_id, address_id: s.address_id, address_text: s.address_text || null, area: s.area, instructions: null })));
}

export async function customerHistoryWith(s: SupabaseClient, customerId: string): Promise<{ jobs: HistJob[]; preferred: PreferredPrice[] }> {
  const [{ data: jobs }, { data: pref }] = await Promise.all([
    s.from("jobs").select("id, job_date, price, description, delivery_status, stops(kind, seq, contact_id, address_id, address_text, area, instructions)")
      .eq("customer_id", customerId).neq("delivery_status", "cancelled")
      .order("job_date", { ascending: false }).order("created_at", { ascending: false }).limit(150),
    s.from("preferred_prices").select("pattern_key, amount, label").eq("customer_id", customerId),
  ]);
  return {
    jobs: (jobs || []).map((j: any) => ({
      ...j, price: j.price == null ? null : Number(j.price),
      stops: (j.stops || []).sort((a: any, b: any) => a.seq - b.seq),
    })),
    preferred: (pref || []).map((p: any) => ({ ...p, amount: Number(p.amount) })),
  };
}

/** Saves a job and its stops. New addresses are remembered on the stop's contact (or the customer). */
export async function saveDraftWith(s: SupabaseClient, d: Draft): Promise<string> {
  // Remember addresses
  for (const st of d.stops) {
    const line = st.address_text.trim();
    if (!line) { st.address_id = null; continue; }
    if (!st.area) st.area = detectArea(line);
    const owner = st.contact_id || d.customer_id;
    if (st.address_id) {
      const { data: a } = await s.from("addresses").select("line").eq("id", st.address_id).maybeSingle();
      if (a && a.line.trim().toLowerCase() === line.toLowerCase()) {
        if (st.area) await s.from("addresses").update({ area: st.area }).eq("id", st.address_id);
        continue;
      }
    }
    let q = s.from("addresses").select("id, area").ilike("line", line.replace(/[%_]/g, "\\$&"));
    q = owner ? q.eq("contact_id", owner) : q.is("contact_id", null);
    const { data: found } = await q.limit(1);
    if (found && found.length) st.address_id = found[0].id;
    else {
      const { data: na } = await s.from("addresses").insert({ contact_id: owner, line, area: st.area }).select("id").single();
      st.address_id = na?.id || null;
    }
  }
  const row = {
    job_date: d.job_date,
    customer_id: d.customer_id,
    description: d.description.trim() || null,
    notes: d.notes.trim() || null,
    price: d.price.trim() === "" ? null : Number(d.price),
    invoice_requested: d.invoice_requested,
    source: d.source || "manual",
  };
  let jobId = d.id;
  if (jobId) {
    // an edit keeps where the job came from (Google Doc, Gemsli…) unless told otherwise
    const { source: _keep, ...edit } = row;
    const { error } = await s.from("jobs").update(d.source ? row : edit).eq("id", jobId);
    if (error) throw error;
  } else {
    const { data, error } = await s.from("jobs").insert(row).select("id").single();
    if (error) throw error;
    jobId = data.id as string;
  }
  // route order: new stops go to the end of that day's list
  const { data: dayStops } = await s.from("stops").select("route_order, jobs!inner(job_date)").eq("jobs.job_date", d.job_date).order("route_order", { ascending: false }).limit(1);
  let next = dayStops && dayStops.length ? Number(dayStops[0].route_order) + 1 : 1;

  const keepIds = d.stops.filter((x) => x.id).map((x) => x.id!);
  if (d.id) {
    const { data: existing } = await s.from("stops").select("id").eq("job_id", jobId);
    const remove = (existing || []).map((x: any) => x.id).filter((id: string) => !keepIds.includes(id));
    if (remove.length) await s.from("stops").delete().in("id", remove);
  }
  for (let i = 0; i < d.stops.length; i++) {
    const st = d.stops[i];
    const r = {
      job_id: jobId, seq: i, kind: st.kind, contact_id: st.contact_id, address_id: st.address_id,
      address_text: st.address_text.trim() || null, area: st.area, instructions: st.instructions.trim() || null,
    };
    const { error } = st.id ? await s.from("stops").update(r).eq("id", st.id) : await s.from("stops").insert({ ...r, route_order: next++ });
    if (error) {
      if (!d.id) await s.from("jobs").delete().eq("id", jobId); // never leave a job without its stops
      throw error;
    }
  }
  await refreshJobStatusWith(s, jobId!);
  return jobId!;
}

/** Works out upcoming / picked up / delivered from the stops. Returns the job's status and where it came from. */
export async function refreshJobStatusWith(s: SupabaseClient, jobId: string): Promise<{ status: string; source: string } | null> {
  const { data: job } = await s.from("jobs").select("delivery_status, source").eq("id", jobId).single();
  if (!job) return null;
  if (job.delivery_status === "cancelled") return { status: "cancelled", source: job.source };
  const { data: stops } = await s.from("stops").select("kind, status").eq("job_id", jobId);
  const list = stops || [];
  const drops = list.filter((x: any) => x.kind === "dropoff");
  const picks = list.filter((x: any) => x.kind === "pickup");
  let status = "upcoming";
  if (drops.length && drops.every((x: any) => x.status === "done")) status = "delivered";
  else if (picks.length && picks.every((x: any) => x.status === "done")) status = "picked_up";
  else if (!list.length) status = job.delivery_status;
  if (status !== job.delivery_status) await s.from("jobs").update({ delivery_status: status }).eq("id", jobId);
  return { status, source: job.source };
}
