import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { sameOrigin, sendLoginCode } from "@/lib/portal";
import { cleanEmail, emailOk } from "@/lib/apiKeys";
import { appUrl } from "@/lib/shipments";

export const runtime = "nodejs";

/** Client portal: email me a sign-in code. Body: { email } */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { email } = await req.json().catch(() => ({}));
  const e = cleanEmail(email);
  if (!emailOk(e)) return NextResponse.json({ ok: false, message: "Type your email address." }, { status: 422 });
  const r = await sendLoginCode(adminClient(), e, appUrl(req));
  return NextResponse.json(r, { status: r.ok ? 200 : 429 });
}
