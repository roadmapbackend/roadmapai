/** Shared checks for the /api/sources routes: same origin, signed in, rate limit, service role available */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAuthAndQuota, type AiEventType } from "@/lib/server-auth";
import { hasSourceModesAccess, MODES_NEED_PASS } from "@/lib/sources/server";

type Ok = { ok: true; supabase: Awaited<ReturnType<typeof import("@/lib/supabase/server").createClient>>; user: User; admin: SupabaseClient };

export async function sourceAuth(req: NextRequest, eventType: AiEventType): Promise<Ok | { ok: false; response: NextResponse }> {
  const auth = await requireAuthAndQuota(0, { req, eventType });
  if (!auth.ok) return auth;
  const admin = createAdminClient();
  if (!admin) {
    return { ok: false, response: NextResponse.json({ error: "File uploads are not available right now." }, { status: 503 }) };
  }
  return { ok: true, supabase: auth.supabase, user: auth.user, admin };
}

export const noStore = { "Cache-Control": "private, no-store" };

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

/** 402 for a free account: uploads and syllabus reading are part of the paid modes */
export async function requireSourceModes(admin: SupabaseClient, userId: string): Promise<NextResponse | null> {
  if (await hasSourceModesAccess(admin, userId)) return null;
  return json({ error: MODES_NEED_PASS.error, code: MODES_NEED_PASS.code }, MODES_NEED_PASS.status);
}
