import { NextRequest } from "next/server";
import { getOwnedSource, publicSource, SOURCES_BUCKET } from "@/lib/sources/server";
import { json, sourceAuth } from "@/lib/sources/route-auth";

/** A source's current state */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await sourceAuth(req, "source_view");
  if (!auth.ok) return auth.response;
  const source = await getOwnedSource(auth.admin, auth.user.id, id);
  if (!source) return json({ error: "File not found." }, 404);
  return json({ source: publicSource(source) });
}

/** Removes a file that is not yet part of a roadmap (files in a roadmap go when the roadmap is deleted) */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await sourceAuth(req, "source_upload");
  if (!auth.ok) return auth.response;
  const source = await getOwnedSource(auth.admin, auth.user.id, id);
  if (!source) return json({ error: "File not found." }, 404);
  if (source.roadmap_id) return json({ error: "This file is part of a roadmap. Delete the roadmap to remove it." }, 409);
  if (source.storage_path) await auth.admin.storage.from(SOURCES_BUCKET).remove([source.storage_path]);
  await auth.admin.from("learning_sources").delete().eq("id", source.id).eq("user_id", auth.user.id);
  return json({ ok: true });
}
