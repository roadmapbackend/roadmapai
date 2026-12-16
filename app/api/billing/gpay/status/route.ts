import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { reconcileOrderWithRazorpay } from "@/lib/billing/razorpay";

const RECONCILE_MIN_INTERVAL_S = 10;

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Please sign in to check payment status." }, { status: 401 });
  }

  const internalOrderId = req.nextUrl.searchParams.get("orderId")?.trim();
  if (!internalOrderId) {
    return NextResponse.json({ error: "Missing orderId parameter." }, { status: 400 });
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Server billing admin client unavailable." }, { status: 503 });
  }

  const { data: order } = await admin
    .from("roadmap_orders")
    .select("id, user_id, razorpay_order_id, razorpay_qr_id, status, tier, token_budget, purpose, roadmap_id, expires_at")
    .eq("id", internalOrderId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!order) {
    return NextResponse.json({ error: "Order not found." }, { status: 404 });
  }

  let status = order.status as string;
  // Ask Razorpay at most once every 10s per order, however often the page checks
  let mayReconcile = true;
  if (status === "created") {
    const { data: claimed, error: claimError } = await admin.rpc("claim_order_reconcile", {
      p_order_id: order.id,
      p_min_seconds: RECONCILE_MIN_INTERVAL_S,
    });
    if (!claimError) mayReconcile = claimed === true;
  }
  if (status === "created" && mayReconcile) {
    status = await reconcileOrderWithRazorpay({
      id: String(order.id),
      razorpay_order_id: String(order.razorpay_order_id),
      razorpay_qr_id: order.razorpay_qr_id ? String(order.razorpay_qr_id) : null,
      status,
    });

    if (status === "created" && order.expires_at && new Date(order.expires_at).getTime() < Date.now()) {
      await admin
        .from("roadmap_orders")
        .update({ status: "expired", updated_at: new Date().toISOString() })
        .eq("id", order.id)
        .eq("status", "created");
      status = "expired";
    }
  }

  return NextResponse.json({
    internalOrderId: order.id,
    status,
    tier: order.tier,
    tokenBudget: order.token_budget,
    purpose: order.purpose,
    roadmapId: order.roadmap_id,
  });
}
