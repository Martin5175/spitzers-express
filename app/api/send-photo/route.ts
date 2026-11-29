import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { sendDeliveryText } from "@/lib/deliveryText";

export const runtime = "nodejs";

/**
 * Texts the "delivered" message to whoever the customer chose (customer / receiver / sender).
 * { photoIds } sends it with the photo(s); { stopId } sends it as a plain text with no photo.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, message: "Not signed in" }, { status: 401 });
  const { photoIds, stopId } = (await req.json()) as { photoIds?: string[]; stopId?: string };
  if (!photoIds?.length && !stopId) return NextResponse.json({ ok: false, message: "No photo" }, { status: 400 });
  const r = await sendDeliveryText(auth.supabase, { photoIds, stopId });
  return NextResponse.json(r);
}
