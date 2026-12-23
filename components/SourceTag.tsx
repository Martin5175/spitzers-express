import type { Job } from "@/lib/types";

/** Tiny label on a job that came in by itself, from a customer's sheet, doc or API. Nothing for other jobs. */
export default function SourceTag({ job }: { job: Pick<Job, "source" | "notes"> }) {
  const label = job.source === "api" ? "🔗 API" : job.source === "gdoc" ? (/^From Google Doc/.test(job.notes || "") ? "📄 Doc" : "📄 Sheet") : null;
  return label ? <span className="tag grey" style={{ fontSize: 11, padding: "2px 7px" }}>{label}</span> : null;
}
