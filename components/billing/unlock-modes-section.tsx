"use client";

import React, { useId, useState } from "react";
import { GPayCheckoutSheet } from "@/components/billing/gpay-checkout-sheet";
import { startPath } from "@/components/create-roadmap-dialog";
import { Button } from "@/components/ui/button";
import { BookOpen, Check, ChevronDown, Layers, Lock } from "@/components/ui/icons";
import { ORDERED_PAID_TIERS, ROADMAP_TIERS, type PaidRoadmapTier } from "@/lib/billing/tiers";
import { SOURCE_TIER_LIMITS } from "@/lib/sources/limits";
import { cn } from "@/lib/utils";

const number = new Intl.NumberFormat();

const FEATURES = [
  {
    icon: BookOpen,
    title: "My syllabus",
    body: "Upload a photo, PDF or document of your syllabus, or paste it. Daari follows it exactly: every unit and topic, in your order, nothing missing and nothing extra.",
  },
  {
    icon: Layers,
    title: "My materials",
    body: "Add your own PDFs, slides and notes. Lessons teach from them and show the file and page each part came from.",
  },
];

/**
 * Billing-page panel that explains the paid planning modes and sells a pass for them. Opens by
 * itself when a free learner arrives from a locked mode in the Start dialog (/billing?unlock=modes).
 */
export function UnlockModesSection({
  open,
  onOpenChange,
  billingExempt,
  unusedPaidTier,
  onPaid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  billingExempt: boolean;
  /** Tier of a paid pass not yet used, if any: that pass already unlocks the modes */
  unusedPaidTier: PaidRoadmapTier | null;
  onPaid: (paid: { tier: PaidRoadmapTier; tokenBudget: number }) => void;
}) {
  const panelId = useId();
  const [checkoutTier, setCheckoutTier] = useState<PaidRoadmapTier | null>(null);
  const unlocked = billingExempt || Boolean(unusedPaidTier);

  return (
    <section
      id="unlock-modes"
      className={cn(
        "mb-14 scroll-mt-32 overflow-hidden rounded-2xl border transition-colors",
        open ? "border-orange-500/45 bg-card shadow-sm" : "border-border bg-card/60 hover:border-orange-500/40"
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
        className="flex w-full cursor-pointer items-center gap-3 p-4 text-left sm:p-5"
      >
        <span
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-full",
            unlocked ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-orange-500/15 text-orange-600 dark:text-orange-400"
          )}
        >
          {unlocked ? <Check className="size-4" /> : <Lock className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-foreground sm:text-base">
            {unlocked ? "Syllabus & materials modes unlocked" : "Unlock syllabus & materials modes"}
          </span>
          <span className="block text-xs text-muted-foreground">
            {billingExempt
              ? "Included on your test account."
              : unusedPaidTier
              ? `Your ${ROADMAP_TIERS[unusedPaidTier]?.name ?? unusedPaidTier} pass includes them for your next roadmap.`
              : `Free roadmaps use general teaching. Any paid pass adds both modes, from ${ORDERED_PAID_TIERS[0].displayPrice} one-time.`}
          </span>
        </span>
        <ChevronDown className={cn("size-5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
      </button>

      <div
        id={panelId}
        className={cn("grid transition-[grid-template-rows] duration-300 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}
      >
        <div className="min-h-0 overflow-hidden" inert={!open}>
          <div className="space-y-5 border-t border-border px-4 pb-5 pt-4 sm:px-5">
            <div className="grid gap-3 sm:grid-cols-2">
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <div key={title} className="rounded-xl border border-border bg-background/60 p-3.5">
                  <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Icon className="size-4 text-orange-500" />
                    {title}
                  </p>
                  <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{body}</p>
                </div>
              ))}
            </div>

            {unlocked ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5">
                <p className="text-sm text-foreground">
                  Press Start, then choose <span className="font-semibold">My syllabus</span> or{" "}
                  <span className="font-semibold">My materials</span> under &ldquo;Plan from&rdquo;.
                </p>
                <Button type="button" variant="orange" size="sm" onClick={() => startPath()}>
                  Start roadmap
                </Button>
              </div>
            ) : checkoutTier ? (
              <div className="rounded-xl border border-orange-500/45 bg-background p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-foreground">Unlock with a roadmap pass via Google Pay</p>
                  <button
                    type="button"
                    onClick={() => setCheckoutTier(null)}
                    className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    Back
                  </button>
                </div>
                <GPayCheckoutSheet
                  key={checkoutTier}
                  purpose="new_roadmap"
                  defaultTier={checkoutTier}
                  subjectLabel="Roadmap pass with syllabus & materials modes"
                  onCancel={() => setCheckoutTier(null)}
                  onPaid={(paid) => {
                    setCheckoutTier(null);
                    onPaid({ tier: paid.tier, tokenBudget: paid.tokenBudget });
                  }}
                />
              </div>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  {ORDERED_PAID_TIERS.map((tier) => {
                    const limits = SOURCE_TIER_LIMITS[tier.id];
                    const featured = tier.id === "mastery";
                    return (
                      <div
                        key={tier.id}
                        className={cn(
                          "flex flex-col justify-between rounded-xl border p-3.5",
                          featured ? "border-orange-500/45 bg-orange-500/[0.04]" : "border-border bg-background/60"
                        )}
                      >
                        <div>
                          <span className="text-xs font-mono uppercase tracking-wider text-muted-foreground">{tier.name}</span>
                          <p className="mt-1 text-xl font-bold text-foreground">{tier.displayPrice}</p>
                          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                            <li className="flex gap-1.5">
                              <Check className="mt-0.5 size-3 shrink-0 text-emerald-500" />
                              Syllabus mode
                            </li>
                            <li className="flex gap-1.5">
                              <Check className="mt-0.5 size-3 shrink-0 text-emerald-500" />
                              Up to {limits.maxFiles} files, {number.format(limits.maxPages)} pages
                            </li>
                            <li className="flex gap-1.5">
                              <Check className="mt-0.5 size-3 shrink-0 text-emerald-500" />
                              {number.format(tier.tokenBudget)} tokens
                            </li>
                          </ul>
                        </div>
                        <Button
                          type="button"
                          variant={featured ? "orange" : "outline"}
                          size="sm"
                          onClick={() => setCheckoutTier(tier.id)}
                          className="mt-3.5 w-full"
                        >
                          Unlock for {tier.displayPrice}
                        </Button>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[11px] leading-4 text-muted-foreground">
                  One-time payment for one roadmap, no subscription. Your files stay private to you and are deleted with the roadmap.
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
