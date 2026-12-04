import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { portalUser, sameOrigin } from "@/lib/portal";
import { keyPrefix, newApiKey, sha256 } from "@/lib/apiKeys";

export const runtime = "nodejs";

const MAX_KEYS = 10;

/** Client portal: make a new API key. It is shown once; only its hash is kept. Body: { label } */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const s = adminClient();
  const me = await portalUser(s);
  if (!me) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { label } = await req.json().catch(() => ({}));
  const { count } = await s.from("api_keys").select("id", { count: "exact", head: true }).eq("client_id", me.client.id).is("revoked_at", null);
  if ((count || 0) >= MAX_KEYS) return NextResponse.json({ error: `You can have ${MAX_KEYS} keys at once. Remove one you don't use first.` }, { status: 409 });
  const key = newApiKey();
  const { data, error } = await s.from("api_keys").insert({
    client_id: me.client.id, label: (typeof label === "string" ? label.trim().slice(0, 60) : "") || null, prefix: keyPrefix(key), key_hash: sha256(key),
  }).select("id, label, prefix, created_at").single();
  if (error) return NextResponse.json({ error: "Couldn't make the key. Try again." }, { status: 500 });
  return NextResponse.json({ ...data, key });
}

/** Client portal: turn off a key for good. ?id=… */
export async function DELETE(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const s = adminClient();
  const me = await portalUser(s);
  if (!me) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Which key?" }, { status: 422 });
  await s.from("api_keys").update({ revoked_at: new Date().toISOString() }).eq("id", id).eq("client_id", me.client.id).is("revoked_at", null);
  return NextResponse.json({ ok: true });
}
