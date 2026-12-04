import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { portalUser } from "@/lib/portal";
import { appUrl, trackingBase, webhookOf } from "@/lib/shipments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Client portal: everything the signed-in customer's page shows. */
export async function GET(req: Request) {
  const s = adminClient();
  const me = await portalUser(s);
  if (!me) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { client } = me;
  const [{ data: keys }, { data: ships }, { data: events }] = await Promise.all([
    s.from("api_keys").select("id, label, prefix, created_at, last_used_at, revoked_at").eq("client_id", client.id).order("created_at", { ascending: false }),
    s.from("shipments").select("reference, tracking_number, delivery_date, status, recipient_name").eq("customer_id", client.contact_id).order("created_at", { ascending: false }).limit(15),
    s.from("webhook_events").select("event, status, attempts, last_error, created_at, sent_at").eq("client_id", client.id).order("created_at", { ascending: false }).limit(10),
  ]);
  const base = appUrl(req);
  const hook = webhookOf(client);
  return NextResponse.json({
    email: me.email,
    name: client.name,
    api_base: base,
    tracking_base: trackingBase(base),
    has_vercel_key: client.uses_env_settings && !!process.env.GEMSLI_API_KEY,
    keys: keys || [],
    webhook: {
      url: client.webhook_url,
      secret: client.webhook_url ? client.webhook_secret : null,
      set_by_spitzers: !client.webhook_url && !!hook, // the address and secret Spitzer's Express set up in Vercel
    },
    recent_events: events || [],
    recent: (ships || []).map((x: any) => ({ ...x, tracking_url: `${trackingBase(base)}/track/${x.tracking_number}` })),
  });
}
