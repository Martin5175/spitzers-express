import { after, NextResponse } from "next/server";
import { adminClient, requireUser } from "@/lib/supabase-server";
import { appUrl, flushEvents, markArrivingSoon, syncShipments } from "@/lib/shipments";

export const runtime = "nodejs";

/**
 * After the driver marks a Gemsli stop done (or undoes it), or opens an area's route:
 * works out each delivery's status and sends Gemsli an update when it changed.
 * Body: { jobId } or { arrivingStopIds: [...] }
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { jobId, arrivingStopIds } = await req.json();
  const base = appUrl(req);
  let changed = 0;
  if (Array.isArray(arrivingStopIds)) changed += await markArrivingSoon(auth.supabase, arrivingStopIds.map(String).slice(0, 200), base);
  if (typeof jobId === "string") changed += await syncShipments(auth.supabase, jobId, base);
  if (changed) after(() => flushEvents(adminClient()).catch(() => {}));
  return NextResponse.json({ ok: true, changed });
}
