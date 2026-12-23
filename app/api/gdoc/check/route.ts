import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { checkDocs } from "@/lib/docSync";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Looks for new jobs in linked Google Docs. The app calls this while it's open; "force" skips the waiting. */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const results = await checkDocs(auth.supabase, { force: !!body.force, customerId: body.customerId });
  return NextResponse.json({ added: results.reduce((n, r) => n + r.added, 0), changed: results.reduce((n, r) => n + (r.changed || 0), 0), results });
}
