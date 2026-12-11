import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAndRecordVelocity } from "@/lib/security/rate-limit";
import { extractClientIp, hmacSignal } from "@/lib/security/signals";
import { isPaidRoadmapTier, ROADMAP_TIERS } from "@/lib/billing/tiers";
import { checkSameOrigin, createGPayOrderAndQr, isRazorpayConfigured } from "@/lib/billing/razorpay";

export async function POST(req: NextRequest) {
  const originCheck = checkSameOrigin(req);
  if (!originCheck.ok) {
    return NextResponse.json({ error: originCheck.error }, { status: 403 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Please sign in to pay with Google Pay." }, { status: 401 });
  }

  const ipHash = hmacSignal("ip", extractClientIp(req.headers));
  const velocity = await checkAndRecordVelocity({
    eventType: "billing_checkout",
    userId: user.id,
    ipHash,
    limit: 10,
    windowMs: 15 * 60 * 1000,
    recordHit: true,
  });

  if (!velocity.allowed) {
    return NextResponse.json(
      { error: `Too many Google Pay checkout requests. Please wait ${velocity.retryAfterSeconds}s.` },
      { status: 429, headers: { "Retry-After": String(velocity.retryAfterSeconds) } }
    );
  }

  if (!isRazorpayConfigured()) {
    return NextResponse.json(
      {
        error:
          "Google Pay checkout is not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env.local.",
        razorpayConfigured: false,
      },
      { status: 503 }
    );
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        error: "SUPABASE_SERVICE_ROLE_KEY is required on the server to verify and record Google Pay orders.",
      },
      { status: 503 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const tier = body.tier;
  const purpose = body.purpose === "topup" ? "topup" : "new_roadmap";
  const roadmapId = typeof body.roadmapId === "string" ? body.roadmapId.trim() : null;

  if (!isPaidRoadmapTier(tier)) {
    return NextResponse.json({ error: "Select a valid roadmap tier (sprint, mastery, or deep)." }, { status: 400 });
  }

  if (purpose === "topup") {
    if (!roadmapId) {
      return NextResponse.json({ error: "roadmapId is required for a roadmap top-up." }, { status: 400 });
    }
    const { data: ownedRoadmap } = await admin
      .from("roadmaps")
      .select("id")
      .eq("id", roadmapId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (!ownedRoadmap) {
      return NextResponse.json({ error: "Target roadmap not found for your account." }, { status: 404 });
    }
  }

  try {
    const rzp = await createGPayOrderAndQr({
      userId: user.id,
      tier,
      purpose,
      roadmapId,
    });

    const { data: savedOrder, error: insertErr } = await admin
      .from("roadmap_orders")
      .insert({
        user_id: user.id,
        roadmap_id: purpose === "topup" ? roadmapId : null,
        purpose,
        tier,
        token_budget: rzp.tokenBudget,
        amount_paise: rzp.amountPaise,
        currency: "INR",
        razorpay_order_id: rzp.razorpayOrderId,
        razorpay_qr_id: rzp.razorpayQrId,
        qr_image_url: rzp.qrImageUrl,
        status: "created",
        expires_at: rzp.expiresAtIso,
      })
      .select("id")
      .single();

    if (insertErr || !savedOrder) {
      return NextResponse.json(
        {
          error:
            insertErr?.message ||
            "Could not save order ledger. Ensure 20261201180000_gpay_roadmap_orders.sql has been applied.",
        },
        { status: 500 }
      );
    }

    const tierCfg = ROADMAP_TIERS[tier];
    return NextResponse.json({
      internalOrderId: savedOrder.id,
      razorpayOrderId: rzp.razorpayOrderId,
      razorpayQrId: rzp.razorpayQrId,
      qrImageUrl: rzp.qrImageUrl,
      keyId: process.env.RAZORPAY_KEY_ID,
      amountPaise: rzp.amountPaise,
      displayPrice: tierCfg.displayPrice,
      tokenBudget: rzp.tokenBudget,
      tier: tierCfg.id,
      tierName: tierCfg.name,
      purpose,
      expiresAt: rzp.expiresAtIso,
      prefillEmail: user.email ?? undefined,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Could not initialize Google Pay order.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
