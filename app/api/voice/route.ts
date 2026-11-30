import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase-server";
import { ExtractError, extractJobs, transcribe } from "@/lib/extract";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Voice memo, typed text, or a pasted / shared WhatsApp message → jobs for the driver to check.
 * With only=transcribe it just turns one recorded part into text (a memo can be several parts).
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: "Voice memos aren't set up yet (missing OpenAI key)." }, { status: 500 });

  const form = await req.formData();
  const audio = form.get("audio");
  const typed = (form.get("text") as string | null) || "";
  const onlyTranscribe = form.get("only") === "transcribe";
  let transcript = typed;

  if (audio && audio instanceof Blob && audio.size > 10 * 1024 * 1024) return NextResponse.json({ error: "That memo is too long. Keep memos under about 5 minutes." }, { status: 400 });
  if (typed.length > 12000) return NextResponse.json({ error: "That's too much text at once." }, { status: 400 });
  try {
    if (audio && audio instanceof Blob && audio.size > 0) {
      const ext = (audio.type.includes("mp4") || audio.type.includes("m4a")) ? "m4a" : audio.type.includes("mpeg") ? "mp3" : audio.type.includes("wav") ? "wav" : audio.type.includes("ogg") ? "ogg" : "webm";
      transcript = await transcribe(audio, `memo.${ext}`);
    }
    if (onlyTranscribe) return NextResponse.json({ transcript });
    if (!transcript) return NextResponse.json({ error: "The recording was empty." }, { status: 400 });
    const jobs = await extractJobs(auth.supabase, transcript, { kind: "memo" });
    return NextResponse.json({ transcript, jobs });
  } catch (e: any) {
    const msg = e instanceof ExtractError ? e.message : "Couldn't read the jobs from the memo.";
    return NextResponse.json({ error: msg, transcript }, { status: 502 });
  }
}
