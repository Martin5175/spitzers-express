"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Sheet, toast } from "./Shell";
import { sb } from "@/lib/supabase-browser";
import { openJobsFor } from "@/lib/data";
import { METHODS, money, reallocate, type OpenJob } from "@/lib/money";
import { niceDate } from "@/lib/dates";

type Payment = { id: string; customer_id: string | null; amount: number; method: string | null; received_on: string; note: string | null; contacts?: { name: string } | null };

/** Tap a payment to change it (amount, how, date, note) or cancel it. */
export default function EditPaymentSheet({ paymentId, onClose, onSaved }: { paymentId: string | null; onClose: () => void; onSaved: () => void }) {
  const [p, setP] = useState<Payment | null>(null);
  const [prev, setPrev] = useState<string[]>([]); // jobs this payment paid, in order
  const [open, setOpen] = useState<OpenJob[]>([]); // balances as if this payment didn't exist
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Zelle");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!paymentId) { setP(null); return; }
    (async () => {
      const s = sb();
      const [{ data: pay }, { data: al }] = await Promise.all([
        s.from("payments").select("*, contacts(name)").eq("id", paymentId).single(),
        s.from("payment_allocations").select("job_id, amount").eq("payment_id", paymentId),
      ]);
      if (!pay) { toast("Payment not found"); onClose(); return; }
      const mine = new Map<string, number>();
      (al || []).forEach((a: any) => mine.set(a.job_id, (mine.get(a.job_id) || 0) + Number(a.amount)));
      const ids = [...mine.keys()];
      const [{ data: jm }, others] = await Promise.all([
        ids.length ? s.from("job_money").select("job_id, balance, job_date").in("job_id", ids) : Promise.resolve({ data: [] as any[] }),
        pay.customer_id ? openJobsFor(pay.customer_id) : Promise.resolve([] as OpenJob[]),
      ]);
      const list = new Map<string, OpenJob>();
      others.forEach((j) => list.set(j.job_id, j));
      (jm || []).forEach((j: any) => list.set(j.job_id, { job_id: j.job_id, job_date: j.job_date, balance: Number(j.balance) + (mine.get(j.job_id) || 0) }));
      const all = [...list.values()];
      setOpen(all);
      setPrev(ids.sort((a, b) => (list.get(a)?.job_date || "").localeCompare(list.get(b)?.job_date || "")));
      setP({ ...pay, amount: Number(pay.amount) });
      setAmount(String(Number(pay.amount)));
      setMethod(pay.method || "Other");
      setDate(pay.received_on);
      setNote(pay.note || "");
    })();
  }, [paymentId]); // eslint-disable-line

  const plan = useMemo(() => reallocate(Number(amount) || 0, prev, open), [amount, prev, open]);
  const dateOf = (id: string) => open.find((j) => j.job_id === id)?.job_date || "";
  const changed = !!p && (Number(amount) !== p.amount || method !== (p.method || "Other") || date !== p.received_on || note.trim() !== (p.note || ""));
  const who = p?.contacts?.name || "No customer";

  async function save() {
    if (!p) return;
    setBusy(true);
    try {
      const s = sb();
      const { error } = await s.from("payments").update({ amount: Number(amount), method, received_on: date, note: note.trim() || null }).eq("id", p.id);
      if (error) throw error;
      if (Number(amount) !== p.amount) {
        // money changed: split it across the jobs again
        await s.from("payment_allocations").delete().eq("payment_id", p.id);
        if (plan.allocations.length) {
          const { error: e2 } = await s.from("payment_allocations").insert(plan.allocations.map((a) => ({ ...a, payment_id: p.id })));
          if (e2) throw e2;
        }
      }
      toast("Payment updated ✓");
      onSaved(); onClose();
    } catch (e: any) {
      toast("Couldn't save: " + (e.message || "error"));
    }
    setBusy(false);
  }

  async function cancelPayment() {
    if (!p) return;
    if (!confirm(`Cancel this ${money(p.amount)} payment from ${who}? The jobs it paid will show as not paid again.`)) return;
    setBusy(true);
    const { error } = await sb().from("payments").delete().eq("id", p.id);
    setBusy(false);
    if (error) { toast("Couldn't cancel: " + error.message); return; }
    toast("Payment cancelled");
    onSaved(); onClose();
  }

  return (
    <Sheet open={!!paymentId} onClose={onClose}>
      {!p ? <p className="muted center">Loading…</p> : (
        <>
          <h3>Payment</h3>
          <div className="muted">
            {p.customer_id ? <Link href={`/customers/${p.customer_id}`} style={{ textDecoration: "underline" }}>{who}</Link> : who} · received {niceDate(p.received_on)}
          </div>
          <label className="f"><span>How much?</span>
            <div className="row"><span className="big-number">$</span>
              <input className="input money" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
            </div>
          </label>
          <label className="f"><span>How did they pay?</span></label>
          <div className="chips">
            {METHODS.map((m) => <button key={m} className={"chip" + (method === m ? " on" : "")} onClick={() => setMethod(m)}>{m}</button>)}
          </div>
          <label className="f"><span>Date received</span>
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="f"><span>Note (optional)</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {(plan.allocations.length > 0 || plan.leftover > 0) && (
            <div className="note info" style={{ marginTop: 12 }}>
              <b>{Number(amount) !== p.amount ? "After the change this pays:" : "This pays:"}</b>
              {plan.allocations.map((a) => (
                <Link key={a.job_id} href={`/job/${a.job_id}`} className="row small" style={{ textDecoration: "underline" }}>
                  <span className="grow">Job from {niceDate(dateOf(a.job_id))}</span><span>{money(a.amount)}</span>
                </Link>
              ))}
              {plan.leftover > 0 && <div className="row small"><span className="grow">Extra kept as credit</span><span>{money(plan.leftover)}</span></div>}
            </div>
          )}
          <button className="btn primary block xl" style={{ marginTop: 16 }} disabled={busy || !changed || !Number(amount) || !date} onClick={save}>{busy ? "Saving…" : "Save changes"}</button>
          <button className="btn danger block" style={{ marginTop: 10 }} disabled={busy} onClick={cancelPayment}>🗑 Cancel this payment</button>
        </>
      )}
    </Sheet>
  );
}
