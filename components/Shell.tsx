"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getParts, getPending } from "@/lib/memoStore";
import { sb } from "@/lib/supabase-browser";

type DriverAlert = { id: string; kind: "changed" | "cancelled"; title: string; body: string; job_id: string | null; created_at: string };

/**
 * Pop-up when an API customer (Gemsli) changes or cancels a delivery. Looks every 30 seconds while
 * the app is open. Stays until he taps OK or See job; several in a row show one after the other.
 */
function DriverAlerts() {
  const router = useRouter();
  const [list, setList] = useState<DriverAlert[]>([]);
  useEffect(() => {
    let stop = false;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const { data } = await sb().from("driver_alerts").select("id, kind, title, body, job_id, created_at").is("seen_at", null).order("created_at").limit(20);
      if (!stop && data) setList(data as DriverAlert[]);
    };
    look();
    const t = setInterval(look, 30_000);
    const onShow = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", onShow);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onShow); };
  }, []);
  const a = list[0];
  if (!a) return null;
  const close = async (open: boolean) => {
    setList((l) => l.slice(1));
    await sb().from("driver_alerts").update({ seen_at: new Date().toISOString() }).eq("id", a.id);
    window.dispatchEvent(new Event("jobs-changed"));
    if (open && a.job_id) router.push(`/job/${a.job_id}`);
  };
  return (
    <div className="sheet-bg" style={{ alignItems: "center", zIndex: 60 }}>
      <div className="sheet" style={{ borderRadius: 20, margin: 16 }} role="alertdialog" aria-labelledby="alert-title">
        <h3 id="alert-title" style={{ textTransform: "none" }}>{a.title}</h3>
        <div className="muted small">{new Date(a.created_at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}{list.length > 1 ? ` · ${list.length - 1} more after this` : ""}</div>
        <div style={{ whiteSpace: "pre-line", marginTop: 10, fontSize: 17, lineHeight: 1.4 }}>{a.body}</div>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <button className="btn primary block" onClick={() => close(false)}>OK</button>
          {a.job_id && <button className="btn block" onClick={() => close(true)}>See job</button>}
        </div>
      </div>
    </div>
  );
}

const NAV = [
  { href: "/", label: "Today", ic: "🚚" },
  { href: "/jobs", label: "Jobs", ic: "📋" },
  { href: "/new", label: "New Job", ic: "+", plus: true },
  { href: "/customers", label: "Customers", ic: "👥" },
  { href: "/money", label: "Money", ic: "💵" },
];

export function toast(msg: string) {
  window.dispatchEvent(new CustomEvent("toast", { detail: msg }));
}

export default function Shell({ title, back, children, headerExtra, headerRight }: { title: string; back?: boolean; children: React.ReactNode; headerExtra?: React.ReactNode; headerRight?: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  const [memo, setMemo] = useState({ parts: 0, review: 0 });
  // A voice memo in progress (or jobs from one waiting to be checked): show a way back to it on every screen
  useEffect(() => {
    if (path.startsWith("/voice")) return;
    const look = () => Promise.all([getParts(), getPending()]).then(([p, r]) => setMemo({ parts: p.length, review: r?.drafts?.length ? r.drafts.length - r.idx : 0 })).catch(() => {});
    look();
    window.addEventListener("memo-changed", look);
    return () => window.removeEventListener("memo-changed", look);
  }, [path]);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const h = (e: Event) => { setMsg((e as CustomEvent).detail); clearTimeout(t); t = setTimeout(() => setMsg(null), 3500); };
    window.addEventListener("toast", h);
    return () => window.removeEventListener("toast", h);
  }, []);
  const active = (href: string) => (href === "/" ? path === "/" : href === "/new" ? path.startsWith("/new") || path.startsWith("/voice") : path.startsWith(href));
  return (
    <div className={"app" + (!path.startsWith("/voice") && (memo.review > 0 || memo.parts > 0) ? " has-pill" : "")}>
      <header className="top">
        <div className="top-row">
          {back ? (
            <button className="back" onClick={() => router.back()} aria-label="Back">‹</button>
          ) : (
            <img src="/logo.png" alt="" />
          )}
          <h1>{title}</h1>
          {headerRight}
          {path !== "/settings" && !back && (
            <Link href="/settings" aria-label="Settings" style={{ fontSize: 26 }}>⚙️</Link>
          )}
        </div>
        {headerExtra}
      </header>
      <main className="page">{children}</main>
      <nav className="nav">
        <div className="nav-in">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className={(active(n.href) ? "on " : "") + (n.plus ? "plus" : "")}>
              <span className="ic">{n.ic}</span>
              {n.label}
            </Link>
          ))}
        </div>
      </nav>
      {!path.startsWith("/voice") && (memo.review > 0 || memo.parts > 0) && (
        <Link href="/voice" className="memo-pill">
          {memo.review > 0
            ? <>📝 {memo.review} job{memo.review > 1 ? "s" : ""} from your memo to check <b>Continue ›</b></>
            : <>🎤 Your memo is paused · {memo.parts} part{memo.parts > 1 ? "s" : ""} <b>Continue ›</b></>}
        </Link>
      )}
      {msg && <div className="toast">{msg}</div>}
      <DriverAlerts />
    </div>
  );
}

export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div className="sheet-bg" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>
  );
}
