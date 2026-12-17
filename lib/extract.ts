// Server only: voice → text (Whisper) and text → delivery jobs (OpenAI).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Extracted } from "./draftFromExtract";

const SCHEMA_HINT = `Return JSON only, shaped exactly like:
{"jobs":[{
  "customer": string|null,            // who is ordering/paying, as given
  "date": "YYYY-MM-DD"|null,          // only if a day is mentioned
  "stops": [{"kind":"pickup"|"dropoff","name":string|null,"address":string|null,"instructions":string|null}],
  "description": string|null,         // what is being delivered (boxes, cake, 2 bags…)
  "price": number|null,               // only if a price is given
  "notes": string|null,
  "unclear": [string]                 // anything you were not sure about, in plain words
  LINES
}]}`;

export class ExtractError extends Error {}

export function todayNY() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export async function transcribe(audio: Blob, filename = "memo.webm"): Promise<string> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new ExtractError("Voice memos aren't set up yet (missing OpenAI key).");
  const fd = new FormData();
  fd.append("file", audio, filename);
  fd.append("model", process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1");
  fd.append("prompt", "Courier delivery memo. Places: Monroe, Monsey, Williamsburg, Borough Park, BP, Flatbush, Crown Heights, New Square, Pomona, Spring Valley, Kiryas Joel.");
  const tr = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
  if (!tr.ok) throw new ExtractError("Couldn't understand the recording. Try again.");
  return ((await tr.json()).text || "").trim();
}

/**
 * Reads delivery jobs out of text.
 * kind "memo": the driver's own voice memo or a message he pasted / forwarded (from WhatsApp etc.).
 * kind "doc":  new lines of one customer's Google Doc or rows of their Google Sheet. Lines are numbered; each job says which lines it came from.
 */
export async function extractJobs(s: SupabaseClient, text: string, opts: { kind: "memo" | "doc"; customerName?: string; context?: string } = { kind: "memo" }): Promise<Extracted[]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new ExtractError("Reading jobs isn't set up yet (missing OpenAI key).");
  const { data: contacts } = await s.from("contacts").select("name, aliases").limit(2000);
  const names = (contacts || []).flatMap((c: any) => [c.name, ...(c.aliases || [])]).slice(0, 1500);
  const today = todayNY();
  const weekday = new Date().toLocaleDateString("en-US", { weekday: "long", timeZone: "America/New_York" });

  const intro = opts.kind === "doc"
    ? `You read new lines a customer named "${opts.customerName}" wrote in a shared Google Doc or Google Sheet for their courier. Each line (a paragraph, or a sheet row shown as "Column: value | Column: value") is numbered like [N3]. Lines can be delivery requests, date headings, column headings, or other notes. A request can span several lines. The customer "${opts.customerName}" is the one ordering and paying for every job, so set "customer" to "${opts.customerName}". Usually the customer only says where to deliver; then give only the drop-off stop (the app adds the usual pickup). Return a job only for real delivery requests, and in "lines" list the numbers of every line that belongs to it (headings and chit-chat are not jobs). Lines marked OLD are already handled and are only there so you know the date headings; never make jobs from them.
Google Sheet pickup and drop-off rows: a row shown as "PICKUP ROW" has a "P" in it; that row's address is the PICKUP, and its NOTE says where it goes (for example "to Tversky Brooklyn NY"). The drop-off is a separate ROW with that name; its NOTE says where it comes from (a note that doesn't start with "to" means "from"). A line that says "ONE JOB: pickup at … ==> drop-off at …" is one job: the pickup stop uses the address and name from the pickup part, and the drop-off stop uses the address and name from the drop-off part. If a PICKUP ROW and its drop-off row are numbered separately, still make ONE job with both stops and list both line numbers. Never use a NOTE as an address unless it is the only address given. Never mix up which address is the pickup and which is the drop-off.`
    : `You turn a courier's voice memo, or a message he pasted or forwarded (often from WhatsApp, sometimes several messages with names and times), into delivery jobs. In a forwarded chat, the person writing is usually the customer ordering.`;

  const sys = `${intro} The courier works around Monroe, Monsey and Brooklyn (Williamsburg, Borough Park). Today is ${weekday} ${today}.
Rules:
- One job per separate delivery request. A job can have several pickups and drop-offs.
- Only use what is actually given. Never invent addresses, names, prices or dates. Use null when not given.
- Keep names as given, but if a name clearly matches one of the saved names, use the saved spelling.
- "BP" means Borough Park. "Wburg" means Williamsburg.
- Put anything uncertain into "unclear".
Saved names: ${names.join("; ")}
${SCHEMA_HINT.replace("LINES", opts.kind === "doc" ? `,"lines": [number]               // which [N…] lines this job came from` : "")}`;

  const user = opts.context ? `${opts.context}\n\n${text}` : text;
  const ex = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_EXTRACT_MODEL || "gpt-4o-mini",
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: sys }, { role: "user", content: user.slice(0, 12000) }],
    }),
  });
  if (!ex.ok) throw new ExtractError("Couldn't read the jobs.");
  try {
    const content = (await ex.json()).choices?.[0]?.message?.content || "{}";
    const jobs = JSON.parse(content).jobs;
    return Array.isArray(jobs) ? jobs : [];
  } catch {
    throw new ExtractError("Couldn't read the jobs.");
  }
}
