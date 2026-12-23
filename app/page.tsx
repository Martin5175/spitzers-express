"use client";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import Shell, { toast } from "@/components/Shell";
import DeliverButton from "@/components/DeliverButton";
import SourceTag from "@/components/SourceTag";
import { sb } from "@/lib/supabase-browser";
import { arrivingSoon, confirmSheetMark, loadBoxes, loadContacts, loadJobs, setStopDone, type BoxInfo } from "@/lib/data";
import { missingNumbers, numberRanges } from "@/lib/shipments-core";
import type { Contact, JobFull, Stop } from "@/lib/types";
import { AREAS } from "@/lib/areas";
import { mapsLinks } from "@/lib/maps";
import { addDays, niceDate, todayISO } from "@/lib/dates";
import { money } from "@/lib/money";
import { phoneInNote } from "@/lib/phone";

type Row = Stop & { job: JobFull };


function Today() {
  const params = useSearchParams();
  const router = useRouter();
  const [date, setDate] = useState(params.get("date") || todayISO());
  const [jobs, setJobs] = useState<JobFull[]>([]);
  const [contacts, setContacts] = useState<Record<string, Contact>>({});
  const [loading, setLoading] = useState(true);
  const [leftover, setLeftover] = useState<string[]>([]);
  const [showDone, setShowDone] = useState(false);
  const [boxes, setBoxes] = useState<BoxInfo[]>([]);
  // Jobs picked up on an earlier day whose boxes are delivered today (held)
  const [held, setHeld] = useState<JobFull[]>([]);
  // Areas whose route the driver already started today: area → time
  const [locks, setLocks] = useState<Record<string, string>>({});

  // Rows in a customer's sheet that couldn't become a job, so nothing is missed quietly
  const [sheetIssues, setSheetIssues] = useState<Record<string, { customer: string; list: string[] }>>({});

  const load = useCallback(async () => {
    const [j, c, heldStops, lk] = await Promise.all([
      loadJobs({ date }), loadContacts(),
      sb().from("stops").select("job_id").eq("deliver_on", date).limit(1000),
      sb().from("route_locks").select("area, locked_at").eq("day", date),
    ]);
    const own = j.filter((x) => x.delivery_status !== "cancelled");
    const heldIds = [...new Set((heldStops.data || []).map((x: any) => x.job_id as string))].filter((id) => !own.some((o) => o.id === id));
    const h = heldIds.length ? (await loadJobs({ ids: heldIds })).filter((x) => x.delivery_status !== "cancelled") : [];
    setJobs(own);
    setHeld(h);
    setLocks(Object.fromEntries((lk.data || []).map((x: any) => [x.area, x.locked_at])));
    const api = [...own, ...h].filter((x) => x.source === "api").map((x) => x.id);
    setBoxes(api.length ? await loadBoxes(api) : []);
    setContacts(Object.fromEntries(c.map((x) => [x.id, x])));
    setLoading(false);
    if (date === todayISO()) {
      const { data } = await sb().from("jobs").select("id, stops(status, deliver_on)").lt("job_date", date).in("delivery_status", ["upcoming", "picked_up"]).limit(200);
      // Not left over: everything still open on it is held for today or later
      const open = (data || []).filter((x: any) => !(x.stops || []).filter((st: any) => st.status === "pending").every((st: any) => st.deliver_on && st.deliver_on >= date));
      setLeftover(open.map((x: any) => x.id));
    } else setLeftover([]);
  }, [date]);
  useEffect(() => { setLoading(true); load(); }, [load]);
  // The office changed or cancelled something (pop-up closed): show the new list
  useEffect(() => {
    const h = () => load();
    window.addEventListener("jobs-changed", h);
    return () => window.removeEventListener("jobs-changed", h);
  }, [load]);

  // New jobs from customers' Google Docs: look when the app opens and every 2 minutes while it's open
  useEffect(() => {
    if (date !== todayISO()) return;
    let stop = false;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await (await fetch("/api/gdoc/check", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
        if (!stop && r.added) {
          const who = [...new Set((r.results || []).filter((x: any) => x.added).map((x: any) => x.customer))].join(", ");
          toast(`📄 ${r.added} new job${r.added > 1 ? "s" : ""} from ${who}'s Google Doc/Sheet`);
        }
        if (!stop && r.changed) toast(`📄 ${r.changed} job${r.changed > 1 ? "s were" : " was"} changed or cancelled in a customer's Google Sheet`);
        if (!stop && (r.added || r.changed)) load();
        if (!stop) setSheetIssues((was) => {
          const next = { ...was };
          (r.results || []).forEach((x: any) => { const list = x.error ? [x.error] : x.problems || []; if (list.length) next[x.source_id] = { customer: x.customer, list }; else delete next[x.source_id]; });
          return next;
        });
      } catch {}
    };
    look();
    const t = setInterval(look, 120_000);
    const onShow = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", onShow);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onShow); };
  }, [date, load]);
  useEffect(() => { router.replace(date === todayISO() ? "/" : `/?date=${date}`); }, [date]); // eslint-disable-line

  const rows: Row[] = useMemo(
    () => [...jobs, ...held]
      .flatMap((j) => j.stops.filter((s) => (s.deliver_on || j.job_date) === date).map((s) => ({ ...s, job: j })))
      .sort((a, b) => Number(a.route_order) - Number(b.route_order) || a.seq - b.seq),
    [jobs, held, date]
  );
  const pending = rows.filter((r) => r.status === "pending");
  const done = rows.filter((r) => r.status === "done");
  const groups = AREAS.map((a) => ({ area: a, stops: pending.filter((r) => (r.area || "Other") === a) })).filter((g) => g.stops.length);

  const name = (id: string | null) => (id ? contacts[id]?.name || "" : "");
  const phone = (id: string | null) => (id ? contacts[id]?.phone || "" : "");

  async function move(r: Row, dir: -1 | 1) {
    const list = pending.filter((x) => (x.area || "Other") === (r.area || "Other"));
    const i = list.findIndex((x) => x.id === r.id);
    const other = list[i + dir];
    if (!other) return;
    const a = Number(r.route_order), b = Number(other.route_order);
    const na = a === b ? b + dir * 0.5 : b, nb = a;
    await Promise.all([
      sb().from("stops").update({ route_order: na }).eq("id", r.id),
      sb().from("stops").update({ route_order: nb }).eq("id", other.id),
    ]);
    load();
  }
  const [sorting, setSorting] = useState<string | null>(null);
  const [sortNote, setSortNote] = useState<Record<string, string>>({});

  function here(): Promise<{ lat: number; lng: number } | null> {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition(
        (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => res(null),
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
      );
    });
  }

  /** Puts one area's stops in the quickest order from `start`. Returns the last stop. */
  async function sortArea(area: string, list: Row[], start: { lat: number; lng: number } | { address: string; area: string | null } | null): Promise<Row | null> {
    if (list.length < 2) return list[list.length - 1] || null;
    const ids = new Set(list.map((x) => x.id));
    const stops = list.map((r) => ({
      id: r.id, address: r.address_text || "", area: r.area,
      // a drop-off waits for its own pickup when both are in this area
      after: r.kind === "dropoff" ? r.job.stops.filter((x) => x.kind === "pickup" && x.status === "pending" && ids.has(x.id)).map((x) => x.id) : [],
    }));
    const res = await fetch("/api/route-order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start, stops }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "Couldn't sort");
    const slots = list.map((r) => Number(r.route_order)).sort((a, b) => a - b);
    for (let k = 1; k < slots.length; k++) if (slots[k] <= slots[k - 1]) slots[k] = slots[k - 1] + 0.001; // keep them distinct
    await Promise.all((j.order as string[]).map((id, k) => sb().from("stops").update({ route_order: slots[k] }).eq("id", id)));
    const time = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    setSortNote((n) => ({ ...n, [area]: `Sorted at ${time}${start ? " from where you were" : ""} · closest stop next · about ${j.miles} mi${j.roads ? "" : " (straight line)"}` }));
    const last = j.order[j.order.length - 1];
    return list.find((r) => r.id === last) || null;
  }

  async function sortFromHere(only?: string) {
    setSorting(only || "all");
    try {
      const pos = await here();
      if (!pos) toast("Location is off — sorting without your starting point");
      let start: { lat: number; lng: number } | { address: string; area: string | null } | null = pos;
      for (const g of groups) {
        if (only && g.area !== only) continue;
        const last = await sortArea(g.area, g.stops, start);
        // the next area starts where this one ends
        start = last?.address_text ? { address: last.address_text, area: last.area } : start;
      }
      toast("✓ Stops sorted — quickest first");
    } catch (e: any) {
      toast("⚠️ " + (e.message || "Couldn't sort"));
    }
    setSorting(null);
    load();
  }

  /**
   * "Get route": puts the area's stops in order from where he is (closest next), and from now on
   * Gemsli can't change deliveries in this area today. Then the Google Maps links show.
   */
  async function startRoute(area: string, list: Row[]) {
    setSorting(area);
    try {
      const pos = await here();
      if (!pos) toast("Location is off — sorting without your starting point");
      await sb().from("route_locks").upsert({ day: date, area }, { onConflict: "day,area", ignoreDuplicates: true });
      await sortArea(area, list, pos);
      arrivingSoon(list.filter((r) => r.kind === "dropoff" && r.job.source === "api").map((r) => r.id));
      toast(`✓ ${area} route ready`);
    } catch (e: any) {
      toast("⚠️ " + (e.message || "Couldn't make the route"));
    }
    setSorting(null);
    load();
  }
  async function unlock(area: string) {
    await sb().from("route_locks").delete().eq("day", date).eq("area", area);
    toast(`${area} can be changed again`);
    load();
  }

  async function pickedUp(r: Row) {
    if (!confirmSheetMark(r.job.source, true, [name(r.contact_id), r.address_text].filter(Boolean).join(", ") || "this stop")) return;
    try { await setStopDone(r.id, r.job_id, true); toast("Picked up ✓"); } catch { toast("Not saved. Try again."); }
    load();
  }
  async function undo(r: Row) {
    if (!confirmSheetMark(r.job.source, false, `${r.kind === "pickup" ? "pickup" : "delivery"} at ${r.address_text || "this stop"}`)) return;
    try { const doc = await setStopDone(r.id, r.job_id, false); if (doc) toast(doc); } catch { toast("Not saved. Try again."); }
    load();
  }
  async function moveLeftoverToToday() {
    // Gemsli jobs keep their pickup day; their open stops move to today and Gemsli is told (no charge)
    const r = await fetch("/api/jobs/move-today", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobIds: leftover }) });
    toast(r.ok ? "Moved to today" : "Couldn't move them");
    load();
  }

  const earned = jobs.reduce((s, j) => s + (j.money?.total || 0), 0); // held jobs count on their pickup day
  const picks = pending.filter((r) => r.kind === "pickup").length;
  const drops = pending.filter((r) => r.kind === "dropoff").length;

  return (
    <Shell
      title="My Jobs"
      headerExtra={
        <div className="datebar">
          <button onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">‹</button>
          <div className="d">{niceDate(date)}<input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></div>
          <button onClick={() => setDate(addDays(date, 1))} aria-label="Next day">›</button>
        </div>
      }
    >
      {Object.entries(sheetIssues).map(([id, x]) => (
        <div key={id} className="note warn" style={{ marginBottom: 12 }}>
          <b>📄 {x.customer}&apos;s sheet: not on your route yet</b>
          {x.list.slice(0, 6).map((p) => <div key={p} className="small">{p}</div>)}
          {x.list.length > 6 && <div className="small">and {x.list.length - 6} more</div>}
        </div>
      ))}

      {leftover.length > 0 && (
        <div className="note warn" style={{ marginBottom: 12 }}>
          <b>{leftover.length} unfinished job{leftover.length > 1 ? "s" : ""} from earlier days.</b>
          <button className="btn sm block" style={{ marginTop: 8 }} onClick={moveLeftoverToToday}>Move them to today</button>
        </div>
      )}

      <div className="summary">
        <div><b>{picks}</b><span>to pick up</span></div>
        <div><b>{drops}</b><span>to deliver</span></div>
        <div><b>{done.length}</b><span>done</span></div>
      </div>

      {pending.length > 1 && (
        <button className="btn primary block" style={{ marginTop: 12 }} disabled={!!sorting} onClick={() => sortFromHere()}>
          {sorting === "all" ? "Sorting…" : "📍 Best order from where I am"}
        </button>
      )}

      {loading && <p className="muted center">Loading…</p>}

      {!loading && rows.length === 0 && (
        <div className="card center" style={{ marginTop: 16, padding: 28 }}>
          <div style={{ fontSize: 44 }}>🚚</div>
          <div className="card-title">No jobs {niceDate(date).toLowerCase() === "today" ? "yet today" : "this day"}</div>
          <div className="btn-row" style={{ marginTop: 16 }}>
            <Link href="/new" className="btn primary">+ New job</Link>
            <Link href="/voice" className="btn">🎤 Voice</Link>
          </div>
        </div>
      )}

      {groups.map((g) => {
        const links = mapsLinks(g.stops.map((r) => ({ address: r.address_text || "", area: r.area })));
        const noAddr = g.stops.filter((r) => !r.address_text).length;
        return (
          <section key={g.area}>
            <div className="card area" style={{ marginTop: 18 }}>
              <div className="area-head">
                <div className="area-name">{g.area}</div>
                <span className="tag grey">{g.stops.length} stop{g.stops.length > 1 ? "s" : ""}</span>
              </div>
              {!locks[g.area] ? (
                <>
                  <button className="btn dark block" style={{ marginTop: 10 }} disabled={!!sorting} onClick={() => startRoute(g.area, g.stops)}>
                    {sorting === g.area ? "Getting your route…" : `🗺️ Get ${g.area} route`}
                  </button>
                  <div className="muted small" style={{ marginTop: 6 }}>Puts the stops in order from where you are, closest next. After this, Gemsli can't change {g.area} deliveries for this day.</div>
                </>
              ) : (
                <>
                  <div className="row wrap small" style={{ marginTop: 8, gap: 8 }}>
                    <span className="tag grey">🔒 Route started {new Date(locks[g.area]).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
                    <button className="btn sm ghost" onClick={() => unlock(g.area)}>Unlock</button>
                  </div>
                  {sortNote[g.area] && <div className="muted small" style={{ marginTop: 6 }}>{sortNote[g.area]}</div>}
                  {links.map((l, i) => (
                    <a key={i} href={l} target="_blank" rel="noreferrer" className="btn dark block" style={{ marginTop: 10 }}
                      onClick={() => arrivingSoon(g.stops.filter((r) => r.kind === "dropoff" && r.job.source === "api").map((r) => r.id))}>
                      🗺️ Open {g.area} route{links.length > 1 ? ` (part ${i + 1})` : ""} in Google Maps
                    </a>
                  ))}
                  {g.stops.length > 1 && (
                    <button className="btn sm block" style={{ marginTop: 10 }} disabled={!!sorting} onClick={() => sortFromHere(g.area)}>
                      {sorting === g.area ? "Sorting…" : `📍 Sort ${g.area} again from where I am`}
                    </button>
                  )}
                </>
              )}
              {noAddr > 0 && <div className="muted small" style={{ marginTop: 6 }}>{noAddr} stop{noAddr > 1 ? "s have" : " has"} no address and {noAddr > 1 ? "aren't" : "isn't"} in the map link.</div>}
            </div>
            {g.stops.map((r, i) => {
              const who = name(r.contact_id) || name(r.job.customer_id);
              const tel = phoneInNote(r.instructions) || phone(r.contact_id) || phone(r.job.customer_id);
              const pickupPending = r.kind === "dropoff" && r.job.stops.some((s) => s.kind === "pickup" && s.status === "pending");
              return (
                <div key={r.id} className="card" style={{ marginTop: 8 }}>
                  <div className="stop">
                    <div className="stop-main">
                      <div className="row wrap" style={{ gap: 6 }}>
                        <span className={"tag " + (r.kind === "pickup" ? "pick" : "drop")}>{r.kind === "pickup" ? "Pick up" : "Drop off"}</span>
                        <SourceTag job={r.job} />
                        {pickupPending && <span className="tag grey">not picked up yet</span>}
                        {r.deliver_on && r.job.job_date !== date && <span className="tag grey">from {niceDate(r.job.job_date)}</span>}
                      </div>
                      <Link href={`/job/${r.job_id}`}>
                        <div className="stop-name" style={{ marginTop: 6 }}>{who || "—"}</div>
                        <div className="stop-addr">{r.address_text || <span className="muted">No address</span>}</div>
                        {r.job.customer_id && r.contact_id && r.contact_id !== r.job.customer_id && <div className="muted small">for {name(r.job.customer_id)}</div>}
                        {r.instructions && <div className="small" style={{ marginTop: 4 }}>📌 {r.instructions}</div>}
                        {r.job.description && r.job.source !== "api" && <div className="muted small">📦 {r.job.description}</div>}
                      </Link>
                    </div>
                    <div className="order">
                      <button onClick={() => move(r, -1)} disabled={i === 0} aria-label="Move up">↑</button>
                      <button onClick={() => move(r, 1)} disabled={i === g.stops.length - 1} aria-label="Move down">↓</button>
                    </div>
                  </div>
                  {(() => {
                    if (r.job.source !== "api") return null;
                    const mine = boxes.filter((b) => b.job_id === r.job_id && (r.kind === "pickup" || b.shipments.stop_id === r.id));
                    if (!mine.length) return null;
                    const left = missingNumbers(mine, r.kind === "pickup" ? "in" : "out");
                    return (
                      <Link href={`/scan?job=${r.job_id}&mode=${r.kind === "pickup" ? "in" : "out"}${r.kind === "dropoff" ? `&stop=${r.id}` : ""}`} className="btn primary block" style={{ marginTop: 10 }}>
                        📷 Scan {r.kind === "pickup" ? `${mine.length} boxes in` : `box${mine.length > 1 ? "es" : ""} ${numberRanges(mine.map((b) => b.number))}`}{left.length < mine.length ? ` (${left.length} left)` : ""}
                      </Link>
                    );
                  })()}
                  <div style={{ marginTop: 10 }} className={tel ? "btn-row" : ""}>
                    {r.kind === "pickup" ? (
                      <button className="btn primary block" onClick={() => pickedUp(r)}>✓ Picked up</button>
                    ) : (
                      <DeliverButton jobId={r.job_id} stopId={r.id} onDone={load} className="btn green block" label="✓ Delivered" />
                    )}
                    {tel && <a className="btn block" href={`tel:${tel}`}>📞 Call</a>}
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}

      {done.length > 0 && (
        <>
          <button className="btn ghost block" style={{ marginTop: 20 }} onClick={() => setShowDone(!showDone)}>
            {showDone ? "Hide" : "Show"} finished stops ({done.length})
          </button>
          {showDone && done.map((r) => (
            <div key={r.id} className="card done row" style={{ marginTop: 8 }}>
              <Link href={`/job/${r.job_id}`} className="grow">
                <span className="tag ok">{r.kind === "pickup" ? "Picked up" : "Delivered"}</span> <SourceTag job={r.job} />
                <div style={{ fontWeight: 700, marginTop: 4 }}>{name(r.contact_id) || name(r.job.customer_id)}</div>
                <div className="small">{r.address_text}</div>
              </Link>
              <button className="btn sm ghost" onClick={() => undo(r)}>Undo</button>
            </div>
          ))}
        </>
      )}

      {rows.length > 0 && (
        <div className="muted small center" style={{ marginTop: 20 }}>
          {jobs.length} job{jobs.length > 1 ? "s" : ""} · {money(earned)} in charges
        </div>
      )}
    </Shell>
  );
}

export default function Page() {
  return <Suspense><Today /></Suspense>;
}
