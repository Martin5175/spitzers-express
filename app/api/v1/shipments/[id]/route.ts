import { after, NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { apiKeyOk, appUrl, boxesOf, cancelShipment, findShipment, flushEvents, queueEvent, shipmentJson } from "@/lib/gemsli";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** One delivery, by our id or by Gemsli's reference. */
export async function GET(req: Request, { params }: Ctx) {
  if (!apiKeyOk(req)) return NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
  const s = adminClient();
  const ship = await findShipment(s, decodeURIComponent((await params).id));
  if (!ship) return NextResponse.json({ error: "No delivery with that id or reference." }, { status: 404 });
  return NextResponse.json(shipmentJson(ship, await boxesOf(s, ship.id), appUrl(req)));
}

/** Cancels a delivery that hasn't been delivered yet. */
export async function DELETE(req: Request, { params }: Ctx) {
  if (!apiKeyOk(req)) return NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
  const s = adminClient();
  const ship = await findShipment(s, decodeURIComponent((await params).id));
  if (!ship) return NextResponse.json({ error: "No delivery with that id or reference." }, { status: 404 });
  const base = appUrl(req);
  const r = await cancelShipment(s, ship, base);
  if (!r.ok) return NextResponse.json({ error: r.message }, { status: 409 });
  const fresh = (await findShipment(s, ship.id))!;
  const boxes = await boxesOf(s, ship.id);
  if (ship.status !== "cancelled") {
    await queueEvent(s, fresh, boxes, base);
    after(() => flushEvents(s).catch(() => {}));
  }
  return NextResponse.json(shipmentJson(fresh, boxes, base));
}
