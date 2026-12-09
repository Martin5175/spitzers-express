import { after, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import {
  appUrl, boxesOf, cancelAlert, cancelShipment, changeShipment, clientFromRequest, driverAlert, findShipment, flushEvents,
  labelFor, queueEvent, shipmentJson,
} from "@/lib/shipments";
import { pickupOpen, planChange } from "@/lib/shipments-core";
import { todayNY } from "@/lib/extract";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };
const denied = () => NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
const notFound = () => NextResponse.json({ error: "No delivery with that id, tracking number or reference." }, { status: 404 });
const phone = () => process.env.BUSINESS_PHONE || "845-781-6392";

/** One delivery, by our id, its tracking number, or the customer's reference. */
export async function GET(req: Request, { params }: Ctx) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return notFound();
  return NextResponse.json(shipmentJson(ship, await boxesOf(s, ship.id), appUrl(req)));
}

/**
 * Changes a delivery: dates, recipient, address, instructions, boxes, price, notes. Only the fields sent change.
 * Refused once the driver started that area's route for the day. The driver gets a pop-up.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return notFound();
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Send JSON." }, { status: 400 }); }
  const checked = planChange({ ...ship, pickup_date: ship.pickup_date || ship.delivery_date, price: Number(ship.price) }, body, todayNY());
  if (!checked.ok) return NextResponse.json({ error: checked.errors.join(" "), errors: checked.errors }, { status: checked.status });
  try {
    const base = appUrl(req);
    const r = await changeShipment(s, client, ship, checked.plan, base);
    if (!r.ok) return NextResponse.json({ error: r.error, errors: [r.error] }, { status: r.status });
    after(() => flushEvents(s).catch(() => {}));
    return NextResponse.json({
      ...shipmentJson(r.shipment, r.boxes, base),
      changed: checked.plan.lines,
      labels_changed: r.labelsChanged,
      label: { format: "zpl", size: "4x6", dpi: 203, zpl: labelFor(r.shipment, r.boxes, base, client.name) },
    });
  } catch (e: any) {
    console.error("api change", e);
    return NextResponse.json({ error: "Couldn't change it: " + (e?.message || "error") }, { status: 500 });
  }
}

/** Cancels a delivery. Allowed until midnight going into its pickup day (New York time). */
export async function DELETE(req: Request, { params }: Ctx) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return notFound();
  const base = appUrl(req);
  if (ship.status === "cancelled") return NextResponse.json(shipmentJson(ship, await boxesOf(s, ship.id), base));
  if (ship.status === "delivered") return NextResponse.json({ error: "Already delivered, can't cancel." }, { status: 409 });
  if (!pickupOpen(ship.pickup_date || ship.delivery_date, todayNY()))
    return NextResponse.json({ error: `Cancelling closes at midnight before the pickup day (${ship.pickup_date || ship.delivery_date}). Call ${phone()}.` }, { status: 409 });
  const r = await cancelShipment(s, ship, base);
  if (!r.ok) return NextResponse.json({ error: r.message }, { status: 409 });
  const fresh = (await findShipment(s, client, ship.id))!;
  const boxes = await boxesOf(s, ship.id);
  await queueEvent(s, fresh, boxes, base);
  await driverAlert(s, cancelAlert(client.name, ship, boxes));
  after(() => flushEvents(s).catch(() => {}));
  return NextResponse.json(shipmentJson(fresh, boxes, base));
}
