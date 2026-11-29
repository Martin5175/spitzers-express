// Server only: checks that a webhook really comes from Twilio.
import { createHmac, timingSafeEqual } from "node:crypto";

/** The public address Twilio calls, e.g. https://spitzers-express.vercel.app/api/call */
export function publicUrl(req: Request, path: string): string {
  const base = process.env.PUBLIC_APP_URL || `${req.headers.get("x-forwarded-proto") || "https"}://${req.headers.get("host")}`;
  return `${base.replace(/\/$/, "")}${path}`;
}

/** Twilio signs every webhook with the auth token; reject anything else. */
export function fromTwilio(req: Request, url: string, params: URLSearchParams): boolean {
  const token = process.env.TWILIO_AUTH_TOKEN;
  const sig = req.headers.get("x-twilio-signature");
  if (!token || !sig) return false;
  const data = url + [...new Set(params.keys())].sort().map((k) => params.getAll(k).map((v) => k + v).join("")).join("");
  const want = createHmac("sha1", token).update(data).digest();
  const got = Buffer.from(sig, "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

export function xml(body: string) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, { headers: { "content-type": "text/xml" } });
}

export function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
