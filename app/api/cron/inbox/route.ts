import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { checkDocs } from "@/lib/docSync";
import { flushEvents } from "@/lib/shipments";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Checks linked Google Docs for new jobs even when the app is closed,
 * and retries status updates to Gemsli that didn't go through.
 * Call every 5 minutes from a free scheduler (e.g. cron-job.org) with the header  Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "no" }, { status: 401 });
  const s = adminClient();
  const [results, gemsli] = await Promise.all([checkDocs(s), flushEvents(s).catch(() => ({ sent: 0, failed: 0 }))]);
  return NextResponse.json({ added: results.reduce((n, r) => n + r.added, 0), results, gemsli });
}
