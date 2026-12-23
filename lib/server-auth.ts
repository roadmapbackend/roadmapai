import { NextRequest, NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkAndRecordVelocity } from "@/lib/security/rate-limit";
import { checkSameOrigin } from "@/lib/security/origin";
import { extractClientIp, hmacSignal } from "@/lib/security/signals";
import { FREE_ROADMAP_MAX_DAYS, FREE_ROADMAP_TOKEN_BUDGET, ROADMAP_TIERS, type RoadmapTier } from "@/lib/billing/tiers";
import { totalTokens, type TokenUsage } from "@/lib/usage";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;
export type AiEventType =
  | "roadmap_plan"
  | "teach"
  | "structure"
  | "socratic"
  | "goal_check"
  | "source_upload"
  | "source_process"
  | "syllabus_parse"
  | "source_view";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RATE_LIMITS: Record<AiEventType, { userLimit: number; ipLimit: number; windowMs: number }> = {
  roadmap_plan: { userLimit: 4, ipLimit: 10, windowMs: 10 * 60 * 1000 },
  teach: { userLimit: 20, ipLimit: 40, windowMs: 60 * 1000 },
  structure: { userLimit: 20, ipLimit: 40, windowMs: 60 * 1000 },
  socratic: { userLimit: 24, ipLimit: 48, windowMs: 60 * 1000 },
  goal_check: { userLimit: 12, ipLimit: 30, windowMs: 10 * 60 * 1000 },
  // Learner's own files: creating uploads, reading them step by step, structuring a syllabus, opening a file
  source_upload: { userLimit: 30, ipLimit: 60, windowMs: 60 * 60 * 1000 },
  source_process: { userLimit: 120, ipLimit: 240, windowMs: 10 * 60 * 1000 },
  syllabus_parse: { userLimit: 6, ipLimit: 15, windowMs: 60 * 60 * 1000 },
  source_view: { userLimit: 60, ipLimit: 120, windowMs: 10 * 60 * 1000 },
};

export interface RoadmapEntitlement {
  tier: RoadmapTier;
  tokenBudget: number;
  isFreeTrial: boolean;
  orderId: string | null;
  /** Test account: no roadmap limit and no payment (profiles.billing_exempt) */
  billingExempt?: boolean;
}

/**
 * True for accounts marked profiles.billing_exempt (set only from the SQL editor, never by users).
 * Read with the user's own client, so RLS limits it to their row. Any read error counts as not exempt.
 */
export async function isBillingExempt(supabase: SupabaseServerClient, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from("profiles").select("billing_exempt").eq("id", userId).maybeSingle();
  return !error && data?.billing_exempt === true;
}

export type AuthQuotaResult =
  | {
      ok: true;
      supabase: SupabaseServerClient;
      user: User;
      roadmapId: string | null;
      entitlement?: RoadmapEntitlement;
    }
  | { ok: false; response: NextResponse };

/**
 * True once the learner's free roadmap is gone: the slot is claimed (survives deleting the roadmap),
 * or they own a roadmap that no paid order covers. If neither can be read, assume it is used.
 */
export async function hasUsedFreeRoadmap(supabase: SupabaseServerClient, userId: string): Promise<boolean> {
  const [profile, unpaid] = await Promise.all([
    supabase.from("profiles").select("free_roadmap_claimed").eq("id", userId).maybeSingle(),
    supabase.from("roadmaps").select("id").eq("user_id", userId).is("order_id", null).limit(1),
  ]);

  if (profile.error || unpaid.error) {
    console.error("[hasUsedFreeRoadmap] check failed:", profile.error?.message ?? unpaid.error?.message);
    return true;
  }
  return profile.data?.free_roadmap_claimed === true || unpaid.data.length > 0;
}

export async function resolveRoadmapCreationEntitlement(
  supabase: SupabaseServerClient,
  userId: string,
  totalDays: number,
  orderId?: string | null
): Promise<
  | { ok: true; entitlement: RoadmapEntitlement }
  | { ok: false; status: number; code: string; error: string }
> {
  const admin = createAdminClient();
  const cleanOrderId = typeof orderId === "string" && UUID_RE.test(orderId.trim()) ? orderId.trim() : null;

  // Test accounts never pay and are never limited; a paid order they pass is left unused
  if (await isBillingExempt(supabase, userId)) {
    return {
      ok: true,
      entitlement: {
        tier: "deep",
        tokenBudget: ROADMAP_TIERS.deep.tokenBudget,
        isFreeTrial: false,
        orderId: null,
        billingExempt: true,
      },
    };
  }

  if (cleanOrderId) {
    const reader = admin ?? supabase;
    const { data: order } = await reader
      .from("roadmap_orders")
      .select("id, user_id, purpose, tier, token_budget, status")
      .eq("id", cleanOrderId)
      .eq("user_id", userId)
      .maybeSingle();

    if (!order || order.purpose !== "new_roadmap") {
      return {
        ok: false,
        status: 402,
        code: "PAYMENT_REQUIRED",
        error: "Valid Google Pay roadmap order not found for your account.",
      };
    }

    if (order.status !== "paid") {
      return {
        ok: false,
        status: 402,
        code: "PAYMENT_REQUIRED",
        error:
          order.status === "consumed"
            ? "This Google Pay order has already been used for another roadmap."
            : "Payment is not completed yet for this roadmap order.",
      };
    }

    return {
      ok: true,
      entitlement: {
        tier: order.tier as RoadmapTier,
        tokenBudget: Number(order.token_budget ?? FREE_ROADMAP_TOKEN_BUDGET),
        isFreeTrial: false,
        orderId: String(order.id),
      },
    };
  }

  // Free starter roadmap check (1 per user, restricted on high-risk or unverified medium-risk accounts)
  const freeClaimed = await hasUsedFreeRoadmap(supabase, userId);

  if (freeClaimed) {
    return {
      ok: false,
      status: 402,
      code: "PAYMENT_REQUIRED",
      error: "Your free first roadmap has already been used. Select a roadmap tier and pay with Google Pay to continue.",
    };
  }

  if (totalDays > FREE_ROADMAP_MAX_DAYS) {
    return {
      ok: false,
      status: 402,
      code: "FREE_DAYS_LIMIT",
      error: `The free roadmap covers up to ${FREE_ROADMAP_MAX_DAYS} days. Shorten it, or select a tier and pay with Google Pay.`,
    };
  }

  let freeBudget = FREE_ROADMAP_TOKEN_BUDGET;
  if (admin) {
    const [{ data: riskRow }, { data: budgetRow }] = await Promise.all([
      admin.from("security_risk_profiles").select("risk_band").eq("user_id", userId).maybeSingle(),
      admin.from("token_budgets").select("max_tokens_monthly").eq("user_id", userId).maybeSingle(),
    ]);
    if (riskRow?.risk_band === "high") {
      return {
        ok: false,
        status: 402,
        code: "PAYMENT_REQUIRED",
        error: "Free starter roadmap is restricted on this account. Select a tier and pay with Google Pay to unlock.",
      };
    }
    if (riskRow?.risk_band === "medium" && typeof budgetRow?.max_tokens_monthly === "number") {
      freeBudget = Math.min(FREE_ROADMAP_TOKEN_BUDGET, budgetRow.max_tokens_monthly);
      if (freeBudget <= 0) {
        return {
          ok: false,
          status: 402,
          code: "EMAIL_OR_PAYMENT_REQUIRED",
          error: "Confirm your email to unlock your free starter roadmap, or choose a tier with Google Pay.",
        };
      }
    }
  }

  return {
    ok: true,
    entitlement: {
      tier: "free_trial",
      tokenBudget: freeBudget,
      isFreeTrial: true,
      orderId: null,
    },
  };
}

/**
 * Enforces:
 * 1. Same-origin check (blocks cross-site forged POSTs when Origin header is present)
 * 2. Authenticated Supabase user (401)
 * 3. Sliding-window user + IP velocity rate limits (429)
 * 4. Roadmap creation entitlement (1st free OR paid GPay order -> 402) or per-roadmap token quota (429)
 */
export async function requireAuthAndQuota(
  estimatedTokens: number,
  options?: {
    req?: NextRequest;
    eventType?: AiEventType;
    roadmapId?: string | null;
    topicId?: string | null;
    orderId?: string | null;
    /** Length of the roadmap being created (roadmap_plan only) */
    totalDays?: number;
  }
): Promise<AuthQuotaResult> {
  if (options?.req) {
    // Same check as payments and roadmap creation, so requests through the Cloudflare Worker pass
    const originCheck = checkSameOrigin(options.req);
    if (!originCheck.ok) {
      return { ok: false, response: NextResponse.json({ error: originCheck.error }, { status: 403 }) };
    }
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Please sign in to continue." }, { status: 401 }),
    };
  }

  if (options?.eventType) {
    const cfg = RATE_LIMITS[options.eventType];
    const ipHash = options.req ? hmacSignal("ip", extractClientIp(options.req.headers)) : null;

    const [userRate, ipRate] = await Promise.all([
      checkAndRecordVelocity({
        eventType: options.eventType,
        userId: user.id,
        ipHash,
        limit: cfg.userLimit,
        windowMs: cfg.windowMs,
        recordHit: true,
      }),
      ipHash
        ? checkAndRecordVelocity({
            eventType: options.eventType,
            ipHash,
            limit: cfg.ipLimit,
            windowMs: cfg.windowMs,
            recordHit: false,
          })
        : Promise.resolve({ allowed: true, count: 0, retryAfterSeconds: 0 }),
    ]);

    if (!userRate.allowed || !ipRate.allowed) {
      const retry = Math.max(userRate.retryAfterSeconds, ipRate.retryAfterSeconds);
      return {
        ok: false,
        response: NextResponse.json(
          { error: `Rate limit reached. Please wait ${retry}s before trying again.` },
          { status: 429, headers: { "Retry-After": String(retry) } }
        ),
      };
    }
  }

  // Roadmap creation gate (first roadmap free OR paid GPay order)
  if (options?.eventType === "roadmap_plan") {
    const ent = await resolveRoadmapCreationEntitlement(
      supabase,
      user.id,
      options.totalDays ?? Infinity,
      options.orderId
    );
    if (!ent.ok) {
      return {
        ok: false,
        response: NextResponse.json({ error: ent.error, code: ent.code }, { status: ent.status }),
      };
    }
    return { ok: true, supabase, user, roadmapId: null, entitlement: ent.entitlement };
  }

  // Per-roadmap token quota check for teach / structure / socratic
  let effectiveRoadmapId =
    typeof options?.roadmapId === "string" && UUID_RE.test(options.roadmapId.trim())
      ? options.roadmapId.trim()
      : null;

  if (!effectiveRoadmapId && typeof options?.topicId === "string" && UUID_RE.test(options.topicId.trim())) {
    const { data: topicRow } = await supabase
      .from("roadmap_topics")
      .select("roadmap_id")
      .eq("id", options.topicId.trim())
      .maybeSingle();
    if (topicRow?.roadmap_id && UUID_RE.test(String(topicRow.roadmap_id))) {
      effectiveRoadmapId = String(topicRow.roadmap_id);
    }
  }

  if (effectiveRoadmapId) {
    try {
      const { data: rm, error: rmErr } = await supabase
        .from("roadmaps")
        .select("tokens_used, token_budget")
        .eq("id", effectiveRoadmapId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (!rmErr && rm && typeof rm.token_budget === "number") {
        const used = Number(rm.tokens_used ?? 0);
        const limit = Number(rm.token_budget ?? FREE_ROADMAP_TOKEN_BUDGET);

        if (limit <= 0 || used + estimatedTokens > limit) {
          return {
            ok: false,
            response: NextResponse.json(
              {
                error: `This roadmap's AI token budget is used up (${used.toLocaleString()} / ${limit.toLocaleString()} tokens). Top up with Google Pay to continue.`,
                code: "ROADMAP_BUDGET_EXHAUSTED",
                roadmapId: effectiveRoadmapId,
                used,
                limit,
              },
              { status: 429 }
            ),
          };
        }
      }
    } catch (err) {
      console.warn("[requireAuthAndQuota] per-roadmap budget check notice:", err);
    }
  }

  return { ok: true, supabase, user, roadmapId: effectiveRoadmapId };
}

/**
 * Atomically deducts actual LLM token usage against the roadmap pool and records telemetry.
 */
export async function recordServerTokenUsage(
  supabase: SupabaseServerClient,
  userId: string,
  usage: TokenUsage,
  agentName: string,
  roadmapId?: string | null
): Promise<void> {
  const tokens = totalTokens(usage);
  if (tokens <= 0) return;

  try {
    if (roadmapId && UUID_RE.test(roadmapId)) {
      const admin = createAdminClient();
      if (admin) {
        await admin.rpc("consume_roadmap_tokens", {
          p_user_id: userId,
          p_roadmap_id: roadmapId,
          p_tokens: tokens,
        });
      }
    }

    await supabase.rpc("increment_token_budget", {
      p_user_id: userId,
      p_tokens: tokens,
    });

    await supabase.from("agent_execution_logs").insert({
      user_id: userId,
      agent_name: agentName,
      prompt_tokens: usage.promptTokens,
      completion_tokens: usage.completionTokens,
      latency_ms: 0,
      status: "success",
    });
  } catch (err) {
    console.warn(`[recordServerTokenUsage] ${agentName} logging notice:`, err);
  }
}
