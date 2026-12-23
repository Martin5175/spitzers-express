/** US phone to +1XXXXXXXXXX, or null if it doesn't look like a phone number. */
export function toE164(p?: string | null): string | null {
  if (!p) return null;
  const d = p.replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  if (p.trim().startsWith("+") && d.length >= 10) return "+" + d;
  return null;
}

/** The phone number written on a stop from a customer's sheet ("Name: X · Phone: 845-555-1234 · …"). */
export function phoneInNote(note: string | null | undefined): string | null {
  return note?.match(/(?:^| · )Phone: ([^·]*\d)/)?.[1].trim() || null;
}
