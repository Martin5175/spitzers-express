"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Shell, { toast } from "@/components/Shell";
import JobForm, { afterSavePreferred } from "@/components/JobForm";
import { useContacts } from "@/lib/useContacts";
import { customerHistory, loadAddresses, saveDraft, type Draft } from "@/lib/data";
import { buildDraft, type Extracted } from "@/lib/draftFromExtract";
import { todayISO } from "@/lib/dates";

export default function Page() {
  return <Suspense><Voice /></Suspense>;
}

function Voice() {
  const router = useRouter();
  const params = useSearchParams();
  const { contacts, setContacts, ranked, loading } = useContacts();
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [transcript, setTranscript] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [idx, setIdx] = useState(0);
  const [saving, setSaving] = useState(false);
  const [typed, setTyped] = useState("");
  const [showType, setShowType] = useState(false);
  const chunks = useRef<Blob[]>([]);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [rec]);
  // Stop automatically at 3 minutes so a forgotten recording doesn't cost money
  useEffect(() => { if (rec && secs >= 180) { rec.stop(); setRec(null); } }, [secs, rec]);

  // A WhatsApp message shared to the app (Android "Share" → Spitzer's, or the iPhone shortcut) is read right away
  const shared = useRef(false);
  useEffect(() => {
    const text = [params.get("title"), params.get("text"), params.get("url")].filter(Boolean).join("\n").trim();
    if (!text || shared.current || loading) return;
    shared.current = true;
    setTyped(text);
    router.replace("/voice");
    send(null, text.slice(0, 4000));
  }, [params, loading]); // eslint-disable-line

  async function paste() {
    setErr("");
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) { setErr("Nothing copied yet. In WhatsApp, press and hold the message → Copy, then tap Paste here."); return; }
      setTyped(text);
      send(null, text.slice(0, 4000));
    } catch {
      setShowType(true);
      setErr("Couldn't read what you copied. Press and hold in the box below → Paste, then tap Read jobs.");
    }
  }

  async function start() {
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => (window as any).MediaRecorder?.isTypeSupported?.(m)) || "";
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        send(new Blob(chunks.current, { type: r.mimeType || "audio/webm" }));
      };
      r.start();
      setSecs(0);
      setRec(r);
    } catch {
      setErr("The microphone is blocked. Allow the microphone for this app in your phone settings, or upload a voice memo instead.");
    }
  }
  function stop() { rec?.stop(); setRec(null); }

  async function send(audio: Blob | null, text = "") {
    setBusy(audio ? "Listening to your memo…" : "Reading the message…");
    setErr("");
    const fd = new FormData();
    if (audio) fd.append("audio", audio);
    if (text) fd.append("text", text);
    try {
      const r = await fetch("/api/voice", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) { setErr(j.error || "Something went wrong."); if (j.transcript) setTranscript(j.transcript); setBusy(null); return; }
      setTranscript(j.transcript);
      setBusy("Filling in the jobs…");
      const addrs = await loadAddresses();
      const ds = await Promise.all((j.jobs as Extracted[]).map((x) => buildDraft(x, contacts, addrs, customerHistory, { source: "voice", today: todayISO() })));
      if (!ds.length) setErr("I couldn't find any deliveries in that memo. Try again and say who, from where, and to where.");
      setDrafts(ds); setIdx(0);
    } catch {
      setErr("No connection. Try again.");
    }
    setBusy(null);
  }

  async function confirm(savePref: boolean) {
    setSaving(true);
    try {
      await saveDraft(drafts[idx]);
      await afterSavePreferred(drafts[idx], savePref);
      toast(`Job ${idx + 1} added ✓`);
      next();
    } catch (e: any) { toast("Couldn't save: " + e.message); }
    setSaving(false);
  }
  function next() {
    if (idx + 1 < drafts.length) { setIdx(idx + 1); window.scrollTo(0, 0); }
    else { setDrafts([]); router.push("/"); }
  }

  if (drafts.length) {
    return (
      <Shell title={`Check job ${idx + 1} of ${drafts.length}`}>
        <details className="card" style={{ marginBottom: 12 }}>
          <summary style={{ fontWeight: 700, cursor: "pointer" }}>What I heard</summary>
          <p style={{ marginBottom: 0 }}>{transcript}</p>
        </details>
        <div className="note info small" style={{ marginBottom: 12 }}>
          <span className="tag sug">Yellow</span> = my guess from past trips, not from the memo. Check before saving.
        </div>
        <JobForm
          key={idx}
          draft={drafts[idx]}
          setDraft={(d) => setDrafts(drafts.map((x, i) => (i === idx ? d : x)))}
          contacts={contacts} setContacts={setContacts} ranked={ranked}
          onSave={confirm} saving={saving} saveLabel="✓ Looks good — add job"
          extraButtons={<button className="btn ghost block" style={{ marginTop: 10 }} onClick={next}>Skip this one</button>}
        />
      </Shell>
    );
  }

  return (
    <Shell title="Voice or message" back>
      <p className="center" style={{ fontSize: 20, margin: "8px 0 0" }}>
        {rec ? "Recording… tap to stop" : busy ? "" : "Tap and say the jobs"}
      </p>
      {!busy && (
        <button className={"mic" + (rec ? " rec" : "")} onClick={rec ? stop : start} aria-label={rec ? "Stop recording" : "Start recording"}>
          {rec ? "■" : "🎤"}
        </button>
      )}
      {rec && <p className="center big-number">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")} <span className="muted small">/ 3:00</span></p>}
      {busy && <div className="card center" style={{ marginTop: 30, padding: 30 }}><div style={{ fontSize: 40 }}>⏳</div><b>{busy}</b></div>}
      {err && <div className="note bad" style={{ marginTop: 12 }}>{err}</div>}
      {transcript && err && <div className="card small" style={{ marginTop: 8 }}>Heard: {transcript}</div>}

      {!rec && !busy && (
        <>
          <div className="note info small" style={{ marginTop: 16 }}>
            Example: “Gemsli, pick up at 333 Route 211, drop off in Monsey, 35 dollars. Then Em Kay from 203 Rutledge to Monroe.”
          </div>
          <input ref={file} type="file" accept="audio/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 10 * 1024 * 1024) { setErr("That memo is too long. Keep memos under about 5 minutes."); return; } send(f); }} />
          <button className="btn primary block" style={{ marginTop: 16 }} onClick={paste}>📋 Paste a WhatsApp message</button>
          <div className="muted small center" style={{ marginTop: 4 }}>In WhatsApp: press and hold the message → Copy (select several to copy them together).</div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => file.current?.click()}>📁 Upload memo</button>
            <button className="btn" onClick={() => setShowType(!showType)}>⌨️ Type it</button>
          </div>
          {showType && (
            <div style={{ marginTop: 12 }}>
              <textarea className="input" rows={4} placeholder="Type the jobs like you'd say them, or paste a message" value={typed} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn primary block" style={{ marginTop: 8 }} disabled={!typed.trim()} onClick={() => send(null, typed)}>Read jobs</button>
            </div>
          )}
        </>
      )}
    </Shell>
  );
}
