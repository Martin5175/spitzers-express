import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { sendInvoice } from "@/lib/invoice-server";

export const runtime = "nodejs";

/** Emails an invoice for the jobs picked in the app: { customerId, jobIds } */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ ok: false, message: "Not signed in" }, { status: 401 });
  const { customerId, jobIds } = await req.json();
  if (!customerId || !Array.isArray(jobIds) || !jobIds.length) return NextResponse.json({ ok: false, message: "Pick at least one job" }, { status: 400 });
  return NextResponse.json(await sendInvoice(auth.supabase, customerId, { jobIds: jobIds.map(String) }));
}
