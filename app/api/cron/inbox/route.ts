import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { checkDocs } from "@/lib/docSync";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Checks linked Google Docs for new jobs even when the app is closed.
 * Call every 5 minutes from a free scheduler (e.g. cron-job.org) with the header  Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: "no" }, { status: 401 });
  const results = await checkDocs(adminClient());
  return NextResponse.json({ added: results.reduce((n, r) => n + r.added, 0), results });
}
