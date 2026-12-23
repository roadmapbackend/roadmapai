import { NextRequest } from "next/server";
import { getOwnedSource, SOURCES_BUCKET } from "@/lib/sources/server";
import { json, sourceAuth } from "@/lib/sources/route-auth";

/** A 5-minute link to open the learner's own original file (from a lesson's reference chip) */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await sourceAuth(req, "source_view");
  if (!auth.ok) return auth.response;
  const source = await getOwnedSource(auth.admin, auth.user.id, id);
  if (!source || !source.storage_path || source.status === "pending") return json({ error: "File not available." }, 404);
  const { data, error } = await auth.admin.storage.from(SOURCES_BUCKET).createSignedUrl(source.storage_path, 300);
  if (error || !data?.signedUrl) return json({ error: "Could not open the file." }, 500);
  const page = Number(req.nextUrl.searchParams.get("page"));
  const anchor = source.input_type === "pdf" && Number.isInteger(page) && page > 0 && page <= source.page_count ? `#page=${page}` : "";
  return json({ url: `${data.signedUrl}${anchor}`, inputType: source.input_type, title: source.title });
}
