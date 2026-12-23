"use client";
import { useRef, useState } from "react";
import { openPickups, stopAddress, setStopDone, textDelivered, textPhoto, uploadPhoto } from "@/lib/data";
import { Sheet, toast } from "./Shell";

/**
 * "Delivered" button. Tapping it asks how to finish the stop:
 * take a photo (texted with the photo), send the text without a photo, or just mark it delivered.
 */
export default function DeliverButton({ jobId, stopId, onDone, className = "btn green block", label = "✓ Delivered" }: {
  jobId: string; stopId: string; onDone?: () => void; className?: string; label?: string;
}) {
  const cam = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [where, setWhere] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  function say(...parts: (string | null | undefined)[]) {
    toast(parts.filter(Boolean).join(" · "));
  }

  async function withPhotos(files: FileList | null) {
    if (!files || !files.length) return;
    setOpen(false);
    try {
      const ids: string[] = [];
      for (let i = 0; i < files.length; i++) {
        setBusy(`Saving photo${files.length > 1 ? ` ${i + 1}/${files.length}` : ""}…`);
        ids.push(await uploadPhoto(files[i], jobId, stopId));
      }
      const doc = await setStopDone(stopId, jobId, true);
      setBusy("Texting photo…");
      const r = await textPhoto(ids);
      say((r.ok ? "✓ " : "⚠️ ") + r.message, doc);
    } catch (e: any) {
      toast("Photo not saved: " + (e.message || "error") + ". Try again.");
    }
    finish();
  }

  async function textOnly() {
    setOpen(false);
    setBusy("Sending text…");
    try {
      const doc = await setStopDone(stopId, jobId, true);
      const r = await textDelivered(stopId);
      say((r.ok ? "✓ " : "⚠️ ") + r.message, doc);
    } catch (e: any) {
      toast("Not saved: " + (e.message || "error") + ". Try again.");
    }
    finish();
  }

  async function noText() {
    setOpen(false);
    setBusy("Saving…");
    try {
      const doc = await setStopDone(stopId, jobId, true);
      say("✓ Delivered", doc);
    } catch (e: any) {
      toast("Not saved: " + (e.message || "error") + ". Try again.");
    }
    finish();
  }

  /** Delivered before the pickup was marked? Ask, so a wrong tap doesn't text anybody. */
  async function start() {
    const [open, address] = await Promise.all([openPickups(jobId).catch(() => []), stopAddress(stopId).catch(() => null)]);
    setWhere(address);
    if (open.length) {
      const where = open.map((p) => p.address_text || "no address").join(", ");
      if (!confirm(`This job isn't marked picked up yet (${where}).\n\nDid you pick it up? OK marks it picked up and continues.`)) return;
      try { for (const p of open) await setStopDone(p.id, jobId, true); } catch { toast("Not saved. Try again."); return; }
    }
    setOpen(true);
  }

  function finish() {
    setBusy(null);
    if (cam.current) cam.current.value = "";
    if (pick.current) pick.current.value = "";
    onDone?.();
  }

  return (
    <>
      <input ref={cam} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => withPhotos(e.target.files)} />
      <input ref={pick} type="file" accept="image/*" multiple className="hidden" onChange={(e) => withPhotos(e.target.files)} />
      <button type="button" className={className} disabled={!!busy} onClick={start}>{busy || label}</button>
      <Sheet open={open} onClose={() => setOpen(false)}>
        <h3>Delivered</h3>
        {where && <div className="stop-addr">{where}</div>}
        <div className="stack" style={{ marginTop: 12 }}>
          <button className="btn green block xl" onClick={() => cam.current?.click()}>📷 Take photo</button>
          <button className="btn primary block xl" onClick={textOnly}>💬 Send text without photo</button>
          <button className="btn block" onClick={() => pick.current?.click()}>🖼️ Choose a photo already on the phone</button>
          <button className="btn ghost block" onClick={noText}>Delivered, don&apos;t send a text</button>
        </div>
      </Sheet>
    </>
  );
}
