import { NextRequest, NextResponse } from "next/server";
import { cleanDeep } from "@/lib/security/content-clean";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkSameOrigin } from "@/lib/billing/razorpay";
import { assertSafeUserContent, ContentPolicyError } from "@/lib/security/safety";
import { resolveRoadmapCreationEntitlement } from "@/lib/server-auth";
import { isSourceMode, SOURCE_TIER_LIMITS, type SourceMode } from "@/lib/sources/limits";
import { isSourcesError, loadRoadmapSources, type RoadmapSources } from "@/lib/sources/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    return NextResponse.json({ error: "Please sign in to create a roadmap." }, { status: 401 });
  }

  let body: {
    domain?: string;
    totalDays?: number;
    dailyHours?: number;
    skillLevel?: string;
    metadata?: Record<string, unknown>;
    orderId?: string | null;
    initialTokensUsed?: number;
    sourceMode?: string;
    sourceIds?: unknown;
  };
  try {
    body = cleanDeep(await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const domain = typeof body.domain === "string" ? body.domain.trim().slice(0, 220) : "";
  const totalDays = Math.max(1, Math.min(90, Math.round(Number(body.totalDays) || 7)));
  const dailyHours = Math.max(0.5, Math.min(12, Number(body.dailyHours) || 2));
  const skillLevel = typeof body.skillLevel === "string" ? body.skillLevel.trim().slice(0, 40) || "intermediate" : "intermediate";
  const initialTokensUsed = Math.max(0, Math.round(Number(body.initialTokensUsed) || 0));
  const orderId = typeof body.orderId === "string" && UUID_RE.test(body.orderId.trim()) ? body.orderId.trim() : null;

  if (!domain) {
    return NextResponse.json({ error: "Subject is required." }, { status: 400 });
  }

  try {
    assertSafeUserContent({ domain, skillLevel, metadata: body.metadata });
  } catch (err) {
    if (err instanceof ContentPolicyError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    throw err;
  }

  const ent = await resolveRoadmapCreationEntitlement(supabase, user.id, totalDays, orderId);
  if (!ent.ok) {
    return NextResponse.json({ error: ent.error, code: ent.code }, { status: ent.status });
  }

  const admin = createAdminClient();
  const writer = admin ?? supabase;

  // Files behind a syllabus or materials roadmap: checked before any free slot or order is used
  const sourceMode: SourceMode = isSourceMode(body.sourceMode) ? body.sourceMode : "general";
  let sources: RoadmapSources | null = null;
  if (sourceMode !== "general") {
    if (!admin) return NextResponse.json({ error: "File-based roadmaps are not available right now." }, { status: 503 });
    const loaded = await loadRoadmapSources(admin, user.id, sourceMode, body.sourceIds, ent.entitlement.tier);
    if (isSourcesError(loaded)) return NextResponse.json({ error: loaded.error, code: loaded.code }, { status: loaded.status });
    sources = loaded;
  }

  if (ent.entitlement.isFreeTrial) {
    if (admin) {
      const { data: claimed, error: claimError } = await admin.rpc("claim_free_roadmap_slot", { p_user_id: user.id });
      if (claimError) {
        console.error("[/api/roadmap/provision] free slot claim failed:", claimError.message);
        return NextResponse.json(
          { error: "Could not check your free roadmap. Please try again.", code: "PROVISION_FAILED" },
          { status: 503 }
        );
      }
      if (claimed !== true) {
        return NextResponse.json(
          {
            error: "Your free first roadmap has already been claimed. Pay via Google Pay to create another.",
            code: "PAYMENT_REQUIRED",
          },
          { status: 402 }
        );
      }
    }
  } else if (!ent.entitlement.billingExempt && (!admin || !ent.entitlement.orderId)) {
    return NextResponse.json(
      { error: "Server configuration required to provision a paid roadmap order." },
      { status: 503 }
    );
  }

  const insertPayload: Record<string, unknown> = {
    user_id: user.id,
    title: `${totalDays}-Day Intensive: ${domain}`,
    domain_context: domain,
    total_days: totalDays,
    daily_hours_commitment: dailyHours,
    skill_level: skillLevel,
    status: "active",
    metadata: body.metadata ?? {},
    tier: ent.entitlement.tier,
    token_budget: ent.entitlement.tokenBudget,
    tokens_used: initialTokensUsed,
    is_free_trial: ent.entitlement.isFreeTrial,
    order_id: ent.entitlement.orderId,
    // Only sent when needed, so ordinary roadmaps keep working before the sources migration is applied
    ...(sourceMode !== "general" ? { source_mode: sourceMode } : {}),
  };

  let inserted = await writer.from("roadmaps").insert(insertPayload).select().single();

  // Compatibility fallback if 20261201180000_gpay_roadmap_orders.sql hasn't been pasted yet
  // (never for file-based roadmaps: those need the newer columns)
  if (!sources && inserted.error && /column .* of relation "roadmaps" does not exist/i.test(inserted.error.message)) {
    inserted = await writer
      .from("roadmaps")
      .insert({
        user_id: user.id,
        title: `${totalDays}-Day Intensive: ${domain}`,
        domain_context: domain,
        total_days: totalDays,
        daily_hours_commitment: dailyHours,
        skill_level: skillLevel,
        status: "active",
        metadata: body.metadata ?? {},
      })
      .select()
      .single();
  }

  if (inserted.error || !inserted.data) {
    const msg = inserted.error?.message || "Failed to provision roadmap.";
    const isPayment = /PAYMENT_REQUIRED/i.test(msg);
    return NextResponse.json({ error: msg, code: isPayment ? "PAYMENT_REQUIRED" : "PROVISION_FAILED" }, { status: isPayment ? 402 : 500 });
  }

  if (admin && ent.entitlement.orderId) {
    const { data: consumedBudget } = await admin.rpc("consume_paid_roadmap_order", {
      p_user_id: user.id,
      p_order_id: ent.entitlement.orderId,
      p_roadmap_id: inserted.data.id,
    });
    if (!consumedBudget || Number(consumedBudget) <= 0) {
      await admin.from("roadmaps").delete().eq("id", inserted.data.id);
      return NextResponse.json(
        { error: "Paid order was already redeemed.", code: "PAYMENT_REQUIRED" },
        { status: 402 }
      );
    }
  }

  let sourceWarning: string | null = null;
  if (admin && sources) {
    sourceWarning = await attachSources(admin, user.id, String(inserted.data.id), sources, ent.entitlement.tier);
  }

  return NextResponse.json({ roadmap: inserted.data, sourceWarning });
}

/** Moves the files into the roadmap and trims scanned pages to what the tier pays for */
async function attachSources(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  userId: string,
  roadmapId: string,
  sources: RoadmapSources,
  tier: keyof typeof SOURCE_TIER_LIMITS
): Promise<string | null> {
  const ids = sources.sources.map((s) => s.id);
  const { data: attached } = await admin
    .from("learning_sources")
    .update({ roadmap_id: roadmapId, updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .in("id", ids)
    .is("roadmap_id", null)
    .select("id");
  let warning: string | null = (attached?.length ?? 0) < ids.length ? "Some files could not be added to this roadmap." : null;

  if (sources.mode === "materials") {
    let allowance = SOURCE_TIER_LIMITS[tier].visionPages;
    for (const s of sources.sources) {
      if (!s.vision_pages.length) continue;
      const keep = s.vision_pages.slice(0, Math.max(0, allowance));
      allowance -= keep.length;
      if (keep.length < s.vision_pages.length) {
        warning = "Some scanned pages are beyond what this tier reads, and were skipped.";
        await admin
          .from("learning_sources")
          .update({ vision_pages: keep, notes: [...s.notes, `${s.vision_pages.length - keep.length} scanned pages were skipped (tier limit).`].slice(0, 12) })
          .eq("id", s.id)
          .eq("user_id", userId);
      }
    }
  }
  return warning;
}
