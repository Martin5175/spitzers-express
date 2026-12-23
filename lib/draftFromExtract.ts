// Turns jobs read by the AI (from a voice memo, a WhatsApp message or a Google Doc) into job drafts:
// names are matched to saved contacts, missing addresses and prices are filled from past trips.
import type { Address, Contact } from "./types";
import type { HistJob, PreferredPrice } from "./suggest";
import { patternsFor } from "./suggest";
import { findMatches } from "./match";
import { detectArea } from "./areas";
import { emptyStop, type Draft, type DraftStop, type JobSource } from "./jobs-core";

export type Extracted = {
  customer: string | null; date: string | null; description: string | null; price: number | null; notes: string | null; unclear: string[];
  stops: { kind: "pickup" | "dropoff"; name: string | null; address: string | null; instructions: string | null }[];
  lines?: number[]; // Google Doc only: which new lines this job came from
};

export function matchName(name: string | null, contacts: Contact[], flags: string[], role: string): { id: string | null; sure: boolean } {
  if (!name) return { id: null, sure: false };
  const m = findMatches(name, contacts, 0.6);
  if (!m.length) { flags.push(`${role} “${name}” isn't saved yet — pick or add them.`); return { id: null, sure: false }; }
  const [top, second] = m;
  if (second && top.score - second.score < 0.06) {
    flags.push(`${role} “${name}” could be ${top.item.name} or ${second.item.name} — I picked ${top.item.name}.`);
    return { id: top.item.id, sure: false };
  }
  if (top.score < 0.97) {
    flags.push(`Heard “${name}”, matched to ${top.item.name}.`);
    return { id: top.item.id, sure: false };
  }
  return { id: top.item.id, sure: true };
}

export async function buildDraft(
  x: Extracted,
  contacts: Contact[],
  addrs: Address[],
  history: (customerId: string) => Promise<{ jobs: HistJob[]; preferred: PreferredPrice[] }>,
  opts: { source: JobSource; today: string; customerId?: string | null }
): Promise<Draft> {
  const flags: string[] = [...(x.unclear || [])];
  const suggested: string[] = [];
  // From a customer's doc nobody checks the job first, so only a certain name match may fill anything in
  const strict = opts.source === "gdoc";
  let cust: { id: string | null; sure: boolean };
  if (opts.customerId) cust = { id: opts.customerId, sure: true };
  else {
    cust = matchName(x.customer, contacts, flags, "Customer");
    if (!x.customer) flags.push("No customer was mentioned.");
  }
  if (cust.id && !cust.sure) suggested.push("customer");

  let stops: DraftStop[] = (x.stops || []).map((s) => {
    const m = matchName(s.name, contacts, flags, s.kind === "pickup" ? "Pickup" : "Drop-off");
    if (strict && !m.sure && m.id) { m.id = null; flags.push(`“${s.name}” was not linked to a saved name.`); }
    const st: DraftStop = {
      kind: s.kind === "pickup" ? "pickup" : "dropoff",
      contact_id: m.id, address_id: null, address_text: s.address || "", area: detectArea(s.address),
      instructions: [strict && s.name && !m.id ? `Name: ${s.name}` : "", s.instructions || ""].filter(Boolean).join(" · "), suggested: m.id && !m.sure ? ["contact"] : [],
    };
    if (!st.address_text && m.id) {
      const known = addrs.find((a) => a.contact_id === m.id);
      if (known) {
        st.address_text = known.line; st.address_id = known.id; st.area = known.area || detectArea(known.line);
        st.suggested = [...(st.suggested || []), "address"];
      }
    }
    return st;
  });

  let price = x.price != null ? String(x.price) : "";
  let priceWhy: string | undefined;
  if (cust.id) {
    const h = await history(cust.id);
    const pats = patternsFor(h.jobs, h.preferred, opts.today);
    if (!stops.length && pats[0]) {
      // Only the customer was named: use their usual trip
      stops = pats[0].stops.map((s) => ({
        kind: s.kind, contact_id: s.contact_id, address_id: s.address_id, address_text: s.address_text || "",
        area: s.area || detectArea(s.address_text), instructions: s.instructions || "", suggested: ["contact", "address"],
      }));
      flags.push("No stops were given — filled in this customer's usual trip.");
    } else if (opts.customerId && stops.length && !stops.some((s) => s.kind === "pickup")) {
      // Google Doc lines usually only say where to deliver: pick up where this customer's trips usually start
      const usual = pats.map((p) => p.stops.find((s) => s.kind === "pickup")).find((s) => s && (s.address_text || s.contact_id));
      const saved = addrs.find((a) => a.contact_id === cust.id);
      if (usual) {
        stops.unshift({ kind: "pickup", contact_id: usual.contact_id, address_id: usual.address_id, address_text: usual.address_text || "", area: usual.area || detectArea(usual.address_text), instructions: "", suggested: ["contact", "address"] });
        flags.push("No pickup was given — used this customer's usual pickup.");
      } else if (strict) {
        // the customer's saved addresses include past drop-offs, so none of them can be assumed
        stops.unshift({ ...emptyStop("pickup"), contact_id: cust.id });
      } else if (saved) {
        stops.unshift({ kind: "pickup", contact_id: cust.id, address_id: saved.id, address_text: saved.line, area: saved.area || detectArea(saved.line), instructions: "", suggested: ["address"] });
        flags.push("No pickup was given — used the customer's saved address.");
      }
    }
    if (!price) {
      const p = pats[0]?.price;
      if (p) { price = String(p.amount); priceWhy = p.why; suggested.push("price"); }
    }
  }
  if (!stops.length) stops = [emptyStop("pickup"), emptyStop("dropoff")];
  stops.forEach((s, i) => { if (!s.address_text) flags.push(`Stop ${i + 1} (${s.kind === "pickup" ? "pick up" : "drop off"}) has no address.`); });
  if (!price) flags.push("No price was given.");

  // From a doc or message, a past date means an old line: it goes on today's route. Voice memos may log past jobs.
  const valid = !!x.date && /^\d{4}-\d{2}-\d{2}$/.test(x.date);
  const date = valid && (opts.source === "voice" || x.date! >= opts.today) ? x.date! : opts.today;
  return {
    job_date: date,
    customer_id: cust.id, description: x.description || "", notes: x.notes || "", price, priceWhy,
    invoice_requested: false, stops, suggested, flags: [...new Set(flags)], source: opts.source,
  };
}
