import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { appUrl, clientFromRequest, createShipment, labelFor, shipmentJson, type BoxRow, type ShipmentRow } from "@/lib/shipments";
import { checkShipmentInput } from "@/lib/shipments-core";
import { todayNY } from "@/lib/extract";

export const runtime = "nodejs";

const denied = () => NextResponse.json({ error: "Wrong or missing API key." }, { status: 401 });

/** A customer books a delivery. Answers with the tracking number, the box numbers and the ZPL labels to print. */
export async function POST(req: Request) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Send JSON." }, { status: 400 }); }
  const checked = checkShipmentInput(body, todayNY());
  if (!checked.ok) return NextResponse.json({ error: "Please fix: " + checked.errors.join(" "), errors: checked.errors }, { status: 422 });
  try {
    const base = appUrl(req);
    const { shipment, boxes, existed } = await createShipment(s, client, checked.value);
    return NextResponse.json(
      { ...shipmentJson(shipment, boxes, base), already_booked: existed, label: { format: "zpl", size: "4x6", dpi: 203, zpl: labelFor(shipment, boxes, base, client.name) } },
      { status: existed ? 200 : 201 }
    );
  } catch (e: any) {
    console.error("api create", e);
    return NextResponse.json({ error: "Couldn't book it: " + (e?.message || "error") }, { status: 500 });
  }
}

/** Lists the customer's deliveries for one day: GET /api/v1/shipments?date=2026-12-08 */
export async function GET(req: Request) {
  const s = adminClient();
  const client = await clientFromRequest(s, req);
  if (!client) return denied();
  const date = new URL(req.url).searchParams.get("date") || todayNY();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date must look like 2026-12-08." }, { status: 422 });
  const { data: ships } = await s.from("shipments").select("*").eq("customer_id", client.contact_id).eq("delivery_date", date).order("created_at");
  const ids = (ships || []).map((x: any) => x.id);
  const { data: boxes } = ids.length ? await s.from("boxes").select("*").in("shipment_id", ids).order("number") : { data: [] };
  const base = appUrl(req);
  return NextResponse.json({
    date,
    shipments: ((ships || []) as ShipmentRow[]).map((sh) => shipmentJson(sh, ((boxes || []) as BoxRow[]).filter((b) => b.shipment_id === sh.id), base)),
  });
}
