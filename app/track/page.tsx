import type { Metadata } from "next";
import { redirect } from "next/navigation";
import TrackShell from "./TrackShell";
import { cleanTrackingNumber } from "@/lib/shipments-core";

export const metadata: Metadata = { title: "Track a delivery · Spitzer's Express", robots: { index: false, follow: false } };

/** Type a tracking number to see the delivery. */
export default async function TrackSearch({ searchParams }: { searchParams: Promise<{ n?: string }> }) {
  const typed = (await searchParams).n;
  const tn = cleanTrackingNumber(typed);
  if (tn) redirect(`/track/${tn}`);
  return (
    <TrackShell>
      <h1 className="pub-h1">Track your delivery</h1>
      <form className="card" method="get" action="/track">
        <label className="f">
          <span>Tracking number</span>
          <input className="input pub-mono" name="n" defaultValue={typed || ""} placeholder="SX…" autoCapitalize="characters" autoComplete="off" spellCheck={false} required />
        </label>
        {typed && <div className="note bad" style={{ marginTop: 12 }}>That doesn&apos;t look like a tracking number. It starts with SX and has 14 letters and numbers.</div>}
        <button className="btn primary block" style={{ marginTop: 14 }}>Track</button>
      </form>
    </TrackShell>
  );
}
