import { NextRequest, NextResponse } from "next/server";
import { checkSameOrigin } from "@/lib/billing/razorpay";
import { checkAndRecordVelocity } from "@/lib/security/rate-limit";
import { extractClientIp, hmacSignal } from "@/lib/security/signals";
import { SITE_CONFIG } from "@/lib/site-config";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_TOPICS = new Set([
  "general",
  "billing_refund",
  "privacy_data",
  "technical",
  "other",
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ContactPayload {
  name?: unknown;
  email?: unknown;
  topic?: unknown;
  subject?: unknown;
  message?: unknown;
  website?: unknown;
}

function cleanString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

export async function POST(req: NextRequest) {
  const originCheck = checkSameOrigin(req);
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.error }, { status: 403 });
  }

  let body: ContactPayload;
  try {
    body = (await req.json()) as ContactPayload;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  // Honeypot check to silently reject automated spam submissions
  if (typeof body.website === "string" && body.website.trim().length > 0) {
    return NextResponse.json({ ok: true, referenceId: "received" }, { status: 201 });
  }

  const name = cleanString(body.name, 100);
  const email = cleanString(body.email, 254).toLowerCase();
  const topic = cleanString(body.topic, 32) || "general";
  const subject = cleanString(body.subject, 160);
  const message = cleanString(body.message, 3000);

  if (name.length < 2) {
    return NextResponse.json({ error: "Please enter your name (at least 2 characters)." }, { status: 400 });
  }
  if (!EMAIL_REGEX.test(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }
  if (!ALLOWED_TOPICS.has(topic)) {
    return NextResponse.json({ error: "Please choose a valid inquiry topic." }, { status: 400 });
  }
  if (subject.length < 3) {
    return NextResponse.json({ error: "Please enter a brief subject (at least 3 characters)." }, { status: 400 });
  }
  if (message.length < 10) {
    return NextResponse.json({ error: "Please include at least 10 characters in your message." }, { status: 400 });
  }

  const ipHash = hmacSignal("ip", extractClientIp(req.headers));
  const velocity = await checkAndRecordVelocity({
    eventType: "contact",
    ipHash,
    limit: 5,
    windowMs: 15 * 60 * 1000,
    recordHit: true,
  });

  if (!velocity.allowed) {
    return NextResponse.json(
      { error: `Too many contact requests. Please wait ${velocity.retryAfterSeconds}s or email ${SITE_CONFIG.supportEmail}.` },
      { status: 429, headers: { "Retry-After": String(velocity.retryAfterSeconds) } }
    );
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        error: `Direct form storage is not configured on this server yet. Please email ${SITE_CONFIG.supportEmail} directly.`,
      },
      { status: 503 }
    );
  }

  let userId: string | null = null;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    userId = user?.id ?? null;
  } catch {
    // Anonymous contact submissions are allowed
  }

  const { data, error } = await admin
    .from("contact_inquiries")
    .insert({
      user_id: userId,
      name,
      email,
      topic,
      subject,
      message,
      ip_hash: ipHash,
    })
    .select("id")
    .single();

  if (error || !data?.id) {
    return NextResponse.json(
      { error: `Could not save your inquiry right now. Please email ${SITE_CONFIG.supportEmail}.` },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      referenceId: String(data.id).slice(0, 8).toUpperCase(),
    },
    { status: 201 }
  );
}
