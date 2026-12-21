"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Shell, { Sheet, toast } from "@/components/Shell";
import PaymentSheet from "@/components/PaymentSheet";
import EditPaymentSheet from "@/components/EditPaymentSheet";
import ContactPicker from "@/components/ContactPicker";
import { sb } from "@/lib/supabase-browser";
import { useContacts } from "@/lib/useContacts";
import { money } from "@/lib/money";
import { niceDate, todayISO } from "@/lib/dates";
import { findMatches, norm } from "@/lib/match";

type Owing = { customer_id: string; balance: number; oldest: string | null };
type InvoiceDue = { customer_id: string; count: number; total: number; weekly: boolean; owed: number };
type View = "today" | "owe" | "invoices" | "payments";

export default function Money() {
  const { contacts, setContacts, ranked } = useContacts();
  const names = Object.fromEntries(contacts.map((c) => [c.id, c]));
  const [owing, setOwing] = useState<Owing[]>([]);
  const [day, setDay] = useState({ jobs: 0, delivered: 0, stops: 0, charges: 0, received: 0, byMethod: {} as Record<string, number> });
  const [due, setDue] = useState<InvoiceDue[]>([]);
  const [recent, setRecent] = useState<any[]>([]);
  const [pickOpen, setPickOpen] = useState(false);
  const [payFor, setPayFor] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [view, setView] = useState<View | null>(null); // nothing picked = welcome screen
  const [editPay, setEditPay] = useState<string | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<any[] | null>(null);

  // Search: customers by name or nickname (typos OK), payments also by note or amount
  const query = q.trim();
  const matchIds = useMemo(() => {
    if (!query) return null;
    const n = norm(query);
    const ids = new Set(contacts.filter((c) => n && [c.name, ...(c.aliases || [])].some((x) => norm(x).includes(n))).map((c) => c.id));
    findMatches(query, contacts, 0.75).forEach((m) => ids.add(m.item.id));
    return ids;
  }, [query, contacts]);
  const amount = /^\$?\d+(\.\d{1,2})?$/.test(query) ? Number(query.replace("$", "")) : null;

  useEffect(() => {
    if (!query) { setFound(null); return; }
    const t = setTimeout(async () => {
      const safe = query.replace(/[,()*%\\]/g, " ").trim();
      const ors = [...(matchIds || [])].slice(0, 100).length ? [`customer_id.in.(${[...matchIds!].slice(0, 100).join(",")})`] : [];
      if (safe) ors.push(`note.ilike.*${safe}*`, `method.ilike.*${safe}*`);
      if (amount != null) ors.push(`amount.eq.${amount}`);
      if (!ors.length) { setFound([]); return; }
      const { data } = await sb().from("payments").select("id, customer_id, amount, method, received_on, note").or(ors.join(",")).order("received_on", { ascending: false }).limit(50);
      setFound(data || []);
    }, 300);
    return () => clearTimeout(t);
  }, [query, matchIds, amount]);

  const hit = (cid: string, total?: number) => !matchIds || matchIds.has(cid) || (amount != null && total != null && Math.abs(total - amount) < 0.005);

  const load = useCallback(async () => {
    const t = todayISO();
    const s = sb();
    const [open, todayJobs, todayStops, todayPays, inv, rec] = await Promise.all([
      s.from("job_money").select("customer_id, balance, job_date").gt("balance", 0.004).limit(5000),
      s.from("job_money").select("job_id, total, delivery_status").eq("job_date", t),
      s.from("stops").select("id, jobs!inner(job_date)").eq("jobs.job_date", t).eq("status", "done"),
      s.from("payments").select("amount, method").eq("received_on", t),
      s.from("job_money").select("customer_id, total").eq("invoice_requested", true).is("invoice_id", null).eq("delivery_status", "delivered").limit(2000),
      s.from("payments").select("id, customer_id, amount, method, received_on, note").order("received_on", { ascending: false }).order("created_at", { ascending: false }).limit(50),
    ]);
    const by = new Map<string, Owing>();
    (open.data || []).forEach((r: any) => {
      if (!r.customer_id) return;
      const o = by.get(r.customer_id) || { customer_id: r.customer_id, balance: 0, oldest: null };
      o.balance += Number(r.balance);
      if (!o.oldest || r.job_date < o.oldest) o.oldest = r.job_date;
      by.set(r.customer_id, o);
    });
    setOwing([...by.values()].sort((a, b) => b.balance - a.balance));
    const bm: Record<string, number> = {};
    (todayPays.data || []).forEach((p: any) => (bm[p.method || "Other"] = (bm[p.method || "Other"] || 0) + Number(p.amount)));
    setDay({
      jobs: (todayJobs.data || []).length,
      delivered: (todayJobs.data || []).filter((j: any) => j.delivery_status === "delivered").length,
      stops: (todayStops.data || []).length,
      charges: (todayJobs.data || []).reduce((x: number, j: any) => x + Number(j.total), 0),
      received: (todayPays.data || []).reduce((x: number, p: any) => x + Number(p.amount), 0),
      byMethod: bm,
    });
    const d = new Map<string, InvoiceDue>();
    (inv.data || []).forEach((r: any) => {
      if (!r.customer_id) return;
      const o = d.get(r.customer_id) || { customer_id: r.customer_id, count: 0, total: 0, weekly: false, owed: 0 };
      o.count++; o.total += Number(r.total); d.set(r.customer_id, o);
    });
    // Friday (weekly) customers are always listed, so an invoice can be sent early
    contacts.filter((c) => c.wants_invoices).forEach((c) => { if (!d.has(c.id)) d.set(c.id, { customer_id: c.id, count: 0, total: 0, weekly: true, owed: 0 }); });
    d.forEach((o) => { o.weekly = !!contacts.find((c) => c.id === o.customer_id)?.wants_invoices; o.owed = by.get(o.customer_id)?.balance || 0; });
    setDue([...d.values()].sort((a, b) => b.owed - a.owed));
    setRecent(rec.data || []);
  }, [contacts]);
  useEffect(() => { load(); }, [load]);

  async function sendInvoice(cid: string, owed: number) {
    const c = names[cid];
    if (!confirm(`Email ${c?.name || "this customer"} an invoice for ${money(owed)} now?`)) return;
    setSending(cid);
    const r = await fetch("/api/invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId: cid, now: true }) });
    const j = await r.json();
    toast(j.message || (j.ok ? "Invoice sent" : "Invoice failed"));
    setSending(null);
    load();
  }

  const shownOwing = owing.filter((o) => hit(o.customer_id, o.balance));
  const shownDue = due.filter((d) => hit(d.customer_id, d.total));
  const payments = found ?? recent;
  const totalOwed = shownOwing.reduce((s, o) => s + o.balance, 0);

  const show = (v: View) => !!query || view === v;
  const pick = (v: View) => { setQ(""); setView(view === v ? null : v); window.scrollTo(0, 0); };
  const ready = due.filter((d) => d.owed > 0.004);
  const invoiceTotal = ready.reduce((t, d) => t + d.owed, 0);

  const payRow = (p: any) => (
    <button key={p.id} className="list-item" style={{ marginTop: 6 }} onClick={() => setEditPay(p.id)}>
      <div className="grow">
        <b>{names[p.customer_id]?.name || "—"}</b>
        <div className="muted small">{niceDate(p.received_on)}{p.method ? ` · ${p.method}` : ""}{p.note ? ` · ${p.note}` : ""}</div>
      </div>
      <b>{money(p.amount)}</b>
      <span className="muted" aria-hidden>›</span>
    </button>
  );

  return (
    <Shell title="Money">
      <button className="btn primary block xl" onClick={() => setPickOpen(true)}>💵 Record a payment</button>

      <div className="row" style={{ marginTop: 12 }}>
        <input ref={searchBox} className="input grow" type="search" placeholder="🔍 Search customer, amount or note…" value={q} onChange={(e) => setQ(e.target.value)} />
        {q && <button className="btn sm ghost" onClick={() => setQ("")} aria-label="Clear search">✕</button>}
      </div>

      <div className="chips scroll" style={{ marginTop: 12 }}>
        <button className={"chip" + (view === "today" && !query ? " on" : "")} onClick={() => pick("today")}>📅 Today</button>
        <button className={"chip" + (view === "owe" && !query ? " on" : "")} onClick={() => pick("owe")}>👥 Who owes{owing.length ? ` · ${owing.length}` : ""}</button>
        <button className={"chip" + (view === "invoices" && !query ? " on" : "")} onClick={() => pick("invoices")}>📧 Invoices{ready.length ? ` · ${ready.length}` : ""}</button>
        <button className={"chip" + (view === "payments" && !query ? " on" : "")} onClick={() => pick("payments")}>🧾 Payments</button>
      </div>

      {!query && !view && (
        <>
          <div className="hero">
            <h2>Hi! 👋</h2>
            <p>Here&apos;s your money at a glance. Pick what you want to see.</p>
            <div className="hero-stats">
              <div><b>{money(totalOwed)}</b><span>owed to you</span></div>
              <div><b>{money(day.received)}</b><span>received today</span></div>
              <div><b>{ready.length}</b><span>invoice{ready.length === 1 ? "" : "s"} to send</span></div>
            </div>
          </div>

          <div className="h2">What you can do</div>
          <div className="tiles">
            <button className="tile" onClick={() => setPickOpen(true)}>
              <span className="ic">💵</span><b>Record a payment</b><span>Money in — split across their jobs by itself</span>
            </button>
            <button className="tile" onClick={() => pick("owe")}>
              {owing.length > 0 && <span className="badge">{owing.length}</span>}
              <span className="ic">👥</span><b>Who owes money</b><span>{owing.length ? `${owing.length} customer${owing.length > 1 ? "s" : ""} · ${money(totalOwed)}` : "Nobody owes anything 🎉"}</span>
            </button>
            <button className="tile" onClick={() => pick("invoices")}>
              {due.length > 0 && <span className="badge">{due.length}</span>}
              <span className="ic">📧</span><b>Send invoices</b><span>{ready.length ? `${ready.length} ready · ${money(invoiceTotal)}` : "None waiting right now"}</span>
            </button>
            <button className="tile" onClick={() => pick("payments")}>
              <span className="ic">🧾</span><b>Payments</b><span>See, fix or cancel a payment</span>
            </button>
            <button className="tile" onClick={() => pick("today")}>
              <span className="ic">📅</span><b>Today</b><span>{money(day.charges)} charged · {money(day.received)} in</span>
            </button>
            <button className="tile" onClick={() => { searchBox.current?.focus(); searchBox.current?.scrollIntoView({ block: "center" }); }}>
              <span className="ic">🔍</span><b>Search</b><span>Find a customer, amount or note</span>
            </button>
          </div>
        </>
      )}

      {query && !shownOwing.length && !shownDue.length && found?.length === 0 && (
        <div className="card center muted" style={{ marginTop: 12 }}>Nothing found for “{query}”</div>
      )}

      {!query && view === "today" && (
        <>
          <div className="h2">Today</div>
          <div className="card">
            <div className="summary">
              <div><b>{day.delivered}/{day.jobs}</b><span>jobs delivered</span></div>
              <div><b>{money(day.charges)}</b><span>charged</span></div>
              <div><b>{money(day.received)}</b><span>received</span></div>
            </div>
            {Object.keys(day.byMethod).length > 0 && (
              <div className="muted small center" style={{ marginTop: 8 }}>
                {Object.entries(day.byMethod).map(([m, v]) => `${m} ${money(v)}`).join(" · ")}
              </div>
            )}
            <div className="muted small center" style={{ marginTop: 4 }}>{day.stops} stops finished today</div>
          </div>
          {recent.filter((p) => p.received_on === todayISO()).length > 0 && (
            <>
              <div className="h2">Paid today</div>
              {recent.filter((p) => p.received_on === todayISO()).map(payRow)}
            </>
          )}
        </>
      )}

      {show("invoices") && (shownDue.length > 0 || !query) && (
        <>
          <div className="h2">Invoices</div>
          {!query && <div className="muted small" style={{ marginTop: -4, marginBottom: 6 }}>Weekly invoices go out by themselves every Friday morning. Tap “Send invoice now” to email one right away with what they owe today.</div>}
          {!query && due.length === 0 && <div className="card center muted">No invoices waiting 👍</div>}
          {shownDue.map((d) => {
            const c = names[d.customer_id];
            const email = c?.invoice_email || c?.email;
            return (
              <div key={d.customer_id} className="card" style={{ marginTop: 8 }}>
                <div className="row">
                  <Link href={`/customers/${d.customer_id}`} className="grow">
                    <b>{c?.name || "?"}</b>
                    <div className="muted small">{d.weekly ? "Every Friday" : `Asked for an invoice (${d.count} job${d.count > 1 ? "s" : ""})`}{email ? ` · ${email}` : ""}</div>
                  </Link>
                  <b style={{ color: d.owed > 0.004 ? "var(--red)" : undefined, fontSize: 18 }}>{d.owed > 0.004 ? `Owes ${money(d.owed)}` : "Paid up"}</b>
                </div>
                {d.owed > 0.004 && (email
                  ? <button className="btn block" style={{ marginTop: 8 }} disabled={sending === d.customer_id} onClick={() => sendInvoice(d.customer_id, d.owed)}>{sending === d.customer_id ? "Sending…" : `📧 Send invoice now · ${money(d.owed)}`}</button>
                  : <Link href={`/customers/${d.customer_id}`} className="btn block ghost" style={{ marginTop: 8 }}>Add an email to send invoices</Link>)}
              </div>
            );
          })}
        </>
      )}

      {show("owe") && (shownOwing.length > 0 || !query) && (
        <>
          <div className="h2">Who owes money · {money(totalOwed)}</div>
          {!query && owing.length === 0 && <div className="card center">Nobody owes anything 🎉</div>}
          {shownOwing.map((o) => (
            <div key={o.customer_id} className="list-item">
              <Link href={`/customers/${o.customer_id}`} className="grow">
                <div style={{ fontWeight: 800 }}>{names[o.customer_id]?.name || "?"}</div>
                {o.oldest && <div className="muted small">since {niceDate(o.oldest)}</div>}
              </Link>
              <b style={{ color: "var(--red)", fontSize: 20 }}>{money(o.balance)}</b>
              <button className="btn sm" onClick={() => setPayFor(o.customer_id)}>Paid</button>
            </div>
          ))}
        </>
      )}

      {show("payments") && (payments.length > 0 || !query) && (
        <>
          <div className="h2">{query ? `Payments · ${money(payments.reduce((t: number, p: any) => t + Number(p.amount), 0))}` : "Payments"}</div>
          {!query && <div className="muted small" style={{ marginTop: -4, marginBottom: 6 }}>Tap a payment to change or cancel it. Search to find older ones.</div>}
          {!query && recent.length === 0 && <div className="card center muted">No payments yet</div>}
          {payments.map(payRow)}
        </>
      )}

      <Sheet open={pickOpen} onClose={() => setPickOpen(false)}>
        <h3>Who paid?</h3>
        <ContactPicker contacts={contacts} ranked={[...new Set(owing.map((o) => o.customer_id).concat(ranked))]} value={null}
          onChange={(id) => { if (id) { setPickOpen(false); setPayFor(id); } }}
          onCreated={(c) => setContacts((cs) => [...cs, c])} placeholder="Search customer…" />
      </Sheet>
      <PaymentSheet open={!!payFor} onClose={() => setPayFor(null)} onSaved={load} customerId={payFor} customerName={payFor ? names[payFor]?.name || "" : ""} />
      <EditPaymentSheet paymentId={editPay} onClose={() => setEditPay(null)} onSaved={load} />
    </Shell>
  );
}
