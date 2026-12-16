"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ArrowRight, Check, Clock, Loader2, ShieldCheck } from "@/components/ui/icons";
import {
  ORDERED_PAID_TIERS,
  type PaidRoadmapTier,
} from "@/lib/billing/tiers";
import { paymentPollDelayMs } from "@/lib/billing/poll";

interface CreatedOrderState {
  internalOrderId: string;
  razorpayOrderId: string;
  razorpayQrId: string | null;
  qrImageUrl: string | null;
  keyId: string;
  amountPaise: number;
  displayPrice: string;
  tokenBudget: number;
  tier: PaidRoadmapTier;
  tierName: string;
  expiresAt: string;
  prefillEmail?: string;
}

interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: { email?: string };
  config?: Record<string, unknown>;
  theme?: { color?: string };
  handler: (response: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void | Promise<void>;
  modal?: { ondismiss?: () => void };
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayCheckoutOptions) => { open: () => void };
  }
}

const numberFmt = new Intl.NumberFormat();

function GooglePayBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-semibold text-foreground shadow-2xs">
      <svg viewBox="0 0 24 24" className="size-3.5 shrink-0" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
        />
        <path
          fill="#EA4335"
          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        />
      </svg>
      <span>Google Pay</span>
    </span>
  );
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener("error", () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export interface GPayCheckoutSheetProps {
  purpose: "new_roadmap" | "topup";
  roadmapId?: string | null;
  defaultTier?: PaidRoadmapTier;
  subjectLabel?: string;
  onPaid: (result: { internalOrderId: string; tier: PaidRoadmapTier; tokenBudget: number }) => void;
  onCancel?: () => void;
}

export function GPayCheckoutSheet({
  purpose,
  roadmapId,
  defaultTier = "mastery",
  subjectLabel,
  onPaid,
  onCancel,
}: GPayCheckoutSheetProps) {
  const [selectedTier, setSelectedTier] = useState<PaidRoadmapTier>(defaultTier);
  const [order, setOrder] = useState<CreatedOrderState | null>(null);
  const [orderStatus, setOrderStatus] = useState<"idle" | "creating" | "awaiting" | "verifying" | "expired" | "paid">("idle");
  const [secondsLeft, setSecondsLeft] = useState<number>(300);
  const [error, setError] = useState<string | null>(null);

  const createOrder = useCallback(async () => {
    setError(null);
    setOrderStatus("creating");
    try {
      const res = await fetch("/api/billing/gpay/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: selectedTier,
          purpose,
          roadmapId: purpose === "topup" ? roadmapId : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<CreatedOrderState> & { error?: string };
      if (!res.ok || !data.internalOrderId || !data.razorpayOrderId || !data.keyId) {
        setError(data.error || "Unable to create Google Pay order right now.");
        setOrderStatus("idle");
        return;
      }

      const created = data as CreatedOrderState;
      setOrder(created);
      const diff = Math.max(0, Math.floor((new Date(created.expiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
      setOrderStatus("awaiting");
    } catch {
      setError("Network error while creating Google Pay order.");
      setOrderStatus("idle");
    }
  }, [purpose, roadmapId, selectedTier]);

  // Live countdown timer while waiting on QR scan or GPay confirmation
  useEffect(() => {
    if (!order || orderStatus !== "awaiting") return;
    const interval = window.setInterval(() => {
      const diff = Math.max(0, Math.floor((new Date(order.expiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
      if (diff <= 0) {
        setOrderStatus("expired");
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [order, orderStatus]);

  // Checks the payment while the QR is open: often at first, then less often, never in a hidden tab.
  // The Razorpay webhook marks the order paid; this only notices it (and reconciles as a backup).
  useEffect(() => {
    if (!order || orderStatus !== "awaiting") return;
    let active = true;
    let timer: number | undefined;
    const openedAt = Date.now();
    const poll = async () => {
      try {
        const res = await fetch(`/api/billing/gpay/status?orderId=${encodeURIComponent(order.internalOrderId)}`, {
          cache: "no-store",
        });
        if (!res.ok || !active) return;
        const data = (await res.json().catch(() => ({}))) as { status?: string; tier?: PaidRoadmapTier; tokenBudget?: number };
        if (data.status === "paid" || data.status === "consumed") {
          setOrderStatus("paid");
          onPaid({
            internalOrderId: order.internalOrderId,
            tier: data.tier || order.tier,
            tokenBudget: data.tokenBudget || order.tokenBudget,
          });
        } else if (data.status === "expired") {
          setOrderStatus("expired");
        }
      } catch {
        // retry on next tick
      }
    };

    const schedule = () => {
      if (!active) return;
      if (document.visibilityState === "hidden") return; // resumes on visibilitychange
      if (new Date(order.expiresAt).getTime() <= Date.now()) return;
      timer = window.setTimeout(async () => {
        await poll();
        schedule();
      }, paymentPollDelayMs(Date.now() - openedAt));
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible" && active) {
        // Back on the tab: check right away, then continue the schedule
        void poll().then(schedule);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [order, orderStatus, onPaid]);

  const openGPaySheet = async () => {
    if (!order) return;
    setError(null);
    const loaded = await loadRazorpayScript();
    if (!loaded || !window.Razorpay) {
      setError("Could not load Google Pay checkout script. Scan the QR code directly or check your network.");
      return;
    }

    const isTestKey = order.keyId.startsWith("rzp_test_");

    const rzp = new window.Razorpay({
      key: order.keyId,
      amount: order.amountPaise,
      currency: "INR",
      name: "Daari",
      description: `${order.tierName} Roadmap (${numberFmt.format(order.tokenBudget)} tokens)`,
      order_id: order.razorpayOrderId,
      prefill: order.prefillEmail ? { email: order.prefillEmail } : undefined,
      // In Live Mode lock exclusively to Google Pay; in Test Mode allow UPI simulator (success@razorpay) on desktop
      config: {
        display: {
          blocks: {
            gpay: {
              name: isTestKey ? "Test UPI / Google Pay" : "Pay using Google Pay",
              instruments: isTestKey ? [{ method: "upi" }] : [{ method: "upi", apps: ["google_pay"] }],
            },
          },
          sequence: ["block.gpay"],
          preferences: { show_default_blocks: false },
        },
      },
      theme: { color: "#f97316" },
      handler: async (response) => {
        setOrderStatus("verifying");
        try {
          const verifyRes = await fetch("/api/billing/gpay/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              internalOrderId: order.internalOrderId,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            }),
          });
          const verifyData = (await verifyRes.json().catch(() => ({}))) as {
            verified?: boolean;
            error?: string;
            tier?: PaidRoadmapTier;
            tokenBudget?: number;
          };
          if (!verifyRes.ok || !verifyData.verified) {
            setError(verifyData.error || "Could not verify Google Pay payment signature.");
            setOrderStatus("awaiting");
            return;
          }
          setOrderStatus("paid");
          onPaid({
            internalOrderId: order.internalOrderId,
            tier: verifyData.tier || order.tier,
            tokenBudget: verifyData.tokenBudget || order.tokenBudget,
          });
        } catch {
          setError("Network error while verifying Google Pay payment.");
          setOrderStatus("awaiting");
        }
      },
    });
    rzp.open();
  };

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-2.5">
        <div>
          <p className="text-xs font-mono uppercase tracking-wider text-muted-foreground">
            {purpose === "topup" ? "Top up roadmap budget" : "One-time roadmap unlock"}
          </p>
          {subjectLabel && <p className="text-sm font-semibold text-foreground">{subjectLabel}</p>}
        </div>
        <GooglePayBadge />
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {!order || orderStatus === "idle" ? (
        <>
          <div role="radiogroup" aria-label="Roadmap token tier" className="grid gap-2.5">
            {ORDERED_PAID_TIERS.map((tier) => {
              const active = selectedTier === tier.id;
              const isRec = defaultTier === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setSelectedTier(tier.id)}
                  className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                    active
                      ? "border-orange-500 bg-orange-500/[0.06] ring-1 ring-orange-500/40"
                      : "border-border bg-card/60 hover:border-foreground/30"
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-foreground">{tier.name}</span>
                      <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-[11px] font-mono text-foreground">
                        {numberFmt.format(tier.tokenBudget)} tokens
                      </span>
                      {isRec && (
                        <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[10px] font-semibold text-orange-600 dark:text-orange-400">
                          Recommended
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {tier.recommendedDays} · {tier.description}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className="text-base font-bold text-foreground">{tier.displayPrice}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                Back
              </Button>
            )}
            <Button
              type="button"
              variant="orange"
              onClick={createOrder}
              disabled={orderStatus === "creating"}
              className="gap-2"
            >
              {orderStatus === "creating" ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Preparing Google Pay...
                </>
              ) : (
                <>
                  <span>Pay with Google Pay</span>
                  <ArrowRight className="size-4" />
                </>
              )}
            </Button>
          </div>
        </>
      ) : orderStatus === "paid" ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-6 text-center"
        >
          <div className="flex size-10 items-center justify-center rounded-full bg-emerald-500 text-white">
            <Check className="size-5" />
          </div>
          <p className="text-sm font-bold text-foreground">Google Pay confirmed</p>
          <p className="text-xs text-muted-foreground">
            {numberFmt.format(order.tokenBudget)} tokens unlocked for this roadmap.
          </p>
        </div>
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-card/70 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs text-muted-foreground">
                {order.tierName} · {numberFmt.format(order.tokenBudget)} tokens
              </p>
              <p className="text-xl font-bold text-foreground">{order.displayPrice}</p>
            </div>
            <div className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 font-mono text-xs text-foreground">
              <Clock className="size-3.5 text-orange-500" />
              <span>{orderStatus === "expired" ? "Expired" : `${mm}:${ss}`}</span>
            </div>
          </div>

          {orderStatus === "expired" ? (
            <div className="space-y-3 py-3 text-center">
              <p className="text-xs text-muted-foreground">This Google Pay QR expired. Generate a fresh one.</p>
              <Button type="button" variant="orange" onClick={createOrder} size="sm">
                Generate new Google Pay QR
              </Button>
            </div>
          ) : (
            <>
              {order.qrImageUrl && (
                <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-background/60 p-4 text-center">
                  <div className="rounded-xl bg-white p-2.5 shadow-xs">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={order.qrImageUrl}
                      alt={`Google Pay QR code for ${order.displayPrice}`}
                      className="size-44 object-contain"
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-foreground">Scan with Google Pay on your phone</p>
                    <p className="text-[11px] text-muted-foreground">
                      Status checks automatically every 2.5s — no page reload needed.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="orange"
                  onClick={openGPaySheet}
                  disabled={orderStatus === "verifying"}
                  className="w-full gap-2"
                >
                  {orderStatus === "verifying" ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Verifying payment...
                    </>
                  ) : (
                    <>
                      <span>{order.qrImageUrl ? "Or open Google Pay directly" : "Pay with Google Pay"}</span>
                      <ArrowRight className="size-4" />
                    </>
                  )}
                </Button>

                {order.keyId.startsWith("rzp_test_") && (
                  <p className="rounded-lg bg-muted/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                    Razorpay Test Mode: click above, pick UPI, and enter{" "}
                    <code className="font-mono text-foreground">success@razorpay</code> to simulate payment without real funds or a webhook.
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Loader2 className="size-3 animate-spin text-orange-500" />
                    <span>Waiting for Google Pay approval...</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOrder(null);
                      setOrderStatus("idle");
                    }}
                    className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground cursor-pointer"
                  >
                    Change tier
                  </button>
                </div>
              </div>
            </>
          )}

          <div className="flex items-center justify-center gap-1.5 border-t border-border/60 pt-2.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="size-3.5 text-emerald-500" />
            <span>UPI secured via Razorpay · Google Pay only</span>
          </div>
        </div>
      )}
    </div>
  );
}
