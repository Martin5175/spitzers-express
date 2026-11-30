"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Shell, { toast } from "@/components/Shell";
import JobForm, { afterSavePreferred } from "@/components/JobForm";
import { useContacts } from "@/lib/useContacts";
import { customerHistory, loadAddresses, saveDraft, type Draft } from "@/lib/data";
import { buildDraft, type Extracted } from "@/lib/draftFromExtract";
import { todayISO } from "@/lib/dates";
import { clearParts, getParts, getPending, removePart, savePart, setPending, type MemoPart } from "@/lib/memoStore";

export default function Page() {
  return <Suspense><Voice /></Suspense>;
}

const PART_MAX_SECS = 180;      // each part stops by itself at 3 minutes so a forgotten recording doesn't cost money
const MAX_PARTS = 10;
const MAX_UPLOAD = 4.4 * 1024 * 1024; // the server can't take bigger files

function clock(secs: number) {
  return `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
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
  const [parts, setParts] = useState<MemoPart[]>([]);
  const [paused, setPaused] = useState(false); // recording stopped because he left the app
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const leaving = useRef(false);
  const file = useRef<HTMLInputElement>(null);

  // Pick up where he left off: memo parts already recorded, or jobs still waiting to be checked
  useEffect(() => {
    getParts().then(setParts);
    getPending().then((p) => { if (p?.drafts?.length) { setDrafts(p.drafts); setIdx(Math.min(p.idx, p.drafts.length - 1)); setTranscript(p.transcript); } });
  }, []);
  // Keep the jobs being checked safe if he leaves the app in the middle
  useEffect(() => {
    if (drafts.length) setPending({ drafts, idx, transcript });
  }, [drafts, idx, transcript]);

  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setSecs((Date.now() - startedAt.current) / 1000), 500);
    return () => clearInterval(t);
  }, [rec]);
  useEffect(() => { if (rec && secs >= PART_MAX_SECS) stop(); }, [secs, rec]); // eslint-disable-line

  // Phones turn the microphone off when you leave the app: save what was said and pause
  useEffect(() => {
    const away = () => {
      if (document.visibilityState === "hidden" && rec && rec.state !== "inactive") { leaving.current = true; stop(); }
    };
    document.addEventListener("visibilitychange", away);
    window.addEventListener("pagehide", away);
    return () => { document.removeEventListener("visibilitychange", away); window.removeEventListener("pagehide", away); };
  }, [rec]); // eslint-disable-line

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
    setErr(""); setPaused(false);
    if (parts.length >= MAX_PARTS) { setErr(`That's ${MAX_PARTS} parts — tap “Done” to read the jobs first.`); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => (window as any).MediaRecorder?.isTypeSupported?.(m)) || "";
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const took = (Date.now() - startedAt.current) / 1000;
        const blob = new Blob(chunks.current, { type: r.mimeType || "audio/webm" });
        if (leaving.current) { leaving.current = false; setPaused(true); }
        if (blob.size > 0 && took >= 1) addPart(blob, took);
      };
      // a phone call or the system taking the microphone ends the part the same way
      stream.getAudioTracks().forEach((t) => (t.onended = () => r.state !== "inactive" && stop()));
      r.start(1000); // save in 1-second pieces so little is lost if the phone cuts in
      startedAt.current = Date.now();
      setSecs(0);
      setRec(r);
    } catch {
      setErr("The microphone is blocked. Allow the microphone for this app in your phone settings, or upload a voice memo instead.");
    }
  }
  function stop() {
    setRec((r) => { if (r && r.state !== "inactive") r.stop(); return null; });
  }

  /** Saves a recorded part on the phone, then turns it into text in the background. */
  async function addPart(blob: Blob, took: number) {
    const part: MemoPart = { id: crypto.randomUUID(), blob, secs: took, at: Date.now(), text: null };
    await savePart(part);
    setParts(await getParts());
    transcribePart(part);
  }

  async function transcribePart(part: MemoPart): Promise<string | null> {
    const fd = new FormData();
    fd.append("audio", part.blob);
    fd.append("only", "transcribe");
    try {
      const r = await fetch("/api/voice", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      const done = { ...part, text: (j.transcript || "").trim(), failed: false };
      await savePart(done);
      setParts(await getParts());
      return done.text;
    } catch {
      await savePart({ ...part, failed: true });
      setParts(await getParts());
      return null;
    }
  }

  /** All parts → one memo → jobs. */
  async function finish() {
    setErr("");
    setBusy("Listening to your memo…");
    const list = await getParts();
    const texts: string[] = [];
    for (const p of list) {
      const t = p.text ?? (await transcribePart(p));
      if (t == null) { setBusy(null); setErr("No connection — couldn't listen to every part. Your recording is saved; try Done again in a moment."); return; }
      if (t) texts.push(t);
    }
    if (!texts.length) { setBusy(null); setErr("I couldn't hear anything in the recording. Try again."); return; }
    const ok = await send(null, texts.join("\n"));
    if (ok) { await clearParts(); setParts([]); setPaused(false); }
  }

  async function startOver() {
    if (!window.confirm("Delete everything recorded so far?")) return;
    await clearParts(); setParts([]); setPaused(false); setErr("");
  }

  async function send(audio: Blob | null, text = ""): Promise<boolean> {
    setBusy(audio ? "Listening to your memo…" : parts.length ? "Filling in the jobs…" : "Reading the message…");
    setErr("");
    const fd = new FormData();
    if (audio) fd.append("audio", audio);
    if (text) fd.append("text", text);
    try {
      const r = await fetch("/api/voice", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) { setErr(j.error || "Something went wrong."); if (j.transcript) setTranscript(j.transcript); setBusy(null); return false; }
      setTranscript(j.transcript);
      setBusy("Filling in the jobs…");
      const addrs = await loadAddresses();
      const ds = await Promise.all((j.jobs as Extracted[]).map((x) => buildDraft(x, contacts, addrs, customerHistory, { source: "voice", today: todayISO() })));
      if (!ds.length) setErr("I couldn't find any deliveries in that memo. Try again and say who, from where, and to where.");
      setDrafts(ds); setIdx(0);
      setBusy(null);
      return ds.length > 0;
    } catch {
      setErr("No connection. Try again.");
    }
    setBusy(null);
    return false;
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
    else { setDrafts([]); setPending(null); router.push("/"); }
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

  const total = parts.reduce((t, p) => t + p.secs, 0);

  return (
    <Shell title="Voice or message" back>
      <p className="center" style={{ fontSize: 20, margin: "8px 0 0" }}>
        {rec ? "Recording… tap to pause" : busy ? "" : parts.length ? "Tap to keep talking" : "Tap and say the jobs"}
      </p>
      {!busy && (
        <button className={"mic" + (rec ? " rec" : "")} onClick={rec ? stop : start} aria-label={rec ? "Pause recording" : "Start recording"}>
          {rec ? "❚❚" : "🎤"}
        </button>
      )}
      {rec && (
        <>
          <p className="center big-number" style={{ margin: 0 }}>{clock(secs)} <span className="muted small">/ {clock(PART_MAX_SECS)}</span></p>
          <p className="muted small center" style={{ marginTop: 4 }}>You can leave the app to check something — what you said is saved. Come back and tap 🎤 to keep going.</p>
        </>
      )}
      {paused && !rec && !busy && (
        <div className="note warn" style={{ marginTop: 12 }}>⏸ Paused when you left the app — everything you said is saved. Tap 🎤 to keep going, or <b>Done</b> when you&apos;ve said all the jobs.</div>
      )}

      {parts.length > 0 && !busy && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="row"><b className="grow">Your memo so far</b><span className="muted small">{parts.length} part{parts.length > 1 ? "s" : ""} · {clock(total)}</span></div>
          {parts.map((p, i) => (
            <div key={p.id} className="row" style={{ marginTop: 8, alignItems: "flex-start" }}>
              <span className="tag grey">{i + 1}</span>
              <div className="grow small">
                {p.text ? <>“{p.text.length > 140 ? p.text.slice(0, 140) + "…" : p.text}”</>
                  : p.failed ? <span className="muted">Saved ({clock(p.secs)}) — will be heard when you tap Done</span>
                  : <span className="muted">Listening… ({clock(p.secs)})</span>}
              </div>
              {!rec && <button className="btn sm ghost" aria-label={`Delete part ${i + 1}`} onClick={async () => { await removePart(p.id); setParts(await getParts()); }}>✕</button>}
            </div>
          ))}
          {!rec && (
            <>
              <button className="btn green block xl" style={{ marginTop: 14 }} onClick={finish}>✓ Done — read the jobs</button>
              <button className="link" onClick={startOver}>Start over</button>
            </>
          )}
        </div>
      )}

      {busy && <div className="card center" style={{ marginTop: 30, padding: 30 }}><div style={{ fontSize: 40 }}>⏳</div><b>{busy}</b></div>}
      {err && <div className="note bad" style={{ marginTop: 12 }}>{err}</div>}
      {transcript && err && <div className="card small" style={{ marginTop: 8 }}>Heard: {transcript}</div>}

      {!rec && !busy && !parts.length && (
        <>
          <div className="note info small" style={{ marginTop: 16 }}>
            Example: “Gemsli, pick up at 333 Route 211, drop off in Monsey, 35 dollars. Then Em Kay from 203 Rutledge to Monroe.” You can pause, leave the app to look something up, and keep talking — it&apos;s all read together when you tap Done.
          </div>
          <input ref={file} type="file" accept="audio/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > MAX_UPLOAD) { setErr("That memo is too long to upload. Record it in the app instead (it can be in parts)."); return; } addPart(f, 0); }} />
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
