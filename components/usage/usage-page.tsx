"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { GPayCheckoutSheet } from "@/components/billing/gpay-checkout-sheet";
import { UnlockModesSection } from "@/components/billing/unlock-modes-section";
import { startPath } from "@/components/create-roadmap-dialog";
import { ORDERED_PAID_TIERS, ROADMAP_TIERS, type PaidRoadmapTier } from "@/lib/billing/tiers";
import { PathStop } from "@/components/path";
import { Button } from "@/components/ui/button";
import { Check, Loader2, ShieldCheck } from "@/components/ui/icons";

const number = new Intl.NumberFormat();
const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

interface RoadmapBudgetRow {
  id: string;
  title: string;
  domain_context: string;
  total_days: number;
  tier: string;
  token_budget: number;
  tokens_used: number;
  is_free_trial: boolean;
  created_at: string;
}

interface OrderRow {
  id: string;
  roadmap_id: string | null;
  purpose: string;
  tier: string;
  token_budget: number;
  amount_paise: number;
  status: string;
  paid_at: string | null;
  created_at: string;
}

interface BillingOverview {
  billingExempt?: boolean;
  freeRoadmapAvailable: boolean;
  freeRoadmapTokens: number;
  riskRestricted: boolean;
  emailVerified: boolean;
  razorpayConfigured: boolean;
  roadmaps: RoadmapBudgetRow[];
  orders: OrderRow[];
  unusedPaidOrder?: OrderRow | null;
}

const TIER_LABELS: Record<string, string> = {
  free_trial: "First roadmap (Free)",
  sprint: "Sprint tier",
  mastery: "Mastery tier",
  deep: "Deep Dive tier",
};

export function UsagePage() {
  const router = useRouter();
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [topupTarget, setTopupTarget] = useState<RoadmapBudgetRow | null>(null);
  const [buyTier, setBuyTier] = useState<PaidRoadmapTier | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await createClient().auth.getUser();
      if (!data.user) {
        router.push(`/login?redirectedFrom=${encodeURIComponent("/billing")}`);
        return;
      }
      const res = await fetch("/api/billing/status", { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to fetch billing status");
      const json = (await res.json()) as BillingOverview;
      setOverview(json);
      setFailed(false);
    } catch (err) {
      console.warn("Billing overview could not be loaded:", err);
      setFailed(true);
    }
  }, [router]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void load();
    });
    window.addEventListener("roadmap-tokens-updated", load);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("roadmap-tokens-updated", load);
    };
  }, [load]);

  // Auto-open top-up sheet if redirected from QuotaExhaustedModal (?topup=<roadmapId>)
  useEffect(() => {
    if (!overview) return;
    const params = new URLSearchParams(window.location.search);
    const targetId = params.get("topup");
    if (targetId) {
      const match = overview.roadmaps.find((r) => r.id === targetId);
      if (match) {
        const timer = window.setTimeout(() => setTopupTarget(match), 0);
        window.history.replaceState({}, "", "/billing");
        return () => window.clearTimeout(timer);
      }
    }
  }, [overview]);

  // Opened from a locked mode in the Start dialog (?unlock=modes): expand the unlock panel and bring it into view
  useEffect(() => {
    if (!overview) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("unlock") !== "modes") return;
    window.history.replaceState({}, "", "/billing");
    const timer = window.setTimeout(() => {
      setUnlockOpen(true);
      document.getElementById("unlock-modes")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [overview]);

  // Same request from the Start dialog while already on this page
  useEffect(() => {
    const openUnlock = () => {
      setUnlockOpen(true);
      document.getElementById("unlock-modes")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener("open-unlock-modes", openUnlock);
    return () => window.removeEventListener("open-unlock-modes", openUnlock);
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground font-sans overflow-x-clip transition-colors duration-200">
      <main className="mx-auto max-w-4xl px-6 pb-24 pt-44 sm:px-10 sm:pt-48">
        <h1 className="mb-10 text-5xl font-black tracking-[-0.03em] sm:text-6xl">Roadmaps &amp; GPay</h1>

        {banner && (
          <div
            role="status"
            aria-live="polite"
            className="mb-10 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
          >
            {banner}
          </div>
        )}

        {failed ? (
          <p className="text-lg text-muted-foreground">
            Your roadmap billing info could not be loaded.{" "}
            <button type="button" onClick={load} className="font-semibold text-foreground underline underline-offset-4 cursor-pointer">
              Try again
            </button>
          </p>
        ) : !overview ? (
          <p className="flex items-center gap-2.5 text-lg text-muted-foreground">
            <Loader2 className="size-5 animate-spin text-orange-500" />
            Loading your roadmaps
          </p>
        ) : (
          <>
            <UnlockModesSection
              open={unlockOpen}
              onOpenChange={setUnlockOpen}
              billingExempt={overview.billingExempt === true}
              unusedPaidTier={(overview.unusedPaidOrder?.tier as PaidRoadmapTier | undefined) ?? null}
              onPaid={(paid) => {
                setBanner(
                  `Payment confirmed — your ${ROADMAP_TIERS[paid.tier]?.name || paid.tier} pass (${number.format(paid.tokenBudget)} tokens) unlocks syllabus & materials modes. Press Start and choose one under "Plan from".`
                );
                window.dispatchEvent(new CustomEvent("roadmap-tokens-updated"));
                void load();
              }}
            />

            <PathStop title="First roadmap & tiers">
              <div className="mb-6 rounded-2xl border border-border bg-card/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      {overview.billingExempt
                        ? "Test account: no roadmap limit and no payment"
                        : overview.freeRoadmapAvailable
                        ? `Your first roadmap is free (${number.format(overview.freeRoadmapTokens)} tokens)`
                        : overview.riskRestricted
                        ? "Free starter roadmap is restricted on this account"
                        : "Free first roadmap already claimed"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {overview.freeRoadmapAvailable
                        ? "Start a path anytime — additional roadmaps unlock via a one-time Google Pay payment."
                        : "Pay once per additional roadmap (or top up an existing one) strictly via Google Pay (UPI)."}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      overview.freeRoadmapAvailable
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-foreground/10 text-muted-foreground"
                    }`}
                  >
                    {overview.freeRoadmapAvailable ? "1 Free Ready" : "Pay-per-roadmap"}
                  </span>
                </div>
              </div>

              {overview.unusedPaidOrder && (
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      Paid {ROADMAP_TIERS[overview.unusedPaidOrder.tier as PaidRoadmapTier]?.name || overview.unusedPaidOrder.tier} roadmap pass ready (
                      {number.format(overview.unusedPaidOrder.token_budget)} tokens)
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Start your next roadmap now — no extra payment needed at checkout.
                    </p>
                  </div>
                  <Button type="button" variant="orange" size="sm" onClick={() => startPath()}>
                    Start roadmap now
                  </Button>
                </div>
              )}

              {buyTier && (
                <div className="mb-6 rounded-2xl border border-orange-500/45 bg-card p-5 shadow-sm">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-foreground">Buy a roadmap tier via Google Pay</p>
                    <button
                      type="button"
                      onClick={() => setBuyTier(null)}
                      className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <GPayCheckoutSheet
                    key={buyTier}
                    purpose="new_roadmap"
                    defaultTier={buyTier}
                    subjectLabel="New roadmap unlock pass"
                    onCancel={() => setBuyTier(null)}
                    onPaid={(paid) => {
                      setBanner(
                        `Payment confirmed — ${ROADMAP_TIERS[paid.tier]?.name || paid.tier} pass (${number.format(paid.tokenBudget)} tokens) is ready. Click Start to build your roadmap.`
                      );
                      setBuyTier(null);
                      window.dispatchEvent(new CustomEvent("roadmap-tokens-updated"));
                      void load();
                    }}
                  />
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-3">
                {ORDERED_PAID_TIERS.map((tier) => (
                  <div
                    key={tier.id}
                    className={`flex flex-col justify-between rounded-2xl border p-4 ${
                      tier.id === "mastery" ? "border-orange-500/45 bg-orange-500/[0.04]" : "border-border bg-card/60"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono uppercase tracking-wider text-muted-foreground">{tier.name}</span>
                        {tier.badge && (
                          <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[10px] font-semibold text-orange-600 dark:text-orange-400">
                            {tier.badge}
                          </span>
                        )}
                      </div>
                      <p className="mt-2 text-2xl font-bold text-foreground">{tier.displayPrice}</p>
                      <p className="text-xs font-mono text-foreground/80">
                        {number.format(tier.tokenBudget)} tokens · {tier.recommendedDays}
                      </p>
                      <p className="mt-2 text-xs text-muted-foreground">{tier.description}</p>
                    </div>
                    <Button
                      type="button"
                      variant={tier.id === "mastery" ? "orange" : "outline"}
                      size="sm"
                      onClick={() => {
                        setTopupTarget(null);
                        setBuyTier(tier.id);
                      }}
                      className="mt-4 w-full"
                    >
                      Pay {tier.displayPrice} via GPay
                    </Button>
                  </div>
                ))}
              </div>

              <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                <ShieldCheck className="size-4 text-emerald-500" />
                <span>
                  {overview.razorpayConfigured
                    ? "Google Pay (UPI QR & Mobile App Intent) active via Razorpay"
                    : "Ready for Google Pay (set RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET in .env.local)"}
                </span>
              </div>
            </PathStop>

            <PathStop title="Your roadmap budgets">
              {topupTarget && (
                <div className="mb-8 rounded-2xl border border-orange-500/40 bg-card p-5 shadow-sm">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <p className="text-sm font-bold text-foreground">Top up token budget via Google Pay</p>
                    <button
                      type="button"
                      onClick={() => setTopupTarget(null)}
                      className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <GPayCheckoutSheet
                    purpose="topup"
                    roadmapId={topupTarget.id}
                    defaultTier={(topupTarget.tier === "deep" ? "deep" : "sprint") as PaidRoadmapTier}
                    subjectLabel={topupTarget.title}
                    onCancel={() => setTopupTarget(null)}
                    onPaid={(paid) => {
                      setBanner(
                        `Added ${number.format(paid.tokenBudget)} tokens to "${topupTarget.title}" via Google Pay.`
                      );
                      setTopupTarget(null);
                      window.dispatchEvent(new CustomEvent("roadmap-tokens-updated"));
                      void load();
                    }}
                  />
                </div>
              )}

              {overview.roadmaps.length === 0 ? (
                <p className="text-muted-foreground">
                  No roadmaps yet. Click <span className="font-semibold text-foreground">Start</span> to create your free first path.
                </p>
              ) : (
                <div className="space-y-4">
                  {overview.roadmaps.map((rm) => {
                    const pct = Math.min(100, Math.round((rm.tokens_used / Math.max(1, rm.token_budget)) * 100));
                    return (
                      <div key={rm.id} className="rounded-2xl border border-border bg-card/60 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <Link
                              href={`/workspace?id=${rm.id}`}
                              className="text-base font-bold text-foreground hover:underline underline-offset-4"
                            >
                              {rm.title}
                            </Link>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {TIER_LABELS[rm.tier] || rm.tier} · {number.format(rm.tokens_used)} / {number.format(rm.token_budget)} tokens ({pct}%)
                            </p>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setBuyTier(null);
                              setTopupTarget(rm);
                            }}
                          >
                            Top up via GPay
                          </Button>
                        </div>

                        <div
                          role="progressbar"
                          aria-label={`${rm.title} token usage`}
                          aria-valuenow={pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          className="relative mt-4 h-3"
                        >
                          <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-foreground/15" />
                          <span className="absolute left-0 top-1/2 h-0.5 -translate-y-1/2 bg-saffron" style={{ width: `${pct}%` }} />
                          <span
                            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-saffron bg-background"
                            style={{ left: `${Math.max(1, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </PathStop>

            <PathStop title="Google Pay receipts">
              {overview.orders.length === 0 ? (
                <p className="text-muted-foreground">No Google Pay orders yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {overview.orders.map((order) => {
                    const tierInfo = ROADMAP_TIERS[order.tier as PaidRoadmapTier];
                    return (
                      <div
                        key={order.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-4 py-3 text-sm"
                      >
                        <div className="flex items-center gap-2.5">
                          <Check className="size-4 text-emerald-500" />
                          <div>
                            <p className="font-medium text-foreground">
                              {tierInfo?.name || order.tier} ({order.purpose === "topup" ? "Top-up" : "New roadmap"})
                            </p>
                            <p className="text-xs text-muted-foreground">
                              +{number.format(order.token_budget)} tokens · {dateFmt.format(new Date(order.created_at))}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold text-foreground">₹{(order.amount_paise / 100).toFixed(0)}</p>
                          <p className="text-[11px] font-mono uppercase text-muted-foreground">{order.status}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </PathStop>

            <PathStop title="How tokens work" last>
              <p>
                Planning a path, writing new lessons, and talking with the Socratic AI draw from that roadmap&rsquo;s token
                budget. Opening an already-generated lesson doesn&rsquo;t use any tokens.
              </p>
              <p>
                Payments are one-time per roadmap via Google Pay (UPI QR or GPay App Intent) — there are no recurring monthly subscriptions.
              </p>
            </PathStop>
          </>
        )}
      </main>
    </div>
  );
}
