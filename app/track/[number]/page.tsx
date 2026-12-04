import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import TrackShell from "../TrackShell";
import { adminClient } from "@/lib/supabase-server";
import { cleanTrackingNumber, trackingSteps, type ShipmentStatus } from "@/lib/shipments-core";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Delivery tracking · Spitzer's Express",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const TZ = "America/New_York";
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ });
const dayTime = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ });
const longDate = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const HEADLINE: Record<ShipmentStatus, string> = {
  scheduled: "Scheduled",
  picked_up: "Picked up · on its way",
  arriving_soon: "Arriving soon",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

/**
 * Public page for one delivery: no sign-in, works on a phone, never expires.
 * Shows status, date, delivery time, door scans and photos. Never the price, phone numbers or other deliveries.
 */
export default async function Track({ params }: { params: Promise<{ number: string }> }) {
  const raw = decodeURIComponent((await params).number);
  const tn = cleanTrackingNumber(raw);
  if (!tn) notFound();
  if (tn !== raw) redirect(`/track/${tn}`);

  const s = adminClient();
  const { data: ship } = await s
    .from("shipments")
    .select("id, customer_id, stop_id, delivery_date, recipient_name, address, box_count, status, created_at, picked_up_at, arriving_soon_at, delivered_at, cancelled_at, tracking_number")
    .eq("tracking_number", tn)
    .maybeSingle();
  if (!ship) {
    return (
      <TrackShell>
        <h1 className="pub-h1">Not found</h1>
        <div className="card">
          <p>We couldn&apos;t find a delivery with tracking number <b className="pub-mono">{tn}</b>.</p>
          <p className="muted small">Check the number, or ask the store you ordered from.</p>
          <a className="btn block" href="/track" style={{ marginTop: 12 }}>Try another number</a>
        </div>
      </TrackShell>
    );
  }

  const [client, boxes, photos] = await Promise.all([
    ship.customer_id
      ? Promise.all([
          s.from("api_clients").select("name").eq("contact_id", ship.customer_id).maybeSingle(),
          s.from("contacts").select("name").eq("id", ship.customer_id).maybeSingle(),
        ]).then(([a, c]) => (a.data?.name || c.data?.name) as string | undefined)
      : undefined,
    s.from("boxes").select("number, box_of, scanned_out_at").eq("shipment_id", ship.id).order("box_of").then((r) => r.data || []),
    ship.status === "delivered" && ship.stop_id
      ? s.from("photos").select("path").eq("stop_id", ship.stop_id).order("created_at").limit(6).then((r) => r.data || [])
      : Promise.resolve([] as { path: string }[]),
  ]);
  const urls = photos.length ? ((await s.storage.from("photos").createSignedUrls(photos.map((p) => p.path), 3600)).data || []).map((d) => d.signedUrl).filter((u): u is string => !!u) : [];

  const status = ship.status as ShipmentStatus;
  const steps = trackingSteps({ ...ship, status });
  const scanned = boxes.filter((b) => b.scanned_out_at);

  return (
    <TrackShell>
      <div className={`card pub-status ${status}`}>
        <div className="muted small">Tracking number</div>
        <div className="pub-mono pub-tn">{ship.tracking_number}</div>
        <div className="pub-headline">{HEADLINE[status]}</div>
        {status === "delivered" && ship.delivered_at && <div className="pub-sub">{dayTime(ship.delivered_at)}</div>}
        {status !== "delivered" && status !== "cancelled" && <div className="pub-sub">Delivery date: {longDate(ship.delivery_date)}</div>}
        {status === "cancelled" && <div className="pub-sub">This delivery was cancelled{client ? ` by ${client}` : ""}.</div>}
      </div>

      {status !== "cancelled" && (
        <div className="card">
          <ol className="pub-steps">
            {steps.map((st) => (
              <li key={st.key} className={st.done ? "done" : ""}>
                <span className="dot" aria-hidden>{st.done ? "✓" : ""}</span>
                <span className="grow">
                  <b>{st.label}</b>
                  {st.done && st.at && <span className="muted small"> · {dayTime(st.at)}</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {status === "delivered" && (scanned.length > 0 || urls.length > 0) && (
        <div className="card">
          <div className="card-title">Proof of delivery</div>
          {scanned.length > 0 && (
            <ul className="pub-list">
              {scanned.map((b) => (
                <li key={b.number}>Box {b.box_of} of {ship.box_count} scanned at the door at {time(b.scanned_out_at!)}</li>
              ))}
            </ul>
          )}
          {urls.length > 0 && <div className="photos">{urls.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="Delivery photo" /></a>)}</div>}
        </div>
      )}

      <div className="card">
        <dl className="pub-dl">
          <dt>Delivering to</dt>
          <dd>{ship.recipient_name}<br />{ship.address}</dd>
          <dt>Delivery date</dt>
          <dd>{longDate(ship.delivery_date)}</dd>
          <dt>Boxes</dt>
          <dd>{ship.box_count}</dd>
          {client && <><dt>From</dt><dd>{client}</dd></>}
        </dl>
      </div>
      <p className="muted small center">Questions about your order? Contact {client || "the store you ordered from"}.</p>
    </TrackShell>
  );
}
