// Server only: the client portal, where API customers sign in with a code sent to their email
// and make their own API keys. Uses the admin client; customers never get a database login.
import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PORTAL_COOKIE, SESSION_DAYS, cleanEmail, newLoginCode, readSession, sameText, sha256, signSession } from "./apiKeys";
import type { ApiClient } from "./shipments";

const CODE_MINUTES = 15;
const MAX_TRIES = 5;
const MAX_CODES_PER_HOUR = 5;

/** PORTAL_SECRET if set; otherwise made from the Supabase service key, so nothing new has to be set up. */
function sessionSecret(): string {
  if (process.env.PORTAL_SECRET) return process.env.PORTAL_SECRET;
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return k ? createHmac("sha256", k).update("spitzers-portal-session").digest("hex") : "";
}

async function clientForEmail(s: SupabaseClient, email: string): Promise<ApiClient | null> {
  const { data } = await s.from("api_clients").select("*").contains("login_emails", [email]).order("created_at").limit(1);
  return (data?.[0] as ApiClient) || null;
}

/** The signed-in customer, or null. Taking an email off the customer in Settings signs that person out. */
export async function portalUser(s: SupabaseClient): Promise<{ client: ApiClient; email: string } | null> {
  const token = (await cookies()).get(PORTAL_COOKIE)?.value;
  const ses = readSession(token, sessionSecret());
  if (!ses || !/^[0-9a-f-]{36}$/i.test(ses.clientId)) return null;
  const { data } = await s.from("api_clients").select("*").eq("id", ses.clientId).maybeSingle();
  if (!data || !(data.login_emails || []).includes(ses.email)) return null;
  return { client: data as ApiClient, email: ses.email };
}

/** Emails a sign-in code, if that email belongs to an API customer. Answers the same either way. */
export async function sendLoginCode(s: SupabaseClient, rawEmail: string, appBase: string): Promise<{ ok: boolean; message: string }> {
  const email = cleanEmail(rawEmail);
  const same = { ok: true, message: "If that email has access, a code is on its way. It works for 15 minutes." };
  const client = await clientForEmail(s, email);
  if (!client) return same;

  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await s.from("portal_codes").select("id", { count: "exact", head: true }).eq("email", email).gte("created_at", hourAgo);
  if ((count || 0) >= MAX_CODES_PER_HOUR) return { ok: false, message: "Too many codes. Wait an hour and try again." };

  const code = newLoginCode();
  await s.from("portal_codes").insert({ email, code_hash: sha256(`${email}:${code}`), expires_at: new Date(Date.now() + CODE_MINUTES * 60_000).toISOString() });

  const key = process.env.RESEND_API_KEY, from = process.env.INVOICE_FROM_EMAIL;
  if (!key || !from) {
    console.error("portal: RESEND_API_KEY / INVOICE_FROM_EMAIL not set, can't email sign-in code");
    return { ok: false, message: "Sign-in emails aren't set up yet. Please contact Spitzer's Express." };
  }
  const biz = process.env.BUSINESS_NAME || "Spitzer's Express";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: `${biz} <${from}>`,
      to: [email],
      subject: `${code} is your ${biz} sign-in code`,
      text: `Your sign-in code for the ${biz} client portal is ${code}\n\nIt works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.\n\n${appBase}/portal`,
      html: `<div style="font-family:system-ui,sans-serif;font-size:16px"><p>Your sign-in code for the ${biz} client portal:</p><p style="font-size:32px;font-weight:800;letter-spacing:6px">${code}</p><p>It works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.</p></div>`,
    }),
  });
  if (!r.ok) {
    console.error("portal: code email failed", r.status, (await r.text()).slice(0, 200));
    return { ok: false, message: "Couldn't send the email. Try again in a minute." };
  }
  return same;
}

/** Checks the code and signs the customer in (sets the cookie). */
export async function verifyLoginCode(s: SupabaseClient, rawEmail: string, rawCode: string): Promise<{ ok: boolean; message?: string }> {
  const email = cleanEmail(rawEmail);
  const code = String(rawCode || "").replace(/\D/g, "");
  const bad = { ok: false, message: "That code didn't work. Check it, or ask for a new one." };
  if (code.length !== 6) return bad;
  const { data: row } = await s.from("portal_codes").select("*").eq("email", email).is("used_at", null)
    .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!row || row.attempts >= MAX_TRIES) return bad;
  await s.from("portal_codes").update({ attempts: row.attempts + 1 }).eq("id", row.id);
  if (!sameText(row.code_hash, sha256(`${email}:${code}`))) return bad;
  await s.from("portal_codes").update({ used_at: new Date().toISOString() }).eq("id", row.id);

  const client = await clientForEmail(s, email);
  if (!client) return bad;
  const secret = sessionSecret();
  if (!secret) return { ok: false, message: "The portal isn't set up yet." };
  (await cookies()).set(PORTAL_COOKIE, signSession(client.id, email, secret), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400,
  });
  return { ok: true };
}

export async function signOut() {
  (await cookies()).delete(PORTAL_COOKIE);
}

/** Changes may only come from our own pages (not another site posting with the customer's cookie). */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  try { return new URL(origin).host === req.headers.get("host"); } catch { return false; }
}
