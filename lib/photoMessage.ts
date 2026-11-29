export const DEFAULT_PHOTO_MESSAGE =
  "Hi {customer}, your delivery to {address} was completed at {time}. Photo attached. Thank you! – {business} {phone}. Reply STOP to opt out.";

export const PLACEHOLDERS: [string, string][] = [
  ["{customer}", "customer name"],
  ["{receiver}", "who received it"],
  ["{address}", "drop-off address"],
  ["{item}", "what was delivered"],
  ["{time}", "time delivered"],
  ["{date}", "date"],
  ["{business}", "Spitzer's Express"],
  ["{phone}", "845-781-6392"],
];

export function fillMessage(tpl: string, v: Record<string, string | null | undefined>): string {
  return tpl
    .replace(/\{(\w+)\}/g, (m, k) => (k in v ? (v[k] || "").trim() : m))
    .replace(/\s+([,.!])/g, "$1")
    .replace(/ {2,}/g, " ")
    .replace(/\bto\s+was\b/, "was")
    .trim();
}

/** The same message for a delivery text sent without a photo: drops "Photo attached." and similar. */
export function withoutPhoto(text: string): string {
  return text
    .replace(/\s*\bsee\s+(the\s+)?(attached\s+)?photos?( attached)?\b[.!]?/gi, "")
    .replace(/\s*\b(a\s+|the\s+)?(delivery\s+)?photos?\s+(is\s+|are\s+)?(attached|included|below)\b[.!]?/gi, "")
    .replace(/ {2,}/g, " ")
    .trim();
}
