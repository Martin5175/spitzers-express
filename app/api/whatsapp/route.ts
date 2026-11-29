import { after, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { adminClient } from "@/lib/supabase-server";
import { extractJobs, todayNY, transcribe } from "@/lib/extract";
import { buildDraft } from "@/lib/draftFromExtract";
import { customerHistoryWith, saveDraftWith } from "@/lib/jobs-core";
import type { Address, Contact } from "@/lib/types";
import { money } from "@/lib/money";

export const runtime = "nodejs";
export const maxDuration = 60;

const empty = () => new NextResponse("<Response></Response>", { headers: { "content-type": "text/xml" } });

/** Twilio signs every webhook; reject anything not from Twilio. */
function fromTwilio(req: Request, url: string, params: URLSearchParams): boolean {
  const token = process.env.TWILIO_AUTH_TOKEN;
  const sig = req.headers.get("x-twilio-signature");
  if (!token || !sig) return false;
  const data = url + [...params.keys()].sort().map((k) => k + params.getAll(k).join("")).join("");
  const want = createHmac("sha1", token).update(data).digest();
  const got = Buffer.from(sig, "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

function digits(p: string) {
  return p.replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
}

/**
 * WhatsApp messages the driver forwards to the business WhatsApp number (through Twilio) become jobs by themselves.
 * Text and voice notes work. He gets a WhatsApp reply listing what was added.
 */
export async function POST(req: Request) {
  const params = new URLSearchParams(await req.text());
  const base = process.env.PUBLIC_APP_URL || `${req.headers.get("x-forwarded-proto") || "https"}://${req.headers.get("host")}`;
  if (!fromTwilio(req, `${base.replace(/\/$/, "")}/api/whatsapp`, params)) return new NextResponse("Forbidden", { status: 403 });

  const from = params.get("From") || "";      // whatsapp:+1845…
  const to = params.get("To") || "";          // the business WhatsApp number
  const allowed = (process.env.WHATSAPP_ALLOWED_NUMBERS || "").split(",").map(digits).filter(Boolean);
  if (!allowed.includes(digits(from))) return empty(); // only the driver (and office) can add jobs

  // Answer Twilio right away; reading the message can take longer than Twilio waits
  after(async () => {
    const reply = await handle(params).catch((e) => `⚠️ Couldn't add that: ${e?.message || "error"}. Paste it in the app instead.`);
    await send(to, from, reply);
  });
  return empty();
}

async function handle(p: URLSearchParams): Promise<string> {
  let text = (p.get("Body") || "").trim();
  const media = Number(p.get("NumMedia") || 0);
  for (let i = 0; i < media; i++) {
    const type = p.get(`MediaContentType${i}`) || "";
    if (!type.startsWith("audio/")) continue;
    const sid = process.env.TWILIO_ACCOUNT_SID!, token = process.env.TWILIO_AUTH_TOKEN!;
    const r = await fetch(p.get(`MediaUrl${i}`)!, { headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64") } });
    if (!r.ok) continue;
    const blob = await r.blob();
    if (blob.size > 10 * 1024 * 1024) return "That voice note is too long. Keep it under about 5 minutes.";
    text += "\n" + (await transcribe(blob, type.includes("ogg") ? "note.ogg" : type.includes("mpeg") ? "note.mp3" : "note.m4a"));
  }
  text = text.trim();
  if (!text) return media ? "I can read text messages and voice notes, not pictures. Please type the details." : "That message was empty.";
  if (text.length > 4000) return "That's too much text at once. Send it in smaller parts.";

  const s = adminClient();
  const jobs = await extractJobs(s, text, { kind: "memo" });
  if (!jobs.length) return "I didn't find a delivery in that message. Say who, from where and to where.";
  const [{ data: contacts }, { data: addrs }] = await Promise.all([
    s.from("contacts").select("*").limit(5000),
    s.from("addresses").select("*").order("created_at", { ascending: false }).limit(5000),
  ]);
  const names = new Map((contacts || []).map((c: any) => [c.id, c.name]));
  const today = todayNY();
  const lines: string[] = [];
  let toCheck = 0;
  for (const x of jobs) {
    const d = await buildDraft(x, (contacts || []) as Contact[], (addrs || []) as Address[], (id) => customerHistoryWith(s, id), { source: "whatsapp", today });
    d.notes = [`From WhatsApp: ${text.slice(0, 500)}`, d.notes].filter(Boolean).join("\n");
    const jobId = await saveDraftWith(s, d);
    const flags = d.flags || [];
    if (flags.length) {
      toCheck++;
      await s.from("review_flags").insert({ kind: "whatsapp", job_id: jobId, message: `Job from WhatsApp: ${flags.join(" ")}` });
    }
    const who = (d.customer_id && names.get(d.customer_id)) || x.customer || "No customer";
    const route = d.stops.map((st) => st.address_text.split(",")[0]).filter(Boolean).join(" → ") || "no address";
    const when = d.job_date === today ? "" : ` (${d.job_date})`;
    lines.push(`${lines.length + 1}. ${who}: ${route}${d.price ? `, ${money(Number(d.price))}` : ""}${when}`);
  }
  return [`✓ Added ${jobs.length} job${jobs.length > 1 ? "s" : ""}:`, ...lines, toCheck ? `⚠️ ${toCheck} need a look — see Settings → Things to check.` : ""].filter(Boolean).join("\n");
}

async function send(from: string, to: string, body: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return;
  await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ From: from, To: to, Body: body.slice(0, 1500) }),
  }).catch(() => {});
}
