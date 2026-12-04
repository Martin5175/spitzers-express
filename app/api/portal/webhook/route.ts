import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { portalUser, sameOrigin } from "@/lib/portal";
import { newWebhookSecret, webhookUrlProblem } from "@/lib/apiKeys";
import { postWebhook, webhookOf } from "@/lib/shipments";

export const runtime = "nodejs";

/**
 * Client portal: where status updates go.
 * { url }            save the address (a signing secret is made the first time)
 * { url: "" }        stop sending to an address set here
 * { rotate: true }   make a new signing secret
 * { test: true }     send a "ping" update now
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const s = adminClient();
  const me = await portalUser(s);
  if (!me) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const c = me.client;

  if (body.test) {
    const hook = webhookOf(c);
    if (!hook) return NextResponse.json({ ok: false, message: "Save a webhook address first." }, { status: 422 });
    const err = await postWebhook(hook, "ping", { id: crypto.randomUUID(), event: "ping", created_at: new Date().toISOString(), message: "Test from Spitzer's Express" });
    return NextResponse.json(err ? { ok: false, message: `Your server didn't accept it: ${err}` } : { ok: true, message: "Sent. Your server answered OK." });
  }

  if (body.rotate) {
    if (!c.webhook_url) return NextResponse.json({ ok: false, message: "Save a webhook address first." }, { status: 422 });
    const secret = newWebhookSecret();
    await s.from("api_clients").update({ webhook_secret: secret }).eq("id", c.id);
    return NextResponse.json({ ok: true, secret });
  }

  if (typeof body.url === "string") {
    const url = body.url.trim();
    if (!url) {
      await s.from("api_clients").update({ webhook_url: null, webhook_secret: null }).eq("id", c.id);
      return NextResponse.json({ ok: true });
    }
    const problem = webhookUrlProblem(url);
    if (problem) return NextResponse.json({ ok: false, message: problem }, { status: 422 });
    const secret = c.webhook_secret || newWebhookSecret();
    await s.from("api_clients").update({ webhook_url: url, webhook_secret: secret }).eq("id", c.id);
    return NextResponse.json({ ok: true, url, secret });
  }
  return NextResponse.json({ ok: false, message: "Nothing to change." }, { status: 422 });
}
