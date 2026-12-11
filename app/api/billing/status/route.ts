import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isRazorpayConfigured } from "@/lib/billing/razorpay";
import { FREE_ROADMAP_TOKEN_BUDGET, ORDERED_PAID_TIERS } from "@/lib/billing/tiers";

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  }

  let freeRoadmapAvailable = true;
  let roadmapsList: Array<{
    id: string;
    title: string;
    domain_context: string;
    total_days: number;
    tier: string;
    token_budget: number;
    tokens_used: number;
    is_free_trial: boolean;
    created_at: string;
  }> = [];

  // Read roadmaps (selecting base columns first, plus per-roadmap quota columns if migration is applied)
  const rmExtended = await supabase
    .from("roadmaps")
    .select("id, title, domain_context, total_days, tier, token_budget, tokens_used, is_free_trial, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (!rmExtended.error && rmExtended.data) {
    roadmapsList = rmExtended.data.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      domain_context: String(r.domain_context),
      total_days: Number(r.total_days ?? 0),
      tier: typeof r.tier === "string" ? r.tier : "free_trial",
      token_budget: Number(r.token_budget ?? FREE_ROADMAP_TOKEN_BUDGET),
      tokens_used: Number(r.tokens_used ?? 0),
      is_free_trial: Boolean(r.is_free_trial),
      created_at: String(r.created_at),
    }));
  } else {
    const rmFallback = await supabase
      .from("roadmaps")
      .select("id, title, domain_context, total_days, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    roadmapsList = (rmFallback.data ?? []).map((r) => ({
      id: String(r.id),
      title: String(r.title),
      domain_context: String(r.domain_context),
      total_days: Number(r.total_days ?? 0),
      tier: "free_trial",
      token_budget: FREE_ROADMAP_TOKEN_BUDGET,
      tokens_used: 0,
      is_free_trial: true,
      created_at: String(r.created_at),
    }));
  }

  // Check free_roadmap_claimed on profiles (fallback to roadmapsList.length === 0)
  const profileRes = await supabase
    .from("profiles")
    .select("free_roadmap_claimed")
    .eq("id", user.id)
    .maybeSingle();

  if (!profileRes.error && profileRes.data && typeof profileRes.data.free_roadmap_claimed === "boolean") {
    freeRoadmapAvailable = !profileRes.data.free_roadmap_claimed;
  } else {
    freeRoadmapAvailable = roadmapsList.length === 0;
  }

  // Check risk restriction + free token budget via admin if available
  let riskRestricted = false;
  let freeRoadmapTokens = FREE_ROADMAP_TOKEN_BUDGET;
  const admin = createAdminClient();
  if (admin) {
    const [{ data: riskRow }, { data: budgetRow }] = await Promise.all([
      admin.from("security_risk_profiles").select("risk_band").eq("user_id", user.id).maybeSingle(),
      admin.from("token_budgets").select("max_tokens_monthly").eq("user_id", user.id).maybeSingle(),
    ]);
    if (riskRow?.risk_band === "high") {
      riskRestricted = true;
      freeRoadmapAvailable = false;
      freeRoadmapTokens = 0;
    } else if (riskRow?.risk_band === "medium" && typeof budgetRow?.max_tokens_monthly === "number") {
      freeRoadmapTokens = budgetRow.max_tokens_monthly;
      if (freeRoadmapTokens <= 0) {
        riskRestricted = true;
        freeRoadmapAvailable = false;
      }
    }
  }

  // Read GPay orders if migration applied
  let orders: Array<Record<string, unknown>> = [];
  const ordersRes = await supabase
    .from("roadmap_orders")
    .select("id, roadmap_id, purpose, tier, token_budget, amount_paise, status, paid_at, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(20);
  if (!ordersRes.error && ordersRes.data) {
    orders = ordersRes.data;
  }

  const unusedPaidOrder = orders.find((o) => o.purpose === "new_roadmap" && o.status === "paid") ?? null;

  return NextResponse.json({
    freeRoadmapAvailable,
    freeRoadmapTokens,
    riskRestricted,
    emailVerified: Boolean(user.email_confirmed_at),
    razorpayConfigured: isRazorpayConfigured(),
    tiers: ORDERED_PAID_TIERS,
    roadmaps: roadmapsList,
    orders,
    unusedPaidOrder,
  });
}
