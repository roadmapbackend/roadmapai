import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hmacSignal } from "@/lib/security/signals";
import { ROADMAP_TIERS, type PaidRoadmapTier } from "@/lib/billing/tiers";

export const GPAY_QR_TTL_SECONDS = 300;

export function isRazorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function isRazorpayWebhookConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_WEBHOOK_SECRET);
}

export function checkSameOrigin(req: NextRequest): { ok: true } | { ok: false; error: string } {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host) return { ok: true };
  try {
    const requestOrigin = new URL(origin);
    const publicOrigin = process.env.DAARI_PUBLIC_ORIGIN;
    if (requestOrigin.host !== host && origin !== publicOrigin) {
      return { ok: false, error: "Cross-origin request rejected." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Invalid request origin." };
  }
}

interface RazorpayErrorShape {
  error?: { description?: string; reason?: string };
}

export async function razorpayRequest<T = Record<string, unknown>>(
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>
): Promise<T> {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error("Razorpay Google Pay credentials are not configured on the server yet.");
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: method === "POST" && body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });

  const data = (await res.json().catch(() => ({}))) as T & RazorpayErrorShape;
  if (!res.ok) {
    throw new Error(data.error?.description || `Razorpay request failed with status ${res.status}.`);
  }
  return data;
}

function timingSafeHexEquals(expectedHex: string, receivedHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex.trim().toLowerCase(), "hex");
    const b = Buffer.from(receivedHex.trim().toLowerCase(), "hex");
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function verifyRazorpayPaymentSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string
): boolean {
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret || !razorpayOrderId || !razorpayPaymentId || !signature) return false;
  const expected = createHmac("sha256", keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`, "utf8")
    .digest("hex");
  return timingSafeHexEquals(expected, signature);
}

export function verifyRazorpayWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return timingSafeHexEquals(expected, signatureHeader);
}

interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
}

interface RazorpayQrResponse {
  id: string;
  image_url?: string;
}

interface RazorpayPaymentEntity {
  id: string;
  status?: string;
  method?: string;
  vpa?: string;
  order_id?: string;
}

export async function createGPayOrderAndQr(params: {
  userId: string;
  tier: PaidRoadmapTier;
  purpose: "new_roadmap" | "topup";
  roadmapId?: string | null;
}): Promise<{
  razorpayOrderId: string;
  razorpayQrId: string | null;
  qrImageUrl: string | null;
  amountPaise: number;
  tokenBudget: number;
  expiresAtIso: string;
}> {
  const tierConfig = ROADMAP_TIERS[params.tier];
  const shortReceipt = `dr_${params.userId.replace(/-/g, "").slice(0, 10)}_${Date.now().toString(36)}`;
  const closeByUnix = Math.floor(Date.now() / 1000) + GPAY_QR_TTL_SECONDS;
  const expiresAtIso = new Date(closeByUnix * 1000).toISOString();

  const order = await razorpayRequest<RazorpayOrderResponse>("/orders", "POST", {
    amount: tierConfig.amountPaise,
    currency: "INR",
    receipt: shortReceipt,
    payment_capture: 1,
    notes: {
      user_id: params.userId,
      tier: tierConfig.id,
      purpose: params.purpose,
      ...(params.roadmapId ? { roadmap_id: params.roadmapId } : {}),
    },
  });

  let razorpayQrId: string | null = null;
  let qrImageUrl: string | null = null;
  try {
    const qr = await razorpayRequest<RazorpayQrResponse>("/qr_codes", "POST", {
      type: "upi_qr",
      name: `Daari ${tierConfig.name}`,
      usage: "single_use",
      fixed_amount: true,
      payment_amount: tierConfig.amountPaise,
      description: `Daari ${tierConfig.name} (${tierConfig.tokenBudget.toLocaleString()} tokens)`,
      close_by: closeByUnix,
      notes: {
        user_id: params.userId,
        razorpay_order_id: order.id,
        tier: tierConfig.id,
        purpose: params.purpose,
        ...(params.roadmapId ? { roadmap_id: params.roadmapId } : {}),
      },
    });
    razorpayQrId = qr.id ?? null;
    qrImageUrl = qr.image_url ?? null;
  } catch (err) {
    // Some test/sandbox accounts use Razorpay UPI sheet / intent only; fallback still lets mobile/sheet GPay pay.
    console.warn("[billing/razorpay] Dynamic QR creation skipped:", err instanceof Error ? err.message : err);
  }

  return {
    razorpayOrderId: order.id,
    razorpayQrId,
    qrImageUrl,
    amountPaise: tierConfig.amountPaise,
    tokenBudget: tierConfig.tokenBudget,
    expiresAtIso,
  };
}

export async function markOrderPaidAndRecordRisk(params: {
  internalOrderId?: string;
  razorpayOrderId?: string | null;
  razorpayQrId?: string | null;
  razorpayPaymentId: string;
  payerVpa?: string | null;
}): Promise<{
  ok: boolean;
  order?: {
    id: string;
    user_id: string;
    purpose: "new_roadmap" | "topup";
    tier: PaidRoadmapTier;
    token_budget: number;
    status: string;
    roadmap_id: string | null;
  };
}> {
  const admin = createAdminClient();
  if (!admin) return { ok: false };

  let query = admin
    .from("roadmap_orders")
    .select("id, user_id, purpose, tier, token_budget, status, roadmap_id");

  if (params.internalOrderId) {
    query = query.eq("id", params.internalOrderId);
  } else if (params.razorpayOrderId) {
    query = query.eq("razorpay_order_id", params.razorpayOrderId);
  } else if (params.razorpayQrId) {
    query = query.eq("razorpay_qr_id", params.razorpayQrId);
  } else {
    return { ok: false };
  }

  const { data: order } = await query.maybeSingle();
  if (!order) return { ok: false };

  const payerVpaHash = params.payerVpa
    ? hmacSignal("upi", params.payerVpa.trim().toLowerCase())
    : hmacSignal("rzp_pay", params.razorpayPaymentId);

  if (order.status === "created" || order.status === "expired") {
    const nowIso = new Date().toISOString();
    await admin
      .from("roadmap_orders")
      .update({
        status: "paid",
        razorpay_payment_id: params.razorpayPaymentId,
        payer_vpa_hash: payerVpaHash,
        paid_at: nowIso,
        updated_at: nowIso,
      })
      .eq("id", order.id)
      .in("status", ["created", "expired"]);

    // Store privacy-preserving VPA HMAC for Sybil defense
    const { data: priorVpas } = await admin
      .from("security_risk_profiles")
      .select("user_id")
      .eq("payment_fp_hash", payerVpaHash)
      .neq("user_id", order.user_id)
      .limit(2);

    const { data: riskRow } = await admin
      .from("security_risk_profiles")
      .select("risk_reasons")
      .eq("user_id", order.user_id)
      .maybeSingle();

    const reasons = Array.isArray(riskRow?.risk_reasons) ? (riskRow.risk_reasons as string[]) : [];
    const nextReasons =
      priorVpas && priorVpas.length > 0 && !reasons.includes("shared_payment_fingerprint")
        ? [...reasons, "shared_payment_fingerprint"]
        : reasons;

    await admin.from("security_risk_profiles").upsert(
      {
        user_id: order.user_id,
        payment_fp_hash: payerVpaHash,
        risk_reasons: nextReasons,
        updated_at: nowIso,
      },
      { onConflict: "user_id" }
    );

    if (order.purpose === "topup" && order.roadmap_id) {
      await admin.rpc("apply_paid_topup_order", { p_order_id: order.id });
    }
  }

  const { data: refreshed } = await admin
    .from("roadmap_orders")
    .select("id, user_id, purpose, tier, token_budget, status, roadmap_id")
    .eq("id", order.id)
    .maybeSingle();

  return {
    ok: true,
    order: (refreshed ?? order) as {
      id: string;
      user_id: string;
      purpose: "new_roadmap" | "topup";
      tier: PaidRoadmapTier;
      token_budget: number;
      status: string;
      roadmap_id: string | null;
    },
  };
}

export async function reconcileOrderWithRazorpay(order: {
  id: string;
  razorpay_order_id: string;
  razorpay_qr_id: string | null;
  status: string;
}): Promise<string> {
  if (order.status === "paid" || order.status === "consumed" || !isRazorpayConfigured()) {
    return order.status;
  }

  try {
    const orderPayments = await razorpayRequest<{ items?: RazorpayPaymentEntity[] }>(
      `/orders/${encodeURIComponent(order.razorpay_order_id)}/payments`,
      "GET"
    );
    const captured = orderPayments.items?.find((p) => p.status === "captured");
    if (captured) {
      await markOrderPaidAndRecordRisk({
        internalOrderId: order.id,
        razorpayOrderId: order.razorpay_order_id,
        razorpayPaymentId: captured.id,
        payerVpa: captured.vpa ?? null,
      });
      return "paid";
    }

    if (order.razorpay_qr_id) {
      const qrPayments = await razorpayRequest<{ items?: RazorpayPaymentEntity[] }>(
        `/qr_codes/${encodeURIComponent(order.razorpay_qr_id)}/payments`,
        "GET"
      );
      const qrCaptured = qrPayments.items?.find((p) => p.status === "captured");
      if (qrCaptured) {
        await markOrderPaidAndRecordRisk({
          internalOrderId: order.id,
          razorpayQrId: order.razorpay_qr_id,
          razorpayPaymentId: qrCaptured.id,
          payerVpa: qrCaptured.vpa ?? null,
        });
        return "paid";
      }
    }
  } catch (err) {
    console.warn("[billing/razorpay] Order reconciliation notice:", err instanceof Error ? err.message : err);
  }

  return order.status;
}
