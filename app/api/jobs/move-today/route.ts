import { after, NextResponse } from "next/server";
import { adminClient, requireUser } from "@/lib/supabase-server";
import { appUrl, flushEvents, moveStopsToDay } from "@/lib/shipments";
import { todayNY } from "@/lib/extract";

export const runtime = "nodejs";

/**
 * "Move them to today" for unfinished jobs from earlier days.
 * API jobs (Gemsli) stay on their pickup day; their open stops move to today, and the customer is told.
 * Other jobs move to today as before.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const s = auth.supabase;
  const { jobIds } = await req.json();
  if (!Array.isArray(jobIds) || !jobIds.length) return NextResponse.json({ moved: 0 });
  const today = todayNY();
  const { data: jobs } = await s.from("jobs").select("id, source, stops(id, status)").in("id", jobIds.map(String).slice(0, 200));
  const api = (jobs || []).filter((j: any) => j.source === "api");
  const other = (jobs || []).filter((j: any) => j.source !== "api").map((j: any) => j.id);
  if (other.length) await s.from("jobs").update({ job_date: today }).in("id", other);
  const stopIds = api.flatMap((j: any) => (j.stops || []).filter((x: any) => x.status === "pending").map((x: any) => x.id));
  const moved = await moveStopsToDay(s, stopIds, today, appUrl(req));
  if (moved) after(() => flushEvents(adminClient()).catch(() => {}));
  return NextResponse.json({ moved: moved + other.length });
}
