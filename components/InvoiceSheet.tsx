"use client";
import { useEffect, useMemo, useState } from "react";
import { Sheet, toast } from "./Shell";
import { sb } from "@/lib/supabase-browser";
import { loadJobs } from "@/lib/data";
import { money } from "@/lib/money";
import { addDays, niceDate, todayISO } from "@/lib/dates";
import type { JobFull } from "@/lib/types";

type What = "week" | "dates" | "open";

/** Choose what goes on an invoice (last 7 days, chosen dates, or everything still owed), then email exactly that. */
export default function InvoiceSheet({ open, onClose, onSent, customerId, customerName, email }: {
  open: boolean; onClose: () => void; onSent: () => void; customerId: string | null; customerName: string; email: string | null;
}) {
  const [what, setWhat] = useState<What>("week");
  const [from, setFrom] = useState(addDays(todayISO(), -30));
  const [to, setTo] = useState(todayISO());
  const [jobs, setJobs] = useState<JobFull[] | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (open) { setWhat("week"); setFrom(addDays(todayISO(), -30)); setTo(todayISO()); } }, [open, customerId]);

  useEffect(() => {
    if (!open || !customerId) return;
    let stale = false;
    setJobs(null); setOff(new Set());
    (async () => {
      let q = sb().from("job_money").select("job_id").eq("customer_id", customerId).eq("delivery_status", "delivered");
      if (what === "open") q = q.gt("balance", 0.004);
      else q = q.gte("job_date", what === "week" ? addDays(todayISO(), -7) : from).lte("job_date", what === "week" ? todayISO() : to);
      const { data, error } = await q.order("job_date", { ascending: false }).limit(1000);
      if (error) throw error;
      const ids = (data || []).map((x: any) => x.job_id as string);
      const list: JobFull[] = [];
      for (let i = 0; i < ids.length; i += 100) list.push(...(await loadJobs({ ids: ids.slice(i, i + 100) })));
      if (!stale) setJobs(list.sort((a, b) => b.job_date.localeCompare(a.job_date)));
    })().catch(() => { if (!stale) { setJobs([]); toast("Couldn't load the jobs"); } });
    return () => { stale = true; };
  }, [open, customerId, what, from, to]);

  const picked = useMemo(() => (jobs || []).filter((j) => !off.has(j.id)), [jobs, off]);
  const due = picked.reduce((t, j) => t + (j.money?.balance || 0), 0);
  const toggle = (id: string) => setOff((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function send() {
    setBusy(true);
    try {
      const r = await (await fetch("/api/invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId, jobIds: picked.map((j) => j.id) }) })).json();
      toast(r.message || (r.ok ? "Invoice sent" : "Invoice failed"));
      if (r.ok) { onSent(); onClose(); }
    } catch { toast("No connection. Check Money before sending again."); }
    setBusy(false);
  }

  return (
    <Sheet open={open} onClose={onClose}>
      <h3>Send an invoice</h3>
      <div className="muted">{customerName}{email ? ` · ${email}` : ""}</div>
      <div className="chips" style={{ marginTop: 12 }}>
        <button className={"chip" + (what === "week" ? " on" : "")} onClick={() => setWhat("week")}>Last 7 days</button>
        <button className={"chip" + (what === "open" ? " on" : "")} onClick={() => setWhat("open")}>Open balance only</button>
        <button className={"chip" + (what === "dates" ? " on" : "")} onClick={() => setWhat("dates")}>Choose dates</button>
      </div>
      {what === "dates" && (
        <div className="btn-row" style={{ marginTop: 10 }}>
          <label className="f" style={{ marginTop: 0 }}><span>From</span><input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <label className="f" style={{ marginTop: 0 }}><span>To</span><input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        </div>
      )}
      <div className="muted small" style={{ marginTop: 10 }}>
        {what === "open" ? "Every delivered job that still has money owing, from any date." : "Every delivered job from these days, paid or not."} Untick a job to leave it out.
      </div>
      {!jobs && <p className="muted center">Loading…</p>}
      {jobs?.length === 0 && <div className="card center muted" style={{ marginTop: 10 }}>{what === "open" ? "Nothing is owed 🎉" : "No delivered jobs in these days"}</div>}
      {jobs?.map((j) => (
        <label key={j.id} className="list-item" style={{ marginTop: 6 }}>
          <input type="checkbox" checked={!off.has(j.id)} onChange={() => toggle(j.id)} style={{ width: 24, height: 24, flexShrink: 0 }} />
          <span className="grow">
            <b>{niceDate(j.job_date)}</b>
            <span className="muted small" style={{ display: "block" }}>{j.stops.map((s) => s.address_text?.split(",")[0]).filter(Boolean).join(" → ") || j.description || "Delivery"}</span>
          </span>
          <span className="right"><b>{money(j.money?.total)}</b><span className="muted small" style={{ display: "block" }}>{(j.money?.balance || 0) <= 0.004 ? "paid" : j.money?.paid ? `owes ${money(j.money.balance)}` : "unpaid"}</span></span>
        </label>
      ))}
      <button className="btn primary block xl" style={{ marginTop: 16 }} disabled={busy || !picked.length || !email} onClick={send}>
        {busy ? "Sending…" : `📧 Send ${picked.length} job${picked.length === 1 ? "" : "s"} · ${money(due)} due`}
      </button>
      {!email && <div className="note warn small" style={{ marginTop: 8 }}>Add an email on the customer&apos;s page first.</div>}
    </Sheet>
  );
}
