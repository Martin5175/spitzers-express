// API keys and client-portal sign-in: making, hashing and checking. No database here, so it runs in tests.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function randomText(len: number, chars = B62): string {
  const out: string[] = [];
  // Rejection sampling: no character is more likely than another
  const limit = 256 - (256 % chars.length);
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < limit && out.length < len) out.push(chars[b % chars.length]);
    }
  }
  return out.join("");
}

/** A new API key, e.g. sxk_live_4fT…  (about 238 random bits). Shown to the customer once. */
export function newApiKey(): string {
  return "sxk_live_" + randomText(40);
}

export const keyPrefix = (key: string) => key.slice(0, 13);

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function looksLikeApiKey(text: string): boolean {
  return /^sxk_live_[0-9A-Za-z]{40}$/.test(text);
}

/** A secret to sign status updates (webhooks). */
export function newWebhookSecret(): string {
  return "whsec_" + randomText(40);
}

/** 6-digit sign-in code for the portal. */
export function newLoginCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function cleanEmail(e: unknown): string {
  return typeof e === "string" ? e.trim().toLowerCase() : "";
}

export function emailOk(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
}

// ---------- Portal session cookie ----------
// "clientId.email(base64url).expires.signature", signed with a server secret. 30 days.

export const PORTAL_COOKIE = "sx_portal";
export const SESSION_DAYS = 30;

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url").toString();

export function signSession(clientId: string, email: string, secret: string, now = Date.now()): string {
  const body = `${clientId}.${b64(email)}.${Math.floor(now / 1000) + SESSION_DAYS * 86400}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

export function readSession(token: string | undefined, secret: string, now = Date.now()): { clientId: string; email: string } | null {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [clientId, em, exp, sig] = parts;
  const want = createHmac("sha256", secret).update(`${clientId}.${em}.${exp}`).digest("base64url");
  if (!sameText(sig, want)) return null;
  if (!(Number(exp) * 1000 > now)) return null;
  return { clientId, email: unb64(em) };
}

/** Is this a webhook address we can send to? (https, not a local or private address) */
export function webhookUrlProblem(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return "That isn't a web address."; }
  if (u.protocol !== "https:") return "The address must start with https://";
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.startsWith("["))
    return "Use your server's public name (like https://api.example.com/…), not a local or numeric address.";
  if (url.length > 500) return "That address is too long.";
  return null;
}
