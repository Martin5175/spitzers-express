"use client";
import { useCallback, useEffect, useState } from "react";
import { toast } from "./Shell";
import { copyLink, crossByStopKey, inviteMessage } from "@/lib/sheetInvite";
import { sb } from "@/lib/supabase-browser";
import { sourceKind, sourceUrl } from "@/lib/docLines";

type Source = { id: string; doc_id: string; title: string | null; last_checked_at: string | null; last_error: string | null; jobs_tab?: boolean };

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
  const [template, setTemplate] = useState("");       // saved link of the master template
  const [newTemplate, setNewTemplate] = useState("");
  const [editTemplate, setEditTemplate] = useState(false);
  const [byStop, setByStop] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const load = useCallback(async () => {
    try { setInfo(await (await fetch(`/api/gdoc?customerId=${customerId}`)).json()); } catch {}
  }, [customerId]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (open) sb().from("app_settings").select("value").eq("key", "jobs_template_url").maybeSingle().then(({ data }) => setTemplate(data?.value || ""));
  }, [open]);

  useEffect(() => {
    sb().from("app_settings").select("value").eq("key", crossByStopKey(customerId)).maybeSingle().then(({ data }) => setByStop(data?.value === "on"));
  }, [customerId]);
  async function toggleByStop() {
    const on = !byStop;
    if (!confirm(`${on ? "Cross out pickup and drop-off separately" : "Go back to crossing out the whole row"}?\n\nRows already in the sheet change right away. If ${customerName}'s system sends messages when something is crossed out, it may send them for those rows, and that can't be taken back. Safest is when no job is open.`)) return;
    const { error } = await sb().from("app_settings").upsert({ key: crossByStopKey(customerId), value: on ? "on" : "off", updated_at: new Date().toISOString() });
    if (error) { toast("Couldn't save"); return; }
    setByStop(on);
    check(); // show it in the sheet right away
  }

  async function saveTemplate() {
    const copy = copyLink(newTemplate);
    if (!copy) { toast("That isn't a Google Sheets link"); return; }
    const { error } = await sb().from("app_settings").upsert({ key: "jobs_template_url", value: copy, updated_at: new Date().toISOString() });
    if (error) { toast("Couldn't save"); return; }
    setTemplate(copy); setNewTemplate(""); setEditTemplate(false);
    toast("Template saved ✓");
  }
  async function sendInvite() {
    const text = inviteMessage(template, info!.robot!);
    if (navigator.share) {
      try { await navigator.share({ text }); return; } catch (e: any) { if (e?.name === "AbortError") return; }
    }
    try { await navigator.clipboard.writeText(text); toast("Message copied ✓ Paste it to the customer"); } catch { toast("Couldn't copy the message"); }
  }
  /** A Jobs sheet marks its own rows, so rows the customer already wrote can be read too. */
  function typeUrl(v: string) {
    if (/spreadsheets/.test(v) && !/spreadsheets/.test(url)) setMode("open");
    setUrl(v);
  }

  async function link() {
    if (template && copyLink(url) === template) { toast("That's the template itself. Paste the link of the customer's own copy."); return; }
    setBusy(true);
    const r = await (await fetch("/api/gdoc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId, url, mode }) })).json();
    toast(r.message);
    setBusy(false);
    if (r.ok) { setUrl(""); setOpen(false); await load(); if (mode === "open") check(); }
  }
  async function setup(src: Source) {
    if (!confirm(src.jobs_tab ? "Add the Pickup Phone and Drop-off Phone columns to the Jobs tab, if they aren't there yet? If the customer's own system reads this sheet, ask them first: the other columns move to the right." : "Add a tab called “Jobs” to this sheet? From then on only that tab is read. The other tabs stay as they are. Rows there that aren't on the route yet have to be written in the Jobs tab.")) return;
    setBusy(true);
    try {
      const r = await (await fetch("/api/gdoc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ setup: src.id }) })).json();
      toast(r.message);
    } catch { toast("No connection"); }
    setBusy(false);
    load();
  }
  async function check() {
    setBusy(true);
    try {
      const r = await (await fetch("/api/gdoc/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: true, customerId }) })).json();
      const err = r.results?.find((x: any) => x.error)?.error;
      setProblems((r.results || []).flatMap((x: any) => x.problems || []));
      toast(err ? "⚠️ " + err : r.changed && !r.added ? `✓ ${r.changed} job${r.changed > 1 ? "s" : ""} updated` : r.added ? `✓ ${r.added} new job${r.added > 1 ? "s" : ""} added` : "No new jobs in the doc");
      if (r.added || r.changed) onJobs?.();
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
            {src.jobs_tab
              ? <>Each row in the <b>Jobs</b> tab is one job for {customerName}. The app fills in the Job # and Status there: received, picked up, delivered, or what to fix.</>
              : <>New {src.doc_id.startsWith("sheet:") ? "rows in this sheet" : "lines in this doc"} become jobs for {customerName} by themselves. When a job is delivered, it&apos;s crossed out there so the office knows.</>}
          </p>
          {src.jobs_tab && (
            <label className="row" style={{ cursor: "pointer", marginTop: 10 }}>
              <input type="checkbox" checked={byStop} disabled={busy} onChange={toggleByStop} style={{ width: 26, height: 26, flexShrink: 0 }} />
              <span className="grow">Cross out pickup and drop-off separately<span className="muted small" style={{ display: "block" }}>{byStop ? "Pickup is crossed out when picked up, drop-off when delivered. The app doesn't text for these jobs, because the customer's own system does." : "Now: the whole row is crossed out when delivered, and the app texts as usual."}</span></span>
            </label>
          )}
          {problems.length > 0 && <div className="note warn small" style={{ marginTop: 8 }}><b>Not made into jobs yet:</b>{problems.map((p) => <div key={p}>{p}</div>)}</div>}
          {src.doc_id.startsWith("sheet:") && !src.jobs_tab && (
            <div className="note warn small" style={{ marginTop: 8 }}>
              This sheet has no fixed columns, so the app has to guess which address is which. Add the Jobs tab so nothing gets mixed up.
              <button className="btn primary block" style={{ marginTop: 8 }} disabled={busy} onClick={() => setup(src)}>Set up the Jobs tab</button>
            </div>
          )}
          <button className="btn block" style={{ marginTop: 10 }} disabled={busy} onClick={check}>{busy ? "Checking…" : "🔄 Check it now"}</button>
          {src.jobs_tab && <button className="link" disabled={busy} onClick={() => setup(src)}>Add the phone columns</button>}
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
              <div className="note info small" style={{ marginBottom: 14 }}>
                <b>New customer? Send them the template</b>
                {template && !editTemplate ? (
                  <>
                    <div>They make their own copy, share it, and send you back the link. Then paste it below.</div>
                    <button className="btn primary block" style={{ marginTop: 8 }} onClick={sendInvite}>📤 Send the setup message</button>
                    <button className="link" onClick={() => setEditTemplate(true)}>Change the template</button>
                  </>
                ) : (
                  <>
                    <div>Do this once, on a computer: <a className="link" href="/jobs-template.xlsx" download>download the template</a>, open it in Google Drive, choose <b>File → Save as Google Sheets</b>, then <b>Share → Anyone with the link → Viewer</b>. Paste its link here:</div>
                    <input className="input" style={{ marginTop: 8 }} placeholder="Template link" value={newTemplate} onChange={(e) => setNewTemplate(e.target.value)} />
                    <button className="btn block" style={{ marginTop: 8 }} disabled={!newTemplate.trim()} onClick={saveTemplate}>Save template</button>
                    {editTemplate && <button className="link" onClick={() => setEditTemplate(false)}>Cancel</button>}
                  </>
                )}
              </div>
              <div className="small"><b>1.</b> Open the doc or sheet, tap <b>Share</b>, and add this email as an <b>Editor</b>:</div>
              <div className="row" style={{ marginTop: 6 }}>
                <code className="grow small" style={{ wordBreak: "break-all" }}>{info.robot}</code>
                <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(info.robot!); toast("Copied"); }}>Copy</button>
              </div>
              <div className="small" style={{ marginTop: 12 }}><b>2.</b> Paste its link:</div>
              <input className="input" style={{ marginTop: 6 }} placeholder="https://docs.google.com/spreadsheets/d/…  or  /document/d/…" value={url} onChange={(e) => typeUrl(e.target.value)} />
              <div className="muted small" style={{ marginTop: 6 }}>In a Google Sheet, the app adds a <b>Jobs</b> tab with the right columns for you.</div>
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
