import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase-server";
import { portalUser } from "@/lib/portal";
import { appUrl } from "@/lib/shipments";

export const runtime = "nodejs";

/** Client portal: the API guide (docs/api.md) with this app's address filled in. */
export async function GET(req: Request) {
  const me = await portalUser(adminClient());
  if (!me) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const text = await readFile(path.join(process.cwd(), "docs", "api.md"), "utf8");
  return new NextResponse(text.replaceAll("https://YOUR-SPITZERS-APP", appUrl(req)), {
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": 'inline; filename="spitzers-express-api.md"' },
  });
}
