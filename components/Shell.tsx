"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getParts, getPending } from "@/lib/memoStore";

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
