// Server only: reads Spitzer's Express box labels in a photo (big box number + day shape) with OpenAI.
import { WEEKDAYS, type Weekday } from "./shipments-core";

export type ReadLabel = { number: number; day: Weekday | null };

const PROMPT = `The photo shows one or more Spitzer's Express box labels (or part of them).
Each label has a very large box number on the left, and on the right a black shape with a 3-letter weekday inside:
circle=SUN, square=MON, triangle=TUE, diamond=WED, star=THU, hexagon=FRI, cross=SAT.
List every label whose big box number you can read for sure. Ignore phone numbers, addresses and small text.
Return JSON only: {"labels":[{"number":12,"day":"TUE"}]}. Use "day": null if you can't see it. Return {"labels":[]} if no label number is readable.`;

export async function readLabels(imageDataUrl: string): Promise<ReadLabel[]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Reading photos isn't set up (missing OpenAI key).");
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_VISION_MODEL || "gpt-4o-mini",
      response_format: { type: "json_object" },
      max_tokens: 300,
      messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: imageDataUrl, detail: "low" } }] }],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error("Couldn't read the photo.");
  try {
    const list = JSON.parse((await r.json()).choices?.[0]?.message?.content || "{}").labels;
    if (!Array.isArray(list)) return [];
    const out: ReadLabel[] = [];
    for (const x of list) {
      const n = Number(x?.number);
      if (!Number.isInteger(n) || n < 1 || n > 9999) continue;
      const d = String(x?.day || "").toUpperCase().slice(0, 3) as Weekday;
      if (!out.some((o) => o.number === n)) out.push({ number: n, day: (WEEKDAYS as readonly string[]).includes(d) ? d : null });
    }
    return out;
  } catch {
    return [];
  }
}
