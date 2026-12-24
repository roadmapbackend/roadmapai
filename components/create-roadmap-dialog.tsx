"use client";

import React, { useCallback, useEffect, useState } from "react";
import { saveRoadmapToSupabase } from "@/lib/supabase-roadmap";
import { useCurrentUser } from "@/lib/use-current-user";
import { usePageTransition } from "@/components/page-transition";
import { GPayCheckoutSheet } from "@/components/billing/gpay-checkout-sheet";
import {
  FREE_ROADMAP_MAX_DAYS,
  FREE_ROADMAP_TOKEN_BUDGET,
  recommendTierForSchedule,
  ROADMAP_TIERS,
  type PaidRoadmapTier,
} from "@/lib/billing/tiers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberStepper } from "@/components/ui/number-stepper";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowRight, Loader2, ShieldCheck } from "@/components/ui/icons";
import { showTelemetryToast } from "@/components/ui/telemetry-toast";
import { getGoalClarification, type GoalClarification } from "@/lib/goal-clarify";
import { emptySourceSelection, SourceModePanel, type SourceSelection } from "@/components/source-mode-panel";
import { continueReadingSources } from "@/lib/sources/client";

const TIER_RANK: Record<PaidRoadmapTier, number> = { sprint: 0, mastery: 1, deep: 2 };

export interface PathPreset {
  subject?: string;
  days?: number;
  hours?: number;
}

type SkillLevel = "beginner" | "intermediate" | "advanced";

const OPEN_EVENT = "open-deploy-modal";
/** Keeps what a visitor typed while they sign in */
export const PENDING_PATH_KEY = "daari_pending_path";

/** Opens the "start a path" dialog from anywhere */
export function startPath(preset: PathPreset = {}) {
  window.dispatchEvent(new CustomEvent<PathPreset>(OPEN_EVENT, { detail: preset }));
}

/** Goal checks already answered in this tab, so going back and forth costs nothing */
const goalCheckCache = new Map<string, GoalClarification | null>();

export function CreateRoadmapDialog() {
  const user = useCurrentUser();
  const { transitionTo } = usePageTransition();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"details" | "clarify" | "gpay">("details");
  const [customGoal, setCustomGoal] = useState("");
  const [clarification, setClarification] = useState<GoalClarification | null>(null);
  const [checkingGoal, setCheckingGoal] = useState(false);
  const [subject, setSubject] = useState("");
  const [days, setDays] = useState(FREE_ROADMAP_MAX_DAYS);
  const [hours, setHours] = useState(2);
  const [skillLevel, setSkillLevel] = useState<SkillLevel>("intermediate");
  const [priorKnowledge, setPriorKnowledge] = useState("");
  const [isBuilding, setIsBuilding] = useState(false);
  const [sourceSel, setSourceSel] = useState<SourceSelection>(emptySourceSelection);
  const onSourcesChange = useCallback((sel: SourceSelection) => setSourceSel(sel), []);

  const [freeAvailable, setFreeAvailable] = useState<boolean>(true);
  const [billingExempt, setBillingExempt] = useState(false);
  const [freeTokens, setFreeTokens] = useState<number>(FREE_ROADMAP_TOKEN_BUDGET);
  const [unusedPaidOrder, setUnusedPaidOrder] = useState<{
    id: string;
    tier: PaidRoadmapTier;
    token_budget: number;
  } | null>(null);

  const tooLongForFree = days > FREE_ROADMAP_MAX_DAYS;
  // Materials need a paid tier big enough for them; a ready paid pass counts only if it is big enough
  const materialsTier = sourceSel.mode === "materials" ? sourceSel.minTier ?? "sprint" : null;
  const paidPassFits = Boolean(unusedPaidOrder && (!materialsTier || TIER_RANK[unusedPaidOrder.tier] >= TIER_RANK[materialsTier]));
  const needsPayment =
    !billingExempt && !paidPassFits && (!freeAvailable || tooLongForFree || Boolean(materialsTier));
  const scheduleTier = recommendTierForSchedule(days, hours);
  const checkoutTier: PaidRoadmapTier =
    materialsTier && TIER_RANK[materialsTier] > TIER_RANK[scheduleTier] ? materialsTier : scheduleTier;

  const userId = user?.id;

  const refreshBillingState = useCallback(async () => {
    if (!userId) return;
    try {
      const res = await fetch("/api/billing/status", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        billingExempt?: boolean;
        freeRoadmapAvailable?: boolean;
        freeRoadmapTokens?: number;
        unusedPaidOrder?: { id: string; tier: PaidRoadmapTier; token_budget: number } | null;
      };
      setBillingExempt(data.billingExempt === true);
      if (typeof data.freeRoadmapAvailable === "boolean") {
        setFreeAvailable(data.freeRoadmapAvailable);
      }
      if (typeof data.freeRoadmapTokens === "number") {
        setFreeTokens(data.freeRoadmapTokens);
      }
      setUnusedPaidOrder(data.unusedPaidOrder ?? null);
    } catch {
      // non-fatal; server still enforces on submit
    }
  }, [userId]);

  useEffect(() => {
    const show = (preset: PathPreset) => {
      if (preset.subject) setSubject(preset.subject);
      if (preset.days) setDays(preset.days);
      if (preset.hours) setHours(preset.hours);
      setStep("details");
      setOpen(true);
    };

    const handleOpen = (e: Event) => {
      const preset = (e as CustomEvent<PathPreset | null>).detail ?? {};
      if (userId) {
        show(preset);
        return;
      }
      try {
        sessionStorage.setItem(PENDING_PATH_KEY, JSON.stringify(preset));
      } catch {
        // the visitor retypes it
      }
      transitionTo(`/login?redirectedFrom=${encodeURIComponent("/studio")}`);
    };

    if (userId) {
      try {
        const pending = sessionStorage.getItem(PENDING_PATH_KEY);
        if (pending) {
          sessionStorage.removeItem(PENDING_PATH_KEY);
          show(JSON.parse(pending));
        }
      } catch {
        // nothing to resume
      }
    }

    window.addEventListener(OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_EVENT, handleOpen);
  }, [userId, transitionTo]);

  useEffect(() => {
    if (!open || !userId) return;
    const raf = window.requestAnimationFrame(() => {
      void refreshBillingState();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, userId, refreshBillingState]);

  const buildRoadmap = async (paidOrderId: string | null = null, goal: string = subject) => {
    const cleanSubject = goal.trim();
    if (!cleanSubject || !userId || isBuilding) return;

    setIsBuilding(true);
    showTelemetryToast({
      type: "info",
      title: "Mapping your path",
      message: "Sequencing prerequisites and spaced checkpoints.",
    });

    try {
      const result = await saveRoadmapToSupabase(
        userId,
        cleanSubject,
        days,
        hours,
        skillLevel,
        priorKnowledge.trim(),
        paidOrderId,
        { mode: sourceSel.mode, ids: sourceSel.sourceIds }
      );
      // Scanned pages of materials are read now that the roadmap's budget can pay for them
      if (sourceSel.mode === "materials") continueReadingSources(sourceSel.sources);
      if (result.sourceWarning) showTelemetryToast({ type: "info", title: "About your files", message: result.sourceWarning });
      setOpen(false);
      setStep("details");
      setSubject("");
      setPriorKnowledge("");
      setUnusedPaidOrder(null);
      transitionTo(`/workspace?id=${result.roadmap.id}`);
    } catch (err) {
      console.error("Creating the path failed:", err);
      const message = err instanceof Error ? err.message : "Something went wrong. Please try again.";
      const paymentRequired = /pay with google pay|payment|already been used|restricted/i.test(message);
      if (paymentRequired && !paidOrderId) {
        void refreshBillingState();
        setStep("gpay");
        showTelemetryToast({
          type: "info",
          title: "Choose a roadmap tier",
          message: "Complete a one-time Google Pay payment to generate this path.",
        });
        return;
      }
      const isQuota =
        (err instanceof Error && err.name === "TokenQuotaExceededError") || /AI usage is used up|quota/i.test(message);
      if (isQuota) setOpen(false);
      showTelemetryToast({
        type: "error",
        title: isQuota ? "Usage limit reached" : "Could not build the path",
        message,
      });
    } finally {
      setIsBuilding(false);
    }
  };

  /** Asks the server whether the goal is too broad; null means plan it as typed */
  const checkGoal = async (goal: string): Promise<GoalClarification | null> => {
    const key = `${goal.trim().toLowerCase()}|${priorKnowledge.trim().toLowerCase()}`;
    if (goalCheckCache.has(key)) return goalCheckCache.get(key) ?? null;
    try {
      const res = await fetch("/api/roadmap/clarify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: goal.trim(), priorKnowledge: priorKnowledge.trim() }),
      });
      if (res.status === 400) {
        const data = await res.json().catch(() => ({}));
        if (data.code) {
          const policyErr = new Error(data.error || "Please keep topics safe and educational.");
          policyErr.name = "ContentPolicyViolationError";
          throw policyErr;
        }
      }
      if (!res.ok) return null;
      const data = await res.json();
      const found: GoalClarification | null = data?.vague && data.clarification?.options?.length >= 2 ? data.clarification : null;
      goalCheckCache.set(key, found);
      return found;
    } catch (err) {
      if (err instanceof Error && err.name === "ContentPolicyViolationError") throw err;
      return null;
    }
  };

  /** Pays or builds once the goal is specific enough */
  const proceed = async (goal: string) => {
    if (!goal.trim() || !userId || isBuilding) return;

    if (unusedPaidOrder?.id && !billingExempt && paidPassFits) {
      await buildRoadmap(unusedPaidOrder.id, goal);
      return;
    }

    if (needsPayment) {
      setStep("gpay");
      return;
    }

    await buildRoadmap(null, goal);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim() || !userId || isBuilding) return;

    if (!sourceSel.ready) {
      showTelemetryToast({
        type: "info",
        title: sourceSel.mode === "syllabus" ? "Confirm your syllabus first" : "Your files aren't ready yet",
        message: sourceSel.mode === "syllabus" ? "Read it, check the lines, then press Confirm syllabus." : "Wait for every file to finish reading, or remove the ones that failed.",
      });
      return;
    }
    // A syllabus or the learner's files already say what to learn: no goal check needed
    if (sourceSel.mode !== "general") {
      await proceed(subject);
      return;
    }

    // A goal like "data" or "physics" is too broad to plan well: ask which part first
    const known = getGoalClarification(subject);
    if (known) {
      setClarification(known);
      setCustomGoal("");
      setStep("clarify");
      return;
    }

    setCheckingGoal(true);
    let found: GoalClarification | null = null;
    try {
      found = await checkGoal(subject);
    } catch (err) {
      showTelemetryToast({ type: "error", title: "Could not use that subject", message: (err as Error).message });
      return;
    } finally {
      setCheckingGoal(false);
    }
    if (found) {
      setClarification(found);
      setCustomGoal("");
      setStep("clarify");
      return;
    }

    await proceed(subject);
  };

  const chooseGoal = (goal: string) => {
    const clean = goal.trim();
    if (!clean || getGoalClarification(clean)) return;
    setSubject(clean);
    setStep("details");
    void proceed(clean);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setStep("details");
      }}
    >
      <DialogContent className={sourceSel.mode === "general" ? "sm:max-w-md" : "sm:max-w-lg max-h-[92vh] overflow-y-auto"} role="dialog" aria-modal="true" aria-label="Start a path">
        <DialogHeader>
          <DialogTitle>
            {step === "gpay" ? "Unlock roadmap with Google Pay" : step === "clarify" ? "Narrow it down" : "Start a path"}
          </DialogTitle>
          <DialogDescription>
            {step === "gpay"
              ? "Pay once for this roadmap's token tier via Google Pay."
              : step === "clarify"
              ? clarification?.question ?? "Which part do you want to learn?"
              : "What do you want to learn, and how much time do you have?"}
          </DialogDescription>
        </DialogHeader>

        {step === "gpay" ? (
          <div className="mt-4">
            <GPayCheckoutSheet
              purpose="new_roadmap"
              defaultTier={checkoutTier}
              subjectLabel={`${days}-Day ${subject.trim()}`}
              onCancel={() => setStep("details")}
              onPaid={(paid) => {
                void buildRoadmap(paid.internalOrderId);
              }}
            />
          </div>
        ) : step === "clarify" ? (
          <div className="mt-5 space-y-4 text-sm">
            {clarification && clarification.options.length > 0 && (
              <div className="grid gap-2" role="list">
                {clarification.options.map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    role="listitem"
                    disabled={isBuilding}
                    onClick={() => chooseGoal(o.goal)}
                    className="w-full cursor-pointer rounded-xl border border-border px-3.5 py-2.5 text-left transition-colors hover:border-orange-500/60 hover:bg-orange-500/[0.06] disabled:opacity-50"
                  >
                    <span className="block font-medium">{o.label}</span>
                    {o.hint && <span className="block text-xs text-muted-foreground">{o.hint}</span>}
                  </button>
                ))}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                chooseGoal(customGoal);
              }}
              className="space-y-2"
            >
              <span className="block font-medium">
                {clarification && clarification.options.length > 0 ? "Something else? Say what exactly" : "Say what exactly"}
              </span>
              <div className="flex gap-2">
                <Input
                  value={customGoal}
                  onChange={(e) => setCustomGoal(e.target.value)}
                  placeholder={`e.g. ${subject.trim() || "data"} for marketing reports`}
                  autoFocus={!clarification || clarification.options.length === 0}
                />
                <Button
                  type="submit"
                  variant="orange"
                  disabled={isBuilding || !customGoal.trim() || !!getGoalClarification(customGoal)}
                  className="gap-1.5 shrink-0"
                >
                  {isBuilding ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
                </Button>
              </div>
              {customGoal.trim() && getGoalClarification(customGoal) && (
                <p className="text-xs text-muted-foreground">A bit more specific, please.</p>
              )}
            </form>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setStep("details")}>
                Back
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-5 text-sm">
            {billingExempt ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="size-4 shrink-0" />
                <span>Test account: no roadmap limit and no payment.</span>
              </div>
            ) : unusedPaidOrder ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="size-4 shrink-0" />
                <span>
                  Paid {ROADMAP_TIERS[unusedPaidOrder.tier]?.name || unusedPaidOrder.tier} pass ready (
                  {unusedPaidOrder.token_budget.toLocaleString()} tokens).
                </span>
              </div>
            ) : freeAvailable && !tooLongForFree ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/[0.07] px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="size-4 shrink-0" />
                <span>
                  First roadmap is free, up to {FREE_ROADMAP_MAX_DAYS} days ({freeTokens.toLocaleString()} tokens included).
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-orange-500/35 bg-orange-500/[0.07] px-3 py-2 text-xs text-orange-700 dark:text-orange-300">
                <ShieldCheck className="size-4 shrink-0" />
                {freeAvailable ? (
                  <span>
                    Your free roadmap covers up to {FREE_ROADMAP_MAX_DAYS} days.{" "}
                    <button
                      type="button"
                      onClick={() => setDays(FREE_ROADMAP_MAX_DAYS)}
                      className="font-semibold underline underline-offset-2 cursor-pointer"
                    >
                      Use {FREE_ROADMAP_MAX_DAYS} days
                    </button>{" "}
                    or pay once for {days}.
                  </span>
                ) : (
                  <span>Next step: pick a roadmap token tier and pay once via Google Pay.</span>
                )}
              </div>
            )}

            <SourceModePanel
              days={days}
              hours={hours}
              onChange={onSourcesChange}
              locked={!billingExempt && !unusedPaidOrder}
              onUnlock={() => {
                setOpen(false);
                if (window.location.pathname === "/billing") window.dispatchEvent(new CustomEvent("open-unlock-modes"));
                else transitionTo("/billing?unlock=modes");
              }}
            />

            <label className="block">
              <span className="mb-1.5 block font-medium">Subject</span>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={sourceSel.courseTitle || (sourceSel.mode === "materials" ? "What these files are about" : "Classical guitar")}
                required
                autoFocus
              />
              {sourceSel.courseTitle && !subject.trim() && (
                <button type="button" onClick={() => setSubject(sourceSel.courseTitle)} className="mt-1 cursor-pointer text-[11px] text-orange-600 underline underline-offset-2 dark:text-orange-400">
                  Use &ldquo;{sourceSel.courseTitle}&rdquo;
                </button>
              )}
            </label>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <span className="mb-1.5 block font-medium">Days</span>
                <NumberStepper label="Days" value={days} onChange={setDays} min={1} max={90} />
              </div>
              <div>
                <span className="mb-1.5 block font-medium">Hours a day</span>
                <NumberStepper label="Hours a day" value={hours} onChange={setHours} min={0.5} max={12} step={0.5} />
              </div>
            </div>

            <div>
              <span className="mb-1.5 block font-medium">Where are you starting from?</span>
              <CustomDropdown<SkillLevel>
                value={skillLevel}
                onChange={setSkillLevel}
                accentColor="orange"
                className="w-full"
                triggerClassName="w-full h-10"
                menuClassName="w-full"
                options={[
                  { value: "beginner", label: "Beginner", sublabel: "New to this" },
                  { value: "intermediate", label: "Intermediate", sublabel: "I know the basics" },
                  { value: "advanced", label: "Advanced", sublabel: "I want the hard parts" },
                ]}
              />
            </div>

            <label className="block">
              <span className="mb-1.5 block font-medium">
                What do you already know? <span className="font-normal text-muted-foreground">(optional)</span>
              </span>
              <Input
                value={priorKnowledge}
                onChange={(e) => setPriorKnowledge(e.target.value)}
                placeholder="e.g. Know basic chords, want to focus on fingerpicking"
              />
            </label>

            <DialogFooter className="gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="orange" disabled={isBuilding || checkingGoal} className="gap-2">
                {checkingGoal ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Checking
                  </>
                ) : isBuilding ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Building
                  </>
                ) : sourceSel.mode === "general" && getGoalClarification(subject) ? (
                  <>
                    Next
                    <ArrowRight className="size-4" />
                  </>
                ) : needsPayment ? (
                  <>
                    Choose tier &amp; Pay with GPay
                    <ArrowRight className="size-4" />
                  </>
                ) : (
                  <>
                    Start
                    <ArrowRight className="size-4" />
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
