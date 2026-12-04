import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { sameOrigin, verifyLoginCode } from "@/lib/portal";

export const runtime = "nodejs";

/** Client portal: check the emailed code and sign in. Body: { email, code } */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { email, code } = await req.json().catch(() => ({}));
  const r = await verifyLoginCode(adminClient(), String(email || ""), String(code || ""));
  return NextResponse.json(r, { status: r.ok ? 200 : 401 });
}
