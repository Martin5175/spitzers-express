import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { appUrl, boxesOf, clientFromRequest, findShipment, labelFor } from "@/lib/shipments";
import { cleanBoxId } from "@/lib/shipments-core";

export const runtime = "nodejs";

/**
 * The labels for one delivery again, as ZPL for the Zebra printer (to reprint).
 * ?box=GE121003 (or ?box=3) gives only that box.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });
  const ship = await findShipment(s, client, decodeURIComponent((await params).id));
  if (!ship) return NextResponse.json({ error: "No delivery with that id, tracking number or reference." }, { status: 404 });
  if (ship.status === "cancelled") return NextResponse.json({ error: "This delivery was cancelled." }, { status: 410 });
  const want = new URL(req.url).searchParams.get("box") || "";
  const id = cleanBoxId(want), only = Number(want);
  const boxes = (await boxesOf(s, ship.id)).filter((b) => !want || (id ? b.label_id === id : b.number === only));
  if (!boxes.length) return NextResponse.json({ error: "No box with that ID on this delivery." }, { status: 404 });
  return new NextResponse(labelFor(ship, boxes, appUrl(req), client), {
    headers: { "content-type": "application/zpl; charset=utf-8", "content-disposition": `inline; filename="spitzers-${ship.reference.replace(/[^\w-]/g, "")}.zpl"` },
  });
}
