// Sends the "delivered" text (with or without photos) to whoever the customer chose. Server only.
import type { SupabaseClient } from "@supabase/supabase-js";
import { toE164 } from "./phone";
import { crossByStopKey } from "./sheetInvite";
import { DEFAULT_PHOTO_MESSAGE, fillMessage, withoutPhoto } from "./photoMessage";

export type TextResult = { ok: boolean; message: string };

export async function sendDeliveryText(s: SupabaseClient, input: { photoIds?: string[]; stopId?: string }): Promise<TextResult> {
  const photoIds = input.photoIds || [];
  const withPhoto = photoIds.length > 0;
  let jobId: string | null = null;
  let stopId: string | null = input.stopId || null;
  let photos: any[] = [];

  if (withPhoto) {
    const { data } = await s.from("photos").select("*").in("id", photoIds);
    photos = data || [];
    if (!photos.length) return { ok: false, message: "Photo not found" };
    jobId = photos[0].job_id;
    stopId = photos[0].stop_id;
  } else if (stopId) {
    const { data: st } = await s.from("stops").select("job_id, text_status").eq("id", stopId).maybeSingle();
    if (!st) return { ok: false, message: "Stop not found" };
    jobId = st.job_id;
    if (st.text_status === "sent") return { ok: true, message: "Already texted" };
  } else return { ok: false, message: "Nothing to send" };

  // Where the result is written: on the photos, or on the stop when there is no photo
  const mark = (patch: Record<string, unknown>) =>
    withPhoto ? s.from("photos").update(patch).in("id", photoIds) : s.from("stops").update(patch).eq("id", stopId!);
  const saved = withPhoto ? "Photo saved" : "Marked delivered";

  // Money guard: Twilio charges even for blocked texts, so nothing is sent unless texting is switched on in Settings.
  const { data: sw } = await s.from("app_settings").select("value").eq("key", "texting_enabled").maybeSingle();
  if (sw?.value !== "on") {
    await mark({ text_status: "not_sent", text_error: "Texting is switched off in Settings" });
    return { ok: true, message: `${saved} (texting is off in Settings)` };
  }
  // Never text the same photo twice by accident
  if (withPhoto) {
    const { data: already } = await s.from("photos").select("id").in("id", photoIds).eq("text_status", "sent");
    if (already && already.length === photoIds.length) return { ok: true, message: "Already texted" };
  }

  const { data: job } = await s.from("jobs").select("*, stops(*)").eq("id", jobId).single();
  const { data: customer } = job?.customer_id ? await s.from("contacts").select("*").eq("id", job.customer_id).single() : { data: null };
  // Separate cross-outs on = this customer's own system messages people from the sheet. A text from here would be a second one.
  if (job?.customer_id && job.source === "gdoc") {
    const { data: own, error } = await s.from("app_settings").select("value").eq("key", crossByStopKey(job.customer_id)).maybeSingle();
    if (error) return { ok: false, message: `${saved}. Not texted: couldn't check this customer's settings. Try again.` };
    if (own?.value === "on") {
      await mark({ text_status: "skipped", text_error: "their own system sends the messages" });
      return { ok: true, message: `${saved} (their own system sends the message)` };
    }
  }
  const mode = customer?.photo_text_to || "customer";
  if (mode === "none") {
    await mark({ text_status: "skipped", text_error: "customer set to no texts" });
    return { ok: true, message: `${saved} (this customer doesn't get texts)` };
  }

  const stops = (job?.stops || []).sort((a: any, b: any) => a.seq - b.seq);
  const thisStop = stops.find((x: any) => x.id === stopId);
  // The text says "delivered", so it only goes out for a stop that is marked delivered
  if (job?.delivery_status === "cancelled" || (thisStop?.kind === "dropoff" && thisStop.status !== "done")) {
    return { ok: false, message: "Not texted: this stop isn't marked delivered" };
  }
  let contactId: string | null = null;
  if (mode === "customer") contactId = job?.customer_id;
  else if (mode === "dropoff") contactId = (thisStop?.kind === "dropoff" ? thisStop.contact_id : null) || stops.filter((x: any) => x.kind === "dropoff").map((x: any) => x.contact_id).find(Boolean) || null;
  else if (mode === "pickup") contactId = stops.filter((x: any) => x.kind === "pickup").map((x: any) => x.contact_id).find(Boolean) || null;

  const { data: who } = contactId ? await s.from("contacts").select("name, phone").eq("id", contactId).single() : { data: null };
  const to = toE164(who?.phone);
  if (!to) {
    const msg = who ? `${who.name} has no valid phone number` : "No person to text for this setting";
    await mark({ text_status: "failed", text_error: msg });
    return { ok: false, message: `${saved}. Not texted: ${msg}.` };
  }

  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) {
    await mark({ text_status: "failed", text_error: "Texting isn't set up yet" });
    return { ok: false, message: `${saved}. Texting isn't set up yet.` };
  }

  const urls: string[] = [];
  for (const p of photos.slice(0, 10)) {
    const { data } = await s.storage.from("photos").createSignedUrl(p.path, 60 * 60 * 24 * 7);
    if (data?.signedUrl) urls.push(data.signedUrl);
  }
  const now = new Date();
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
  const date = now.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
  const dropStop = thisStop?.kind === "dropoff" ? thisStop : stops.filter((x: any) => x.kind === "dropoff").slice(-1)[0];
  const { data: receiver } = dropStop?.contact_id ? await s.from("contacts").select("name").eq("id", dropStop.contact_id).single() : { data: null };
  // Message: this customer's own message → general message from Settings → built-in default
  let tpl = (customer as any)?.photo_message as string | null;
  if (!tpl) {
    const { data: setting, error } = await s.from("app_settings").select("value").eq("key", "photo_message").maybeSingle();
    if (!error && setting?.value) tpl = setting.value;
  }
  let body = fillMessage(tpl || DEFAULT_PHOTO_MESSAGE, {
    customer: customer?.name, receiver: receiver?.name || who?.name, address: dropStop?.address_text?.split(",")[0],
    item: job?.description, time, date,
    business: process.env.BUSINESS_NAME || "Spitzer's Express", phone: process.env.BUSINESS_PHONE || "845-781-6392",
  });
  if (!withPhoto) body = withoutPhoto(body);
  body = body.slice(0, 1450);
  const finalBody = /\bSTOP\b/.test(body) ? body : body + " Reply STOP to opt out.";

  const form = new URLSearchParams({ To: to, From: from, Body: finalBody });
  urls.forEach((u) => form.append("MediaUrl", u));
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!r.ok) {
    let msg = "Text failed";
    try { msg = (await r.json()).message || msg; } catch {}
    await mark({ text_status: "failed", text_error: msg.slice(0, 200) });
    return { ok: false, message: `${saved}. Text failed: ${msg}` };
  }
  await mark({ text_status: "sent", text_to: `${who!.name} (${who!.phone})`, text_error: null, texted_at: new Date().toISOString() });
  return { ok: true, message: `${withPhoto ? "Photo texted" : "Text sent"} to ${who!.name}` };
}
