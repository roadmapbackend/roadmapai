import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { checkAndRecordVelocity } from "@/lib/security/rate-limit";
import { assessSignupRisk, persistRiskAssessment } from "@/lib/security/risk-engine";
import { canonicalizeEmail, extractClientIp, hmacSignal } from "@/lib/security/signals";

export async function POST(req: NextRequest) {
  // Enforce same-origin when Origin header is present
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== host) {
        return NextResponse.json({ error: "Cross-origin signup rejected." }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ error: "Invalid origin." }, { status: 403 });
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // Honeypot & inhuman-speed bot check
  const honeypot = typeof body.website === "string" ? body.website.trim() : "";
  const elapsedMs = typeof body.elapsedMs === "number" ? body.elapsedMs : 1500;
  if (honeypot.length > 0 || elapsedMs < 350) {
    return NextResponse.json({ error: "Unable to create account right now. Please try again." }, { status: 403 });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const fullName = typeof body.fullName === "string" ? body.fullName.trim().slice(0, 120) : "";
  const emailRedirectTo = typeof body.emailRedirectTo === "string" ? body.emailRedirectTo : undefined;
  const deviceFingerprint = typeof body.deviceFingerprint === "string" ? body.deviceFingerprint.slice(0, 128) : "";

  if (!email || !password || password.length < 6) {
    return NextResponse.json({ error: "Enter a valid email and a password of at least 6 characters." }, { status: 400 });
  }

  const clientIp = extractClientIp(req.headers);
  const ipHash = hmacSignal("ip", clientIp);

  // Strict sliding-window velocity limit per IP on signup attempts
  const ipLimit = await checkAndRecordVelocity({
    eventType: "signup",
    ipHash,
    deviceHash: deviceFingerprint ? hmacSignal("device", deviceFingerprint) : null,
    limit: 5,
    windowMs: 15 * 60 * 1000,
    recordHit: true,
  });

  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: `Too many signup attempts. Try again in ${ipLimit.retryAfterSeconds}s.` },
      { status: 429, headers: { "Retry-After": String(ipLimit.retryAfterSeconds) } }
    );
  }

  const emailInfo = canonicalizeEmail(email);
  const assessment = await assessSignupRisk({
    email,
    clientIp,
    deviceFingerprint: deviceFingerprint || null,
  });

  // Reject disposable email signups outright when combined risk is elevated
  if (emailInfo.isDisposable && assessment.score >= 31) {
    return NextResponse.json(
      { error: "Please use a permanent personal or work email address to create an account." },
      { status: 403 }
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName },
      emailRedirectTo,
    },
  });

  if (error) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
  }

  // Supabase returns empty identities when email already exists
  if (data.user?.identities?.length === 0) {
    return NextResponse.json({ code: "user_already_exists", error: "An account with this email already exists." }, { status: 409 });
  }

  if (data.user?.id) {
    await persistRiskAssessment({
      userId: data.user.id,
      assessment,
      emailVerified: Boolean(data.user.email_confirmed_at),
    });
  }

  return NextResponse.json({
    checkInbox: !data.session,
    riskBand: assessment.band,
    hasSession: Boolean(data.session),
  });
}
