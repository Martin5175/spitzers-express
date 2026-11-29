import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { robotEmail } from "@/lib/google";
import { docIdFromUrl } from "@/lib/docLines";
import { connectDoc } from "@/lib/docSync";

export const runtime = "nodejs";
export const maxDuration = 60;

/** The customer's linked Google Doc, and the email the doc must be shared with. */
export async function GET(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const customerId = new URL(req.url).searchParams.get("customerId");
  const { data, error } = customerId
    ? await auth.supabase.from("doc_sources").select("id, doc_id, title, enabled, last_checked_at, last_error").eq("customer_id", customerId)
    : { data: [], error: null };
  return NextResponse.json({
    robot: robotEmail(),
    aiReady: !!process.env.OPENAI_API_KEY,
    needsUpdate: !!error,
    sources: data || [],
  });
}

/** Link a doc: { customerId, url, mode: "new" | "open" } */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, message: "Not signed in" }, { status: 401 });
  const { customerId, url, mode } = await req.json();
  const docId = docIdFromUrl(url || "");
  if (!customerId || !docId) return NextResponse.json({ ok: false, message: "That doesn't look like a Google Docs or Google Sheets link." }, { status: 400 });
  try {
    const r = await connectDoc(auth.supabase, customerId, docId, mode === "open" ? "open" : "new");
    return NextResponse.json({
      ok: true,
      message: mode === "open" && r.waiting ? `Linked “${r.title}”. ${r.waiting} line(s) not crossed out will be read now.` : `Linked “${r.title}”. New lines (or rows) will become jobs.`,
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, message: e.message || "Couldn't open the doc." });
  }
}

/** Stop reading a doc: { id } */
export async function DELETE(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, message: "Not signed in" }, { status: 401 });
  const { id } = await req.json();
  await auth.supabase.from("doc_sources").delete().eq("id", id);
  return NextResponse.json({ ok: true, message: "Doc unlinked" });
}
