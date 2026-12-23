"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import jsQR from "jsqr";
import Shell, { toast } from "@/components/Shell";
import DeliverButton from "@/components/DeliverButton";
import { loadBoxes, loadJobs, setStopDone, type BoxInfo } from "@/lib/data";
import { cleanBoxId, codeFromQr, missingNumbers, numberRanges, prettyBoxId, weekdayOf } from "@/lib/shipments-core";
import { niceDate } from "@/lib/dates";
import type { JobFull } from "@/lib/types";

type Result = { kind: "ok" | "dup" | "warn" | "error" | "ask"; number?: number; boxId?: string; message: string; ask?: { code?: string; boxId?: string }; answered?: boolean };
type Shot = { id: number; thumb: string; state: "reading" | "done"; results: Result[] };

const PARALLEL = 3; // photos read at the same time

/** Shrinks a frame for reading / sending. */
function scaled(src: HTMLCanvasElement | ImageBitmap, max: number): HTMLCanvasElement {
  const w = src.width, h = src.height, k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext("2d")!.drawImage(src as CanvasImageSource, 0, 0, c.width, c.height);
  return c;
}

/** Looks for our QR codes on the phone itself (fast, free). Returns box codes found. */
async function qrCodes(c: HTMLCanvasElement): Promise<string[]> {
  const BD = (window as any).BarcodeDetector;
  if (BD) {
    try {
      const det = new BD({ formats: ["qr_code"] });
      const found = await det.detect(c);
      const codes = found.map((f: any) => codeFromQr(f.rawValue)).filter(Boolean) as string[];
      if (codes.length) return [...new Set(codes)];
    } catch {}
  }
  for (const size of [1000, 600]) {
    const s = scaled(c, size);
    const img = s.getContext("2d")!.getImageData(0, 0, s.width, s.height);
    const q = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
    const code = codeFromQr(q?.data);
    if (code) return [code];
  }
  return [];
}

function Scan() {
  const params = useSearchParams();
  const router = useRouter();
  const jobId = params.get("job") || "";
  const mode = (params.get("mode") === "out" ? "out" : "in") as "in" | "out";
  const stopId = params.get("stop");

  const [job, setJob] = useState<JobFull | null>(null);
  const [boxes, setBoxes] = useState<BoxInfo[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  const [camOk, setCamOk] = useState<boolean | null>(null);
  const [flash, setFlash] = useState(false);
  const [typed, setTyped] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const queue = useRef<{ id: number; canvas: HTMLCanvasElement }[]>([]);
  const running = useRef(0);
  const nextId = useRef(1);

  const reload = useCallback(async () => {
    const [[j], b] = await Promise.all([loadJobs({ ids: [jobId] }), loadBoxes([jobId])]);
    setJob(j || null);
    setBoxes(b);
  }, [jobId]);
  useEffect(() => { reload(); }, [reload]);

  // Camera stays open; each tap takes a photo
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        if (video.current) { video.current.srcObject = stream; await video.current.play().catch(() => {}); }
        setCamOk(true);
      } catch {
        setCamOk(false);
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  const setShot = (id: number, patch: Partial<Shot>) => setShots((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  async function send(body: any): Promise<{ results: Result[]; pickedUp?: boolean }> {
    try {
      const r = await fetch("/api/boxes/scan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId, mode, stopId, ...body }) });
      const j = await r.json();
      if (!r.ok) return { results: [{ kind: "error", message: j.error || "Couldn't save" }] };
      return j;
    } catch {
      return { results: [{ kind: "error", message: "No connection. Take it again when you have signal." }] };
    }
  }

  function buzz(results: Result[]) {
    if (!navigator.vibrate) return;
    if (results.some((r) => r.kind === "warn" || r.kind === "error")) navigator.vibrate([180, 90, 180]);
    else if (results.some((r) => r.kind === "ok")) navigator.vibrate(60);
  }

  // Reads waiting photos, a few at a time, while the driver keeps taking more
  const pump = useCallback(() => {
    while (running.current < PARALLEL && queue.current.length) {
      const item = queue.current.shift()!;
      running.current++;
      (async () => {
        let results: Result[] = [];
        let pickedUp = false;
        try {
          const codes = await qrCodes(item.canvas);
          if (codes.length) {
            for (const code of codes) {
              const r = await send({ code });
              results.push(...r.results); pickedUp ||= !!r.pickedUp;
            }
          } else {
            const r = await send({ image: scaled(item.canvas, 768).toDataURL("image/jpeg", 0.72) });
            results = r.results; pickedUp = !!r.pickedUp;
          }
        } catch (e: any) {
          results = [{ kind: "error", message: e?.message || "Couldn't read it" }];
        }
        setShot(item.id, { state: "done", results });
        buzz(results);
        if (pickedUp) toast("✓ All boxes scanned — pickup done");
        running.current--;
        reload();
        pump();
      })();
    }
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps

  function add(canvas: HTMLCanvasElement) {
    const id = nextId.current++;
    setShots((list) => [{ id, thumb: scaled(canvas, 160).toDataURL("image/jpeg", 0.6), state: "reading", results: [] }, ...list]);
    queue.current.push({ id, canvas });
    pump();
  }

  function snap() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    setFlash(true); setTimeout(() => setFlash(false), 120);
    add(c);
  }

  /** A box from another day: the driver said yes. Sends it again, accepted. */
  async function answer(shotId: number, i: number, yes: boolean) {
    const shot = shots.find((x) => x.id === shotId);
    const res = shot?.results[i];
    if (!res?.ask) return;
    if (!yes) {
      setShot(shotId, { results: shot!.results.map((x, k) => (k === i ? { ...x, kind: "warn", answered: true, message: `${x.boxId || "Box"}: left it.` } : x)) });
      return;
    }
    const r = await send({ ...res.ask, accept: true });
    setShot(shotId, { results: shot!.results.flatMap((x, k) => (k === i ? r.results : [x])) });
    buzz(r.results);
    if (r.pickedUp) toast("✓ All boxes scanned — pickup done");
    reload();
  }

  async function fromFiles(files: FileList | null) {
    for (const f of Array.from(files || [])) {
      try { add(scaled(await createImageBitmap(f), 2000)); } catch {}
    }
    if (fileIn.current) fileIn.current.value = "";
  }

  /** Typed in: a box ID (GE121001) or, on old labels, the box number. */
  async function byNumber(n: number | string) {
    const id = nextId.current++;
    setShots((list) => [{ id, thumb: "", state: "reading", results: [] }, ...list]);
    const box = typeof n === "string" ? cleanBoxId(n) : null;
    const r = await send(box ? { boxId: box } : { number: Number(n) });
    setShot(id, { state: "done", results: r.results });
    buzz(r.results);
    if (r.pickedUp) toast("✓ All boxes scanned — pickup done");
    reload();
  }

  if (!jobId) return <Shell title="Scan boxes" back><p className="muted">Open a job first.</p></Shell>;

  const mine = mode === "out" && stopId ? boxes.filter((b) => b.shipments.stop_id === stopId) : boxes;
  const isDone = (b: BoxInfo) => (mode === "in" ? !!(b.scanned_in_at || b.scanned_out_at) : !!b.scanned_out_at);
  const missing = missingNumbers(mine, mode);
  const scanned = mine.length - missing.length;
  const stop = job?.stops.find((s) => s.id === stopId);
  const pickup = job?.stops.find((s) => s.kind === "pickup");
  const who = mode === "out" ? mine[0]?.shipments.recipient_name || "this stop" : "";
  const reading = shots.filter((s) => s.state === "reading").length;

  return (
    <Shell title={mode === "in" ? "Scan boxes in" : `Scan out: ${who}`} back>
      <div className="card" style={{ padding: 12 }}>
        <div className="row">
          <div className="grow">
            <div style={{ fontSize: 30, fontWeight: 800, lineHeight: 1 }}>{scanned} <span className="muted" style={{ fontSize: 20 }}>of {mine.length}</span></div>
            <div className="muted small">{mode === "in" ? "boxes picked up" : "boxes delivered here"}{job ? ` · ${niceDate(job.job_date)} (${weekdayOf(job.job_date)})` : ""}</div>
          </div>
          {reading > 0 && <span className="tag warn">Reading {reading}…</span>}
        </div>
        {mine.length > 0 && (missing.length
          ? <div className="small" style={{ marginTop: 6, color: "var(--red)" }}><b>Missing:</b> {numberRanges(missing)}</div>
          : <div className="small" style={{ marginTop: 6, color: "var(--green)" }}><b>✓ All {mine.length} boxes scanned</b></div>)}
        {mode === "out" && stop && <div className="muted small" style={{ marginTop: 4 }}>{stop.address_text}</div>}
      </div>

      <div className="scan-cam" style={{ marginTop: 10 }}>
        {camOk !== false && <video ref={video} playsInline muted autoPlay />}
        {flash && <div className="scan-flash" />}
        {camOk === false && (
          <div className="center" style={{ padding: 24, color: "#fff" }}>
            Camera is blocked. Allow the camera for this app in the phone&apos;s settings, or use the button below.
          </div>
        )}
        {camOk && <button className="scan-shutter" onClick={snap} aria-label="Take photo" />}
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button className="btn sm" onClick={() => fileIn.current?.click()}>🖼️ Photos already taken</button>
        <form className="row" style={{ gap: 6 }} onSubmit={(e) => {
          e.preventDefault();
          if (cleanBoxId(typed)) byNumber(typed); else if (Number(typed) > 0) byNumber(Number(typed)); else return toast("Type the box ID, e.g. GE-121001");
          setTyped("");
        }}>
          <input className="input" style={{ width: 130, padding: "8px 10px" }} autoCapitalize="characters" placeholder="Box ID" value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))} />
          <button className="btn sm" disabled={!typed}>Add</button>
        </form>
      </div>
      <input ref={fileIn} type="file" accept="image/*" multiple className="hidden" onChange={(e) => fromFiles(e.target.files)} />

      {mode === "in" && pickup && pickup.status === "pending" && mine.length > 0 && missing.length > 0 && scanned > 0 && (
        <button className="btn block" style={{ marginTop: 10 }} onClick={async () => {
          if (!confirm(`Mark picked up with ${missing.length} box${missing.length > 1 ? "es" : ""} missing (${numberRanges(missing)})? The customer will see which are missing.`)) return;
          try { await setStopDone(pickup.id, jobId, true); toast("Picked up ✓"); } catch { toast("Not saved. Try again."); } reload();
        }}>Mark picked up anyway ({missing.length} missing)</button>
      )}
      {mode === "out" && stop && stop.status === "pending" && (
        <div style={{ marginTop: 10 }}>
          <DeliverButton jobId={jobId} stopId={stop.id} onDone={() => router.back()} className={"btn block " + (missing.length ? "" : "green xl")}
            label={missing.length ? `✓ Delivered (${missing.length} not scanned)` : "✓ Delivered"} />
        </div>
      )}
      {mode === "out" && stop?.status === "done" && <div className="note" style={{ marginTop: 10 }}>✓ This stop is marked delivered.</div>}

      {shots.length > 0 && <div className="h2">Photos</div>}
      {shots.map((s) => (
        <div key={s.id} className="card row" style={{ marginTop: 6, padding: 8, alignItems: "flex-start" }}>
          {s.thumb ? <img src={s.thumb} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 8 }} /> : <div style={{ width: 56, height: 56, display: "grid", placeItems: "center", fontSize: 26 }}>⌨️</div>}
          <div className="grow">
            {s.state === "reading" && <div className="muted">Reading…</div>}
            {s.results.map((r, i) => r.kind === "ask" ? (
              <div key={i} className="note warn" style={{ marginTop: 4 }}>
                <div style={{ fontWeight: 600 }}>📅 {r.message}</div>
                <div className="btn-row" style={{ marginTop: 8 }}>
                  <button className="btn sm primary" onClick={() => answer(s.id, i, true)}>{mode === "in" ? "Yes, pick it up" : "Yes, deliver it"}</button>
                  <button className="btn sm" onClick={() => answer(s.id, i, false)}>Leave it</button>
                </div>
              </div>
            ) : (
              <div key={i} style={{ fontWeight: r.kind === "ok" ? 700 : 500, color: r.kind === "ok" ? "var(--green)" : r.kind === "dup" ? "var(--muted)" : r.kind === "warn" ? "var(--amber)" : "var(--red)" }}>
                {r.kind === "ok" ? "✓ " : r.kind === "dup" ? "· " : "⚠️ "}{r.message}
              </div>
            ))}
          </div>
        </div>
      ))}

      {mine.length > 0 && (
        <>
          <div className="h2">{mode === "in" ? "All boxes" : "Boxes for this stop"} <span className="muted small">(tap a box if the photo won&apos;t read)</span></div>
          <div className="box-grid">
            {mine.map((b) => (
              <button key={b.id} className={"box-chip" + (isDone(b) ? " on" : "")} disabled={isDone(b)}
                title={`${b.shipments.recipient_name} · ${b.box_of} of ${b.shipments.box_count}`}
                onClick={() => confirm(`Mark ${b.label_id ? prettyBoxId(b.label_id) : `box ${b.number}`} (${b.shipments.recipient_name}) as scanned?`) && byNumber(b.label_id || b.number)}>
                {b.label_id ? prettyBoxId(b.label_id) : b.number}
              </button>
            ))}
          </div>
        </>
      )}
      {job && !boxes.length && <p className="muted" style={{ marginTop: 16 }}>This job has no API boxes.</p>}
    </Shell>
  );
}

export default function Page() {
  return <Suspense><Scan /></Suspense>;
}
