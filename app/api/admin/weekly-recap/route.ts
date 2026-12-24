import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { mailerConfigured, sendMail } from "@/lib/admin/mailer";
import { cronAuthorized, DEFAULT_RECAP_TO, runWeeklyRecap } from "@/lib/admin/weekly-recap";
import { SITE_URL } from "@/lib/site-config";

export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

/**
 * Weekly analytics email for the admins. Called every Monday by the GitHub Actions workflow
 * with "Authorization: Bearer <RECAP_CRON_SECRET>". Body {"test": true} sends a marked copy
 * that doesn't count as the week's recap.
 */
export async function POST(req: NextRequest) {
  if (!cronAuthorized(req.headers.get("authorization"), process.env.RECAP_CRON_SECRET)) {
    return reply({ error: "Not found." }, 404);
  }
  const admin = createAdminClient();
  if (!admin || !mailerConfigured()) return reply({ error: "Recap email is not configured on this server." }, 503);

  let test = false;
  try {
    const body = (await req.json()) as { test?: unknown };
    test = body?.test === true;
  } catch {
    // No body: the normal weekly run
  }

  const outcome = await runWeeklyRecap({
    admin,
    send: sendMail,
    to: process.env.RECAP_TO || DEFAULT_RECAP_TO,
    adminUrl: `${SITE_URL}/admin`,
    test,
  });
  if (outcome.status === "failed") return reply({ status: outcome.status, weekStart: outcome.weekStart, error: outcome.error }, 502);
  return reply({ status: outcome.status, weekStart: outcome.weekStart });
}
