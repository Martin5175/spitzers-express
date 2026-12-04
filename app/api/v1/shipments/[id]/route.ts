import { after, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { appUrl, boxesOf, cancelShipment, clientFromRequest, findShipment, flushEvents, queueEvent, shipmentJson } from "@/lib/shipments";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };
const denied = () => NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
const notFound = () => NextResponse.json({ error: "No delivery with that id, tracking number or reference." }, { status: 404 });

/** One delivery, by our id, its tracking number, or the customer's reference. */
export async function GET(req: Request, { params }: Ctx) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return notFound();
  return NextResponse.json(shipmentJson(ship, await boxesOf(s, ship.id), appUrl(req)));
}

/** Cancels a delivery that hasn't been delivered yet. */
export async function DELETE(req: Request, { params }: Ctx) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return notFound();
  const base = appUrl(req);
  const r = await cancelShipment(s, ship, base);
  if (!r.ok) return NextResponse.json({ error: r.message }, { status: 409 });
  const fresh = (await findShipment(s, client, ship.id))!;
  const boxes = await boxesOf(s, ship.id);
  if (ship.status !== "cancelled") {
    await queueEvent(s, fresh, boxes, base);
    after(() => flushEvents(s).catch(() => {}));
  }
  return NextResponse.json(shipmentJson(fresh, boxes, base));
}
