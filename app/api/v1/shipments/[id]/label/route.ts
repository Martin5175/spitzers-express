import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { appUrl, boxesOf, clientFromRequest, findShipment, labelFor } from "@/lib/shipments";

export const runtime = "nodejs";

/**
 * The labels for one delivery again, as ZPL for the Zebra printer (to reprint).
 * ?box=3 gives only box number 3.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return NextResponse.json({ error: "No delivery with that id, tracking number or reference." }, { status: 404 });
  if (ship.status === "cancelled") return NextResponse.json({ error: "This delivery was cancelled." }, { status: 410 });
  const only = Number(new URL(req.url).searchParams.get("box"));
  const boxes = (await boxesOf(s, ship.id)).filter((b) => !only || b.number === only);
  if (!boxes.length) return NextResponse.json({ error: "No box with that number on this delivery." }, { status: 404 });
  return new NextResponse(labelFor(ship, boxes, appUrl(req), client.name), {
    headers: { "content-type": "application/zpl; charset=utf-8", "content-disposition": `inline; filename="spitzers-${ship.reference.replace(/[^\w-]/g, "")}.zpl"` },
  });
}
