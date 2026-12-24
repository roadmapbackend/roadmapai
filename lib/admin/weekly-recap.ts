/** Builds and sends the weekly recap once per week. Called by the cron endpoint. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { istDate, lastFullWeek, loadRawData, summarize, type RawData } from "@/lib/admin/analytics";
import { buildRecap } from "@/lib/admin/recap";
import type { SendMail } from "@/lib/admin/mailer";

export const DEFAULT_RECAP_TO = "daarihq@gmail.com";

/** Constant-time check of "Bearer <secret>". A missing or short secret never matches. */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 32 || !header?.startsWith("Bearer ")) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(header.slice(7).trim()), digest(secret));
}

export type RecapOutcome =
  | { status: "sent"; weekStart: string; to: string; subject: string }
  | { status: "already_sent"; weekStart: string }
  | { status: "failed"; weekStart: string; error: string };

export async function runWeeklyRecap(opts: {
  admin: SupabaseClient;
  send: SendMail;
  to: string;
  adminUrl: string;
  test?: boolean;
  now?: Date;
  /** For tests: skip reading the database */
  raw?: RawData;
}): Promise<RecapOutcome> {
  const now = opts.now ?? new Date();
  const period = lastFullWeek(now);
  const weekStart = istDate(period.from!);

  // Claim the week first, so a retry or a second run can't send it twice. Test sends don't claim.
  if (!opts.test) {
    const { error } = await opts.admin.from("admin_recap_runs").insert({ week_start: weekStart, recipient: opts.to });
    if (error) {
      if (error.code === "23505") return { status: "already_sent", weekStart };
      return { status: "failed", weekStart, error: "Could not record the recap run." };
    }
  }

  try {
    const analytics = summarize(opts.raw ?? (await loadRawData(opts.admin)), period, now);
    const recap = buildRecap(analytics, { adminUrl: opts.adminUrl, test: opts.test });
    await opts.send({ to: opts.to, subject: recap.subject, html: recap.html, text: recap.text });
    return { status: "sent", weekStart, to: opts.to, subject: recap.subject };
  } catch (err) {
    // Give the week back so the next run can try again
    if (!opts.test) await opts.admin.from("admin_recap_runs").delete().eq("week_start", weekStart);
    console.error("[weekly-recap] failed:", err instanceof Error ? err.message : err);
    return { status: "failed", weekStart, error: "Sending the recap failed." };
  }
}
