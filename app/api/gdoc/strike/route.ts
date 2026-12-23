import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { syncStrike } from "@/lib/docSync";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Crosses a delivered job out in the customer's Google Doc (or un-crosses it after Undo). */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, message: "Not signed in" }, { status: 401 });
  const { jobId } = await req.json();
  try {
    return NextResponse.json(await syncStrike(auth.supabase, jobId));
  } catch (e: any) {
    await auth.supabase.from("review_flags").insert({ kind: "gdoc", job_id: jobId, message: `Couldn't update the Google Doc: ${(e.message || "error").slice(0, 200)}` });
    return NextResponse.json({ ok: false, message: "⚠️ Couldn't update the Google Doc: " + (e.message || "error") });
  }
}
