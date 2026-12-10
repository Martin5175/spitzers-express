// Gemsli deliveries (shipments) and their boxes: checks, codes, day shapes and status.
// No database or network here, so it runs in the browser, on the server and in tests.

export const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** The shape printed on a label for each delivery day, so a box from another day stands out. */
export const DAY_SHAPES: Record<Weekday, string> = {
  SUN: "circle", MON: "square", TUE: "triangle", WED: "diamond", THU: "star", FRI: "hexagon", SAT: "cross",
};

export function weekdayOf(dateISO: string): Weekday {
  const [y, m, d] = dateISO.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
}

export function shortDate(dateISO: string): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).toUpperCase();
}

export function addDaysISO(dateISO: string, n: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n, 12)).toISOString().slice(0, 10);
}

// No 0/O, 1/I/L, so a code read by eye can't be mixed up
const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** Random code for a box, printed in its QR code. */
export function newBoxCode(len = 10): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

/** Gets the box code out of what a QR code says (".../b/CODE" or just the code). */
export function codeFromQr(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = text.trim();
  const m = t.match(/\/b\/([A-Za-z0-9]{6,20})(?:[/?#]|$)/);
  if (m) return m[1].toUpperCase();
  if (/^[A-Za-z0-9]{8,20}$/.test(t)) return t.toUpperCase();
  return null;
}

// ---------- Box IDs on the labels: GE121001 ----------

/** The 2 letters a customer's box IDs start with: the first 2 letters of its name (Gemsli → GE). */
export function prefixFrom(name: string | null | undefined): string {
  const letters = (name || "").normalize("NFKD").replace(/[^A-Za-z]/g, "").toUpperCase();
  return (letters + "XX").slice(0, 2);
}

/**
 * A box's ID: the customer's letters, the pickup day's month and day, and the box's place in that
 * day's count for the customer, at least 2 digits. Gemsli, Dec 10, first box → GE121001.
 */
export function boxLabelId(prefix: string, pickupDateISO: string, n: number): string {
  return prefix.toUpperCase() + pickupDateISO.slice(5, 7) + pickupDateISO.slice(8, 10) + String(n).padStart(2, "0");
}

/** "GE121001" → "GE-121001", as printed. */
export function prettyBoxId(id: string): string {
  const m = id.match(/^([A-Z]+)(\d+)$/);
  return m ? `${m[1]}-${m[2]}` : id;
}

/** What the driver typed ("ge-1210 01") as a box ID, or null if it can't be one. */
export function cleanBoxId(text: string | null | undefined): string | null {
  const t = String(text || "").toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z]{2}\d{6,7}$/.test(t) ? t : null;
}

// ---------- Checking what Gemsli sends ----------

export type ShipmentInput = {
  reference: string;
  pickup_date: string;
  delivery_date: string;
  recipient: { name: string; phone: string | null; address: string; instructions: string | null };
  boxes: number;
  price: number;
  notes: string | null;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");

/**
 * Checks a new delivery from Gemsli. `today` is today's date in New York (YYYY-MM-DD).
 * Delivery dates can be booked up to 60 days ahead; no date means today.
 */
export function checkShipmentInput(body: any, today: string): { ok: true; value: ShipmentInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!body || typeof body !== "object") return { ok: false, errors: ["Send a JSON object."] };
  const r = body.recipient && typeof body.recipient === "object" ? body.recipient : {};

  const reference = str(body.reference, 100);
  if (!reference) errors.push("reference is required (your order number).");

  const date = body.delivery_date == null || body.delivery_date === "" ? today : str(body.delivery_date, 10);
  const dateErr = checkDate(date, "delivery_date", today);
  if (dateErr) errors.push(dateErr);
  // Picked up the same day it's delivered, unless they ask to hold the boxes
  const pickup = body.pickup_date == null || body.pickup_date === "" ? date : str(body.pickup_date, 10);
  const pickupErr = checkDate(pickup, "pickup_date", today);
  if (pickupErr) errors.push(pickupErr);
  else if (!dateErr && pickup > date) errors.push("pickup_date can't be after delivery_date.");

  const name = str(r.name, 120);
  const address = str(r.address, 300);
  if (!name) errors.push("recipient.name is required.");
  if (!address) errors.push("recipient.address is required.");

  const boxes = Number(body.boxes);
  if (!Number.isInteger(boxes) || boxes < 1 || boxes > 99) errors.push("boxes must be a whole number from 1 to 99.");

  const price = cleanPrice(body.price);
  if (price == null) errors.push("price is required, in dollars, e.g. 18.50.");

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      reference, pickup_date: pickup, delivery_date: date,
      recipient: { name, address, phone: str(r.phone, 40) || null, instructions: str(r.instructions, 300) || null },
      boxes, price: price!, notes: str(body.notes, 1000) || null,
    },
  };
}

function checkDate(date: string, field: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + "T12:00:00Z")) || addDaysISO(date, 0) !== date) return `${field} must look like 2026-12-08.`;
  if (date < today) return `${field} can't be in the past.`;
  if (date > addDaysISO(today, 60)) return `${field} can be at most 60 days ahead.`;
  return null;
}

function cleanPrice(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : Number(v);
  return v == null || v === "" || !isFinite(n) || n < 0 || n > 100000 ? null : Math.round(n * 100) / 100;
}

// ---------- Holding boxes, cancelling ----------

/** Whole days from one date to another (2026-12-08 → 2026-12-10 is 2). */
export function daysBetween(fromISO: string, toISO: string): number {
  return Math.round((Date.parse(toISO + "T12:00:00Z") - Date.parse(fromISO + "T12:00:00Z")) / 86400000);
}

export const HOLD_FEE_PER_BOX_PER_DAY = 3;

/** Holding fee: every box, for every day between pickup and delivery. */
export function holdFee(pickupDate: string, deliveryDate: string, boxes: number, rate = HOLD_FEE_PER_BOX_PER_DAY): number {
  const days = Math.max(0, daysBetween(pickupDate, deliveryDate));
  return Math.round(days * boxes * rate * 100) / 100;
}

/**
 * A delivery can be cancelled (or its pickup day moved) until midnight going into its pickup day,
 * New York time. On the pickup day itself, it can't.
 */
export function pickupOpen(pickupDate: string, today: string): boolean {
  return today < pickupDate;
}

// ---------- Changes from the customer ----------

export type ShipmentNow = {
  status: ShipmentStatus; pickup_date: string; delivery_date: string; box_count: number; price: number;
  recipient_name: string; recipient_phone: string | null; address: string; instructions: string | null; notes: string | null;
};

export type ChangePlan = {
  pickup_date: string; delivery_date: string; box_count: number; price: number;
  recipient_name: string; recipient_phone: string | null; address: string; instructions: string | null; notes: string | null;
  pickupMoved: boolean; boxesChanged: boolean; addressChanged: boolean; recipientChanged: boolean;
  /** Something printed on the labels changed, so they need printing again. */
  labelsChanged: boolean;
  /** What changed, in words, for the driver's pop-up. */
  lines: string[];
};

/**
 * Checks a change the customer sent (PATCH) against the delivery as it is now.
 * Only the fields that are sent change. Doesn't know about the driver's route; the server checks that.
 *
 * - Delivered or cancelled: nothing can change.
 * - Boxes: only before pickup.
 * - Pickup day: only until midnight going into the current pickup day.
 * - Delivery day: not before the pickup day. If only delivery_date is sent while the pickup can still
 *   move and the boxes weren't being held, the pickup moves with it (no holding fee).
 */
export function planChange(now: ShipmentNow, body: any, today: string): { ok: true; plan: ChangePlan } | { ok: false; status: number; errors: string[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, status: 422, errors: ["Send a JSON object with the fields to change."] };
  if (now.status === "delivered") return { ok: false, status: 409, errors: ["It was already delivered. It can't be changed."] };
  if (now.status === "cancelled") return { ok: false, status: 409, errors: ["It was cancelled. Book it again with a new reference."] };

  const errors: string[] = [];
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  const r = has("recipient") && body.recipient && typeof body.recipient === "object" ? body.recipient : {};
  const hasR = (k: string) => Object.prototype.hasOwnProperty.call(r, k) && r[k] !== undefined;
  if (has("reference")) errors.push("reference can't be changed.");

  const open = pickupOpen(now.pickup_date, today);
  const pickedUp = now.status !== "scheduled";

  let delivery = now.delivery_date;
  if (has("delivery_date")) {
    delivery = str(body.delivery_date, 10);
    const e = checkDate(delivery, "delivery_date", today);
    if (e) errors.push(e);
  }
  let pickup = now.pickup_date;
  if (has("pickup_date")) {
    const want = str(body.pickup_date, 10);
    if (want !== now.pickup_date) {
      if (pickedUp) errors.push("The boxes were already picked up, so pickup_date can't change.");
      else if (!open) errors.push("pickup_date can only change until midnight before the pickup day.");
      else {
        const e = checkDate(want, "pickup_date", today);
        if (e) errors.push(e);
        else pickup = want;
      }
    }
  } else if (has("delivery_date") && open && !pickedUp && now.pickup_date === now.delivery_date) {
    pickup = delivery; // a simple move: pick up and deliver on the new day
  }
  if (!errors.length && pickup > delivery) errors.push(`delivery_date can't be before the pickup day (${pickup}).`);

  let boxes = now.box_count;
  if (has("boxes")) {
    const b = Number(body.boxes);
    if (!Number.isInteger(b) || b < 1 || b > 99) errors.push("boxes must be a whole number from 1 to 99.");
    else if (b !== now.box_count && pickedUp) errors.push("The boxes were already picked up, so the number of boxes can't change.");
    else boxes = b;
  }

  let price = Number(now.price);
  if (has("price")) {
    const p = cleanPrice(body.price);
    if (p == null) errors.push("price must be in dollars, e.g. 18.50.");
    else price = p;
  }

  let name = now.recipient_name, phone = now.recipient_phone, address = now.address, instructions = now.instructions;
  if (hasR("name")) { name = str(r.name, 120); if (!name) errors.push("recipient.name can't be empty."); }
  if (hasR("address")) { address = str(r.address, 300); if (!address) errors.push("recipient.address can't be empty."); }
  if (hasR("phone")) phone = str(r.phone, 40) || null;
  if (hasR("instructions")) instructions = str(r.instructions, 300) || null;
  const notes = has("notes") ? str(body.notes, 1000) || null : now.notes;

  if (errors.length) return { ok: false, status: 422, errors };

  const lines: string[] = [];
  const nice = (d: string) => `${shortDate(d)} (${weekdayOf(d)})`;
  if (pickup !== now.pickup_date) lines.push(`Pickup day: ${nice(now.pickup_date)} → ${nice(pickup)}`);
  if (delivery !== now.delivery_date) lines.push(`Delivery day: ${nice(now.delivery_date)} → ${nice(delivery)}`);
  if (address !== now.address) lines.push(`Address: ${now.address} → ${address}`);
  if (name !== now.recipient_name) lines.push(`Name: ${now.recipient_name} → ${name}`);
  if (phone !== now.recipient_phone) lines.push(`Phone: ${now.recipient_phone || "none"} → ${phone || "none"}`);
  if (instructions !== now.instructions) lines.push(`Instructions: ${instructions || "none"}`);
  if (boxes !== now.box_count) lines.push(`Boxes: ${now.box_count} → ${boxes}`);
  if (price !== Number(now.price)) lines.push(`Price: $${Number(now.price).toFixed(2)} → $${price.toFixed(2)}`);
  if (notes !== now.notes) lines.push(`Notes: ${notes || "none"}`);

  const pickupMoved = pickup !== now.pickup_date;
  const boxesChanged = boxes !== now.box_count;
  const addressChanged = address !== now.address;
  const recipientChanged = name !== now.recipient_name || phone !== now.recipient_phone;
  return {
    ok: true,
    plan: {
      pickup_date: pickup, delivery_date: delivery, box_count: boxes, price,
      recipient_name: name, recipient_phone: phone, address, instructions, notes,
      pickupMoved, boxesChanged, addressChanged, recipientChanged,
      labelsChanged: pickupMoved || boxesChanged || addressChanged || recipientChanged || delivery !== now.delivery_date || instructions !== now.instructions,
      lines,
    },
  };
}

// ---------- Status ----------

export type ShipmentStatus = "scheduled" | "picked_up" | "arriving_soon" | "delivered" | "cancelled";

/**
 * Where a delivery is now.
 * picked_up: all its boxes were scanned at pickup, or the driver marked the pickup done.
 * arriving_soon: the driver started the route for its area.
 * delivered: the driver marked the drop-off delivered.
 */
export function shipmentStatus(x: {
  cancelled: boolean; dropoffDone: boolean; pickupDone: boolean; arrivingSoon: boolean;
  boxes: { scanned_in_at: string | null; scanned_out_at: string | null }[];
}): ShipmentStatus {
  if (x.cancelled) return "cancelled";
  if (x.dropoffDone) return "delivered";
  const allIn = x.boxes.length > 0 && x.boxes.every((b) => b.scanned_in_at || b.scanned_out_at);
  if (!(x.pickupDone || allIn)) return "scheduled";
  return x.arrivingSoon ? "arriving_soon" : "picked_up";
}

/** Box numbers not scanned yet, for "missing" lists. */
export function missingNumbers(boxes: { number: number; scanned_in_at?: string | null; scanned_out_at?: string | null }[], mode: "in" | "out"): number[] {
  return boxes
    .filter((b) => (mode === "in" ? !(b.scanned_in_at || b.scanned_out_at) : !b.scanned_out_at))
    .map((b) => b.number)
    .sort((a, b) => a - b);
}

/** "3, 5–8, 12" */
export function numberRanges(nums: number[]): string {
  const s = [...new Set(nums)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}–${s[j]}` : j > i ? `${s[i]}, ${s[j]}` : `${s[i]}`);
    i = j;
  }
  return out.join(", ");
}

// ---------- Tracking ----------

/** "SX" + 12 letters/numbers from CODE_CHARS. The database makes them (new_tracking_number()); this is the same format. */
export const TRACKING_RE = /^SX[2-9A-HJKMNP-Z]{12}$/;

export function newTrackingNumber(): string {
  return "SX" + newBoxCode(12);
}

/** What a customer typed ("sx7kq-4m9t z2hab") as a tracking number, or null if it can't be one. */
export function cleanTrackingNumber(text: string | null | undefined): string | null {
  if (!text) return null;
  const t = String(text).toUpperCase().replace(/[\s-]/g, "");
  return TRACKING_RE.test(t) ? t : null;
}

export type TrackingStep = { key: "scheduled" | "picked_up" | "arriving_soon" | "delivered"; label: string; done: boolean; at: string | null };

/** The four steps on the public tracking page, ticked up to where the delivery is now. */
export function trackingSteps(x: { status: ShipmentStatus; created_at: string; picked_up_at: string | null; arriving_soon_at: string | null; delivered_at: string | null }): TrackingStep[] {
  const order: ShipmentStatus[] = ["scheduled", "picked_up", "arriving_soon", "delivered"];
  const reached = x.status === "cancelled" ? -1 : order.indexOf(x.status);
  return [
    { key: "scheduled", label: "Scheduled", done: reached >= 0, at: x.created_at },
    { key: "picked_up", label: "Picked up", done: reached >= 1, at: reached >= 1 ? x.picked_up_at : null },
    { key: "arriving_soon", label: "Arriving soon", done: reached >= 2, at: reached >= 2 ? x.arriving_soon_at : null },
    { key: "delivered", label: "Delivered", done: reached >= 3, at: reached >= 3 ? x.delivered_at : null },
  ];
}
