import { notFound, redirect } from "next/navigation";
import { adminClient, requireUser } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

/**
 * Where a box label's QR code leads.
 * The driver (signed in) goes to the job the box belongs to; anyone else sees the delivery's tracking page.
 */
export default async function BoxLink({ params }: { params: Promise<{ code: string }> }) {
  const code = String((await params).code || "").toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(code)) notFound();
  const { data } = await adminClient().from("boxes").select("job_id, shipments(tracking_number)").eq("code", code).maybeSingle();
  if (!data) notFound();
  if (await requireUser()) redirect(`/job/${data.job_id}`);
  const tn = (data as any).shipments?.tracking_number;
  if (!tn) notFound();
  redirect(`/track/${tn}`);
}
