import { esc, fromTwilio, publicUrl, xml } from "@/lib/twilio";
import { toE164 } from "@/lib/phone";

export const runtime = "nodejs";

/**
 * Phone calls to the business (Twilio) number ring through to CALL_FORWARD_TO.
 * In Twilio: Phone Numbers → the number → Voice → "A call comes in" → Webhook → https://YOUR-APP/api/call (POST).
 */
export async function POST(req: Request) {
  const params = new URLSearchParams(await req.text());
  if (!fromTwilio(req, publicUrl(req, "/api/call"), params)) return new Response("Forbidden", { status: 403 });
  const to = toE164(process.env.CALL_FORWARD_TO);
  const business = process.env.BUSINESS_NAME || "Spitzer's Express";
  if (!to) return xml(`<Say>Thank you for calling ${esc(business)}. Please call ${esc(process.env.BUSINESS_PHONE || "our main number")}.</Say>`);
  // The caller's own number shows on his phone, so he knows who's calling
  return xml(`<Dial timeout="25" answerOnBridge="true">${esc(to)}</Dial><Say>Sorry, no one is available. Please send a text or call again later.</Say>`);
}
