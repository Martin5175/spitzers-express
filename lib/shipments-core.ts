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

// ---------- Checking what Gemsli sends ----------

export type ShipmentInput = {
  reference: string;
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

  let date = body.delivery_date == null || body.delivery_date === "" ? today : str(body.delivery_date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + "T12:00:00Z"))) errors.push("delivery_date must look like 2026-12-08.");
  else if (date < today) errors.push("delivery_date can't be in the past.");
  else if (date > addDaysISO(today, 60)) errors.push("delivery_date can be at most 60 days ahead.");

  const name = str(r.name, 120);
  const address = str(r.address, 300);
  if (!name) errors.push("recipient.name is required.");
  if (!address) errors.push("recipient.address is required.");

  const boxes = Number(body.boxes);
  if (!Number.isInteger(boxes) || boxes < 1 || boxes > 99) errors.push("boxes must be a whole number from 1 to 99.");

  const price = typeof body.price === "string" ? Number(body.price.replace(/[$,\s]/g, "")) : Number(body.price);
  if (body.price == null || body.price === "" || !isFinite(price) || price < 0 || price > 100000) errors.push("price is required, in dollars, e.g. 18.50.");

  if (errors.length) return { ok: false, errors };
  date = date as string;
  return {
    ok: true,
    value: {
      reference, delivery_date: date,
      recipient: { name, address, phone: str(r.phone, 40) || null, instructions: str(r.instructions, 300) || null },
      boxes, price: Math.round(price * 100) / 100, notes: str(body.notes, 1000) || null,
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
