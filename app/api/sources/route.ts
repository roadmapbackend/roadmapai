import { NextRequest } from "next/server";
import { cleanDeep, cleanText } from "@/lib/security/content-clean";
import {
  ACCOUNT_STORAGE_BYTES,
  claimedType,
  FILE_RULES,
  mimeForExtension,
  storageExtension,
  titleFromFileName,
  type SourceKind,
} from "@/lib/sources/limits";
import { buildOutline, chunkBlocks } from "@/lib/sources/chunk";
import { extractPlainText } from "@/lib/sources/index";
import {
  accountStorageUsed,
  cleanupStaleSources,
  getOwnedSource,
  insertChunks,
  publicSource,
  SOURCES_BUCKET,
} from "@/lib/sources/server";
import { json, requireSourceModes, sourceAuth } from "@/lib/sources/route-auth";

export const maxDuration = 20;

/** Sources not yet in a roadmap that one account may hold at once */
const MAX_UNATTACHED = 30;

/**
 * Starts an upload: checks the file's name, type and size, records it, and returns a one-file signed
 * upload link. The browser uploads straight to private storage; nothing is read until /process.
 * A syllabus can instead be pasted as text, which is ready at once.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = cleanDeep(await req.json());
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const auth = await sourceAuth(req, "source_upload");
  if (!auth.ok) return auth.response;
  const { admin, user } = auth;
  const locked = await requireSourceModes(admin, user.id);
  if (locked) return locked;

  const kind: SourceKind | null = body.kind === "syllabus" || body.kind === "material" ? body.kind : null;
  if (!kind) return json({ error: "Choose whether this is a syllabus or study material." }, 400);

  // Housekeeping: this account's abandoned uploads, then a few from anyone
  await cleanupStaleSources(admin, user.id).catch(() => 0);
  await cleanupStaleSources(admin, null, 10).catch(() => 0);

  const { count } = await admin
    .from("learning_sources")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .is("roadmap_id", null);
  if ((count ?? 0) >= MAX_UNATTACHED) {
    return json({ error: "You have too many files waiting. Create your roadmap or remove some files first." }, 429);
  }

  // Pasted syllabus text
  if (typeof body.text === "string") {
    if (kind !== "syllabus") return json({ error: "Only a syllabus can be pasted as text." }, 400);
    const text = cleanText(body.text, { collapseSpace: false, maxChars: 20000 });
    if (text.length < 20) return json({ error: "Paste the full syllabus: units and topics." }, 400);
    const id = crypto.randomUUID();
    const title = cleanText(body.title, { maxChars: 120 }) || "Pasted syllabus";
    const extracted = extractPlainText(new TextEncoder().encode(text));
    const chunks = chunkBlocks(extracted.blocks);
    const { error } = await admin.from("learning_sources").insert({
      id,
      user_id: user.id,
      kind,
      input_type: "text",
      title,
      storage_path: null,
      byte_size: 0,
      page_count: extracted.pageCount,
      status: "ready",
      outline: buildOutline(chunks),
      extracted_tokens: chunks.filter((c) => !c.flagged).reduce((n, c) => n + c.tokenEstimate, 0),
      flagged_count: chunks.filter((c) => c.flagged).length,
    });
    if (error) return json({ error: "Could not save the syllabus." }, 500);
    await insertChunks(admin, { id, user_id: user.id }, chunks);
    const saved = await getOwnedSource(admin, user.id, id);
    return json({ source: saved ? publicSource(saved) : null });
  }

  // File upload
  const fileName = typeof body.fileName === "string" ? body.fileName.slice(0, 255) : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType.slice(0, 120).toLowerCase() : "";
  const byteSize = Number(body.byteSize);
  const type = claimedType(fileName, mimeType);
  if (!type) return json({ error: "Upload a PDF, PowerPoint (.pptx), Word (.docx), text or markdown file, or a photo of your syllabus." }, 400);
  if (type === "image" && kind !== "syllabus") {
    return json({ error: "Photos can be used for a syllabus. For study material, upload a PDF, slides or a document." }, 400);
  }
  const rule = FILE_RULES[type];
  if (!Number.isFinite(byteSize) || byteSize <= 0) return json({ error: "The file is empty." }, 400);
  if (byteSize > rule.maxBytes) {
    return json({ error: `This file is over the ${Math.round(rule.maxBytes / 1024 / 1024)} MB limit for its type.` }, 413);
  }
  if ((await accountStorageUsed(admin, user.id)) + byteSize > ACCOUNT_STORAGE_BYTES) {
    return json({ error: "Your uploads would pass the 200 MB storage limit. Remove some files first." }, 413);
  }

  const id = crypto.randomUUID();
  const ext = storageExtension(type, fileName);
  const path = `${user.id}/${id}.${ext}`;
  const { error: insertError } = await admin.from("learning_sources").insert({
    id,
    user_id: user.id,
    kind,
    input_type: type,
    title: titleFromFileName(fileName),
    storage_path: path,
    byte_size: Math.round(byteSize),
    status: "pending",
  });
  if (insertError) return json({ error: "Could not start the upload." }, 500);

  const { data: signed, error: signError } = await admin.storage.from(SOURCES_BUCKET).createSignedUploadUrl(path, { upsert: false });
  if (signError || !signed) {
    await admin.from("learning_sources").delete().eq("id", id).eq("user_id", user.id);
    return json({ error: "Could not start the upload." }, 500);
  }
  const saved = await getOwnedSource(admin, user.id, id);
  return json({
    source: saved ? publicSource(saved) : null,
    upload: { bucket: SOURCES_BUCKET, path: signed.path, token: signed.token, contentType: mimeForExtension(ext) },
  });
}
