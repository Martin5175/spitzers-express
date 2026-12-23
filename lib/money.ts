export function money(n: number | null | undefined): string {
  const v = Number(n || 0);
  return "$" + (Math.round(v * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

export type OpenJob = { job_id: string; job_date: string; balance: number };

/** Splits a lump-sum payment across open jobs, oldest first. Leftover stays as credit. */
export function allocateOldestFirst(amount: number, open: OpenJob[]): { allocations: { job_id: string; amount: number }[]; leftover: number } {
  let left = Math.round(amount * 100);
  const allocations: { job_id: string; amount: number }[] = [];
  const sorted = [...open].filter((j) => j.balance > 0).sort((a, b) => a.job_date.localeCompare(b.job_date));
  for (const j of sorted) {
    if (left <= 0) break;
    const bal = Math.round(j.balance * 100);
    const take = Math.min(bal, left);
    allocations.push({ job_id: j.job_id, amount: take / 100 });
    left -= take;
  }
  return { allocations, leftover: left / 100 };
}

export const METHODS = ["Zelle", "Cash", "Check", "Card", "Other"] as const;

/**
 * Re-splits an edited payment. The jobs it already paid are paid first (in the same order),
 * then the customer's oldest unpaid jobs. `open` balances must not include this payment.
 */
export function reallocate(amount: number, keepFirst: string[], open: OpenJob[]): { allocations: { job_id: string; amount: number }[]; leftover: number } {
  let left = Math.round(amount * 100);
  const allocations: { job_id: string; amount: number }[] = [];
  for (const id of keepFirst) {
    const j = open.find((x) => x.job_id === id);
    if (!j || left <= 0) continue;
    const take = Math.min(Math.round(j.balance * 100), left);
    if (take > 0) { allocations.push({ job_id: id, amount: take / 100 }); left -= take; }
  }
  const rest = allocateOldestFirst(left / 100, open.filter((j) => !keepFirst.includes(j.job_id)));
  return { allocations: [...allocations, ...rest.allocations], leftover: rest.leftover };
}

/** Plain counting numbers with at least 4 digits: 0001, 0002… Carries on from older invoices, which looked like INV-2026-0012 (next: 0013). */
export function nextInvoiceNumber(recent: string[]): string {
  return String(Math.max(0, ...recent.map((n) => Number(/\d+$/.exec(n)?.[0] || 0))) + 1).padStart(4, "0");
}
