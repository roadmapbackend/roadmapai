import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  checkSameOrigin,
  markOrderPaidAndRecordRisk,
  razorpayRequest,
  verifyRazorpayPaymentSignature,
} from "@/lib/billing/razorpay";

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
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: {
    internalOrderId?: string;
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const rzpOrderId = typeof body.razorpay_order_id === "string" ? body.razorpay_order_id.trim() : "";
  const rzpPaymentId = typeof body.razorpay_payment_id === "string" ? body.razorpay_payment_id.trim() : "";
  const rzpSignature = typeof body.razorpay_signature === "string" ? body.razorpay_signature.trim() : "";

  if (!rzpOrderId || !rzpPaymentId || !rzpSignature) {
    return NextResponse.json({ error: "Missing Razorpay payment confirmation fields." }, { status: 400 });
  }

  if (!verifyRazorpayPaymentSignature(rzpOrderId, rzpPaymentId, rzpSignature)) {
    return NextResponse.json({ error: "Invalid Razorpay payment signature." }, { status: 400 });
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Server billing admin client unavailable." }, { status: 503 });
  }

  const { data: ownedOrder } = await admin
    .from("roadmap_orders")
    .select("id, user_id")
    .eq("razorpay_order_id", rzpOrderId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!ownedOrder) {
    return NextResponse.json({ error: "Order does not belong to this account." }, { status: 403 });
  }

  let payerVpa: string | null = null;
  try {
    const payment = await razorpayRequest<{ vpa?: string; method?: string }>(
      `/payments/${encodeURIComponent(rzpPaymentId)}`,
      "GET"
    );
    payerVpa = payment.vpa ?? null;
  } catch {
    // Non-fatal: payment is still verified by HMAC signature
  }

  const res = await markOrderPaidAndRecordRisk({
    internalOrderId: String(ownedOrder.id),
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    payerVpa,
  });

  if (!res.ok || !res.order) {
    return NextResponse.json({ error: "Could not mark order as paid." }, { status: 500 });
  }

  return NextResponse.json({
    verified: true,
    internalOrderId: res.order.id,
    status: res.order.status,
    tier: res.order.tier,
    tokenBudget: res.order.token_budget,
  });
}
