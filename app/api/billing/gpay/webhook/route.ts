import { NextRequest, NextResponse } from "next/server";
import {
  isRazorpayWebhookConfigured,
  markOrderPaidAndRecordRisk,
  verifyRazorpayWebhookSignature,
} from "@/lib/billing/razorpay";

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string | null;
        vpa?: string | null;
        notes?: { razorpay_order_id?: string };
      };
    };
    qr_code?: {
      entity?: {
        id?: string;
        notes?: { razorpay_order_id?: string };
      };
    };
  };
}

export async function POST(req: NextRequest) {
  if (!isRazorpayWebhookConfigured()) {
    return NextResponse.json({ error: "RAZORPAY_WEBHOOK_SECRET is not configured." }, { status: 503 });
  }

  const sig = req.headers.get("x-razorpay-signature");
  if (!sig) {
    return NextResponse.json({ error: "Missing x-razorpay-signature header." }, { status: 400 });
  }

  const rawBody = await req.text();
  if (!verifyRazorpayWebhookSignature(rawBody, sig)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
  }

  let data: RazorpayWebhookPayload;
  try {
    data = JSON.parse(rawBody) as RazorpayWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid webhook JSON." }, { status: 400 });
  }

  const event = data.event || "";
  if (event === "payment.captured" || event === "qr_code.credited") {
    const paymentEntity = data.payload?.payment?.entity;
    const qrEntity = data.payload?.qr_code?.entity;

    const paymentId = paymentEntity?.id;
    const orderId =
      paymentEntity?.order_id ||
      paymentEntity?.notes?.razorpay_order_id ||
      qrEntity?.notes?.razorpay_order_id ||
      null;
    const qrId = qrEntity?.id ?? null;

    if (paymentId && (orderId || qrId)) {
      await markOrderPaidAndRecordRisk({
        razorpayOrderId: orderId,
        razorpayQrId: qrId,
        razorpayPaymentId: paymentId,
        payerVpa: paymentEntity?.vpa ?? null,
      });
    }
  }

  return NextResponse.json({ received: true });
}
