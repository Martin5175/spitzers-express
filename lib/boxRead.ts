// Server only: reads Spitzer's Express box labels in a photo (box ID or old big box number + day shape) with OpenAI.
import { WEEKDAYS, cleanBoxId, type Weekday } from "./shipments-core";

/** New labels: `id` (GE121001). Old labels: `number` (the big box number). */
export type ReadLabel = { id: string | null; number: number | null; day: Weekday | null };

const PROMPT = `The photo shows one or more Spitzer's Express box labels (or part of them).
New labels: under "BOX NUMBER:" on the right there is a box ID of 2 letters, a dash and 6 or 7 digits, like GE-121001
(it is also printed as "BOX ID:" near the top). Above it is a black shape with a 3-letter weekday inside.
Old labels: a very large box number on the left, and the black shape with the weekday on the right.
Shapes: circle=SUN, square=MON, triangle=TUE, diamond=WED, star=THU, hexagon=FRI, cross=SAT.
List every label whose box ID (or, on old labels, big box number) you can read for sure. Ignore phone numbers, addresses and other small text.
Return JSON only: {"labels":[{"id":"GE-121001","number":null,"day":"THU"},{"id":null,"number":12,"day":"TUE"}]}.
Use "day": null if you can't see it. Return {"labels":[]} if nothing is readable.`;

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
      messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: imageDataUrl, detail: "auto" } }] }],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error("Couldn't read the photo.");
  try {
    const list = JSON.parse((await r.json()).choices?.[0]?.message?.content || "{}").labels;
    if (!Array.isArray(list)) return [];
    const out: ReadLabel[] = [];
    for (const x of list) {
      const id = cleanBoxId(x?.id);
      const n = Number(x?.number);
      const number = !id && Number.isInteger(n) && n >= 1 && n <= 9999 ? n : null;
      if (!id && !number) continue;
      const d = String(x?.day || "").toUpperCase().slice(0, 3) as Weekday;
      if (out.some((o) => (id ? o.id === id : o.number === number))) continue;
      out.push({ id, number, day: (WEEKDAYS as readonly string[]).includes(d) ? d : null });
    }
    return out;
  } catch {
    return [];
  }
}
