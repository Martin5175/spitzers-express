"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "./Shell";
import { sourceKind, sourceUrl } from "@/lib/docLines";

type Source = { id: string; doc_id: string; title: string | null; last_checked_at: string | null; last_error: string | null };

function ago(iso: string | null) {
  if (!iso) return "not yet";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** On a customer's page: link the Google Doc where they write their jobs. */
export default function DocLink({ customerId, customerName, onJobs }: { customerId: string; customerName: string; onJobs?: () => void }) {
  const [info, setInfo] = useState<{ robot: string | null; aiReady: boolean; needsUpdate: boolean; sources: Source[] } | null>(null);
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<"new" | "open">("new");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try { setInfo(await (await fetch(`/api/gdoc?customerId=${customerId}`)).json()); } catch {}
  }, [customerId]);
  useEffect(() => { load(); }, [load]);

  async function link() {
    setBusy(true);
    const r = await (await fetch("/api/gdoc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId, url, mode }) })).json();
    toast(r.message);
    setBusy(false);
    if (r.ok) { setUrl(""); setOpen(false); await load(); if (mode === "open") check(); }
  }
  async function check() {
    setBusy(true);
    try {
      const r = await (await fetch("/api/gdoc/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: true, customerId }) })).json();
      const err = r.results?.find((x: any) => x.error)?.error;
      toast(err ? "⚠️ " + err : r.added ? `✓ ${r.added} new job${r.added > 1 ? "s" : ""} added` : "No new jobs in the doc");
      if (r.added) onJobs?.();
    } catch { toast("No connection"); }
    setBusy(false);
    load();
  }
  async function unlink(src: Source) {
    if (!confirm("Stop reading it? Jobs already added stay.")) return;
    await fetch("/api/gdoc", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: src.id }) });
    load();
  }

  if (!info) return null;
  const src = info.sources[0];

  return (
    <>
      <div className="h2">Jobs from a Google Doc or Sheet</div>
      {src ? (
        <div className="card">
          <div className="row">
            <div className="grow"><b>📄 {src.title || sourceKind(src.doc_id)}</b><div className="muted small">Last checked {ago(src.last_checked_at)}</div></div>
            <a className="btn sm" href={sourceUrl(src.doc_id)} target="_blank" rel="noreferrer">Open</a>
          </div>
          {src.last_error && <div className="note bad small" style={{ marginTop: 8 }}>{src.last_error}</div>}
          <p className="muted small" style={{ marginBottom: 0 }}>
            New {src.doc_id.startsWith("sheet:") ? "rows in this sheet" : "lines in this doc"} become jobs for {customerName} by themselves. When a job is delivered, it&apos;s crossed out there so the office knows.
          </p>
          <button className="btn block" style={{ marginTop: 10 }} disabled={busy} onClick={check}>{busy ? "Checking…" : "🔄 Check it now"}</button>
          <button className="link" onClick={() => unlink(src)}>Stop reading it</button>
        </div>
      ) : !open ? (
        <button className="btn ghost block" onClick={() => setOpen(true)}>📄 {customerName} sends jobs in a Google Doc or Sheet…</button>
      ) : (
        <div className="card">
          {info.needsUpdate && <div className="note warn small" style={{ marginBottom: 8 }}>First run supabase/update-3-doc-whatsapp-route.sql in Supabase → SQL Editor.</div>}
          {!info.robot ? (
            <div className="note warn small">Google Doc/Sheet reading isn&apos;t set up yet. See “Google Doc jobs” in SETUP.md (step 9).</div>
          ) : (
            <>
              {!info.aiReady && <div className="note warn small" style={{ marginBottom: 8 }}>Reading jobs needs the OpenAI key (same as voice memos).</div>}
              <div className="small"><b>1.</b> Open the doc or sheet, tap <b>Share</b>, and add this email as an <b>Editor</b>:</div>
              <div className="row" style={{ marginTop: 6 }}>
                <code className="grow small" style={{ wordBreak: "break-all" }}>{info.robot}</code>
                <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(info.robot!); toast("Copied"); }}>Copy</button>
              </div>
              <div className="small" style={{ marginTop: 12 }}><b>2.</b> Paste its link:</div>
              <input className="input" style={{ marginTop: 6 }} placeholder="https://docs.google.com/spreadsheets/d/…  or  /document/d/…" value={url} onChange={(e) => setUrl(e.target.value)} />
              <div className="chips" style={{ marginTop: 10 }}>
                <button className={"chip" + (mode === "new" ? " on" : "")} onClick={() => setMode("new")}>Only new lines/rows from now</button>
                <button className={"chip" + (mode === "open" ? " on" : "")} onClick={() => setMode("open")}>Also ones not crossed out yet</button>
              </div>
              <button className="btn primary block" style={{ marginTop: 10 }} disabled={busy || !url.trim()} onClick={link}>{busy ? "Opening it…" : "Link"}</button>
            </>
          )}
          <button className="link" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      )}
    </>
  );
}
