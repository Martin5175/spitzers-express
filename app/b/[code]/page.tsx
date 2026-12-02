"use client";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Shell from "@/components/Shell";
import { sb } from "@/lib/supabase-browser";

/** Where a box label's QR code leads: opens the job the box belongs to. */
export default function BoxLink() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    sb().from("boxes").select("job_id").eq("code", String(code).toUpperCase()).maybeSingle().then(({ data }) => {
      if (data?.job_id) router.replace(`/job/${data.job_id}`);
      else setMissing(true);
    });
  }, [code, router]);
  return <Shell title="Box" back><p className="muted">{missing ? "That box label isn't in the app (maybe the delivery was cancelled)." : "Opening the job…"}</p></Shell>;
}
