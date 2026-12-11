import { createAdminClient } from "@/lib/supabase/admin";
import { checkAndRecordVelocity } from "@/lib/security/rate-limit";
import {
  canonicalizeEmail,
  extractSubnetPrefix,
  hmacSignal,
} from "@/lib/security/signals";

export type RiskBand = "low" | "medium" | "high";

export const SCORE_WEIGHTS = {
  REPEAT_CANONICAL_EMAIL: 28,
  DISPOSABLE_EMAIL: 25,
  RELAY_EMAIL: 10,
  PLUS_ALIAS_EMAIL: 8,
  REPEAT_DEVICE: 22,
  REPEAT_PAYMENT_FP: 34,
  REPEAT_IP: 8,
  VELOCITY_BURST: 19,
  PAST_QUOTA_ABUSE: 14,
} as const;

export const RISK_THRESHOLDS = {
  MEDIUM_MIN: 31,
  HIGH_MIN: 67,
} as const;

export const BAND_MONTHLY_TOKENS: Record<RiskBand, number> = {
  low: 250000,
  medium: 40000, // Starter cap once email verified; upgrades after clean usage
  high: 0, // Must verify/upgrade to Pro via Stripe
};

export interface RiskSignalEvidence {
  canonicalEmailMatch: boolean;
  disposableEmail: boolean;
  relayEmail: boolean;
  plusAlias: boolean;
  deviceMatch: boolean;
  ipMatch: boolean;
  velocityBurst: boolean;
  pastAbuseHistory: boolean;
  paymentFpMatch: boolean;
}

export interface RiskAssessment {
  score: number;
  band: RiskBand;
  recommendedMonthlyTokens: number;
  reasons: string[];
  evidence: RiskSignalEvidence;
  hashes: {
    canonicalEmailHash: string;
    deviceHash: string | null;
    ipHash: string;
    subnetHash: string;
    paymentFpHash: string | null;
  };
}

export function classifyRiskBand(score: number): RiskBand {
  if (score >= RISK_THRESHOLDS.HIGH_MIN) return "high";
  if (score >= RISK_THRESHOLDS.MEDIUM_MIN) return "medium";
  return "low";
}

/** Pure deterministic scorer (easy to unit test without DB) */
export function computeRiskScore(evidence: RiskSignalEvidence): {
  score: number;
  band: RiskBand;
  recommendedMonthlyTokens: number;
  reasons: string[];
} {
  let score = 0;
  const reasons: string[] = [];

  if (evidence.canonicalEmailMatch) {
    score += SCORE_WEIGHTS.REPEAT_CANONICAL_EMAIL;
    reasons.push("Canonical email matches an existing account");
  }
  if (evidence.disposableEmail) {
    score += SCORE_WEIGHTS.DISPOSABLE_EMAIL;
    reasons.push("Disposable email provider detected");
  }
  if (evidence.relayEmail) {
    score += SCORE_WEIGHTS.RELAY_EMAIL;
    reasons.push("Email relay domain detected");
  }
  if (evidence.plusAlias) {
    score += SCORE_WEIGHTS.PLUS_ALIAS_EMAIL;
    reasons.push("Subaddressed (+) email alias");
  }
  if (evidence.deviceMatch) {
    score += SCORE_WEIGHTS.REPEAT_DEVICE;
    reasons.push("Same device fingerprint already claimed a free tier");
  }
  if (evidence.paymentFpMatch) {
    score += SCORE_WEIGHTS.REPEAT_PAYMENT_FP;
    reasons.push("Payment fingerprint reused across prior accounts");
  }
  if (evidence.ipMatch) {
    score += SCORE_WEIGHTS.REPEAT_IP;
    reasons.push("Shared IP has prior free-tier signups");
  }
  if (evidence.velocityBurst) {
    score += SCORE_WEIGHTS.VELOCITY_BURST;
    reasons.push("Elevated signup velocity from this IP or device");
  }
  if (evidence.pastAbuseHistory) {
    score += SCORE_WEIGHTS.PAST_QUOTA_ABUSE;
    reasons.push("Linked signals match prior quota-exhausted accounts");
  }

  const band = classifyRiskBand(score);
  return {
    score,
    band,
    recommendedMonthlyTokens: BAND_MONTHLY_TOKENS[band],
    reasons,
  };
}

/**
 * Evaluates all 6 signals for a signup / first-time OAuth login using privacy-safe HMAC hashes.
 */
export async function assessSignupRisk(params: {
  email: string;
  clientIp: string;
  deviceFingerprint?: string | null;
  paymentFingerprint?: string | null;
  excludeUserId?: string | null;
}): Promise<RiskAssessment> {
  const emailInfo = canonicalizeEmail(params.email);
  const canonicalEmailHash = hmacSignal("email", emailInfo.canonical);
  const ipHash = hmacSignal("ip", params.clientIp);
  const subnetHash = hmacSignal("subnet", extractSubnetPrefix(params.clientIp));
  const deviceHash = params.deviceFingerprint ? hmacSignal("device", params.deviceFingerprint) : null;
  const paymentFpHash = params.paymentFingerprint ? hmacSignal("card", params.paymentFingerprint) : null;

  const evidence: RiskSignalEvidence = {
    canonicalEmailMatch: false,
    disposableEmail: emailInfo.isDisposable,
    relayEmail: emailInfo.isRelay,
    plusAlias: emailInfo.hasPlusAlias,
    deviceMatch: false,
    ipMatch: false,
    velocityBurst: false,
    pastAbuseHistory: false,
    paymentFpMatch: false,
  };

  // Check signup velocity in 1h window (does not record a hit yet until signup proceeds)
  const [ipVel, devVel] = await Promise.all([
    checkAndRecordVelocity({
      eventType: "signup",
      ipHash,
      limit: 5,
      windowMs: 60 * 60 * 1000,
      recordHit: false,
    }),
    deviceHash
      ? checkAndRecordVelocity({
          eventType: "signup",
          deviceHash,
          limit: 3,
          windowMs: 60 * 60 * 1000,
          recordHit: false,
        })
      : Promise.resolve({ allowed: true, count: 0, retryAfterSeconds: 0 }),
  ]);

  if (!ipVel.allowed || !devVel.allowed || ipVel.count >= 4 || devVel.count >= 2) {
    evidence.velocityBurst = true;
  }

  const admin = createAdminClient();
  if (admin) {
    try {
      const filters = [`canonical_email_hash.eq.${canonicalEmailHash}`, `ip_hash.eq.${ipHash}`];
      if (deviceHash) filters.push(`device_hash.eq.${deviceHash}`);
      if (paymentFpHash) filters.push(`payment_fp_hash.eq.${paymentFpHash}`);

      const { data: matches } = await admin
        .from("security_risk_profiles")
        .select("user_id, canonical_email_hash, device_hash, ip_hash, payment_fp_hash, risk_band")
        .or(filters.join(","))
        .limit(20);

      const priorMatches = (matches ?? []).filter((m) => m.user_id !== params.excludeUserId);
      const matchedUserIds = priorMatches.map((m) => m.user_id);

      for (const m of priorMatches) {
        if (m.canonical_email_hash === canonicalEmailHash) evidence.canonicalEmailMatch = true;
        if (deviceHash && m.device_hash === deviceHash) evidence.deviceMatch = true;
        if (m.ip_hash === ipHash) evidence.ipMatch = true;
        if (paymentFpHash && m.payment_fp_hash === paymentFpHash) evidence.paymentFpMatch = true;
        if (m.risk_band === "high") evidence.pastAbuseHistory = true;
      }

      if (!evidence.pastAbuseHistory && matchedUserIds.length > 0) {
        const { data: budgets } = await admin
          .from("token_budgets")
          .select("tokens_used_current_cycle, max_tokens_monthly")
          .in("user_id", matchedUserIds);

        for (const b of budgets ?? []) {
          const maxT = Number(b.max_tokens_monthly ?? 250000);
          const usedT = Number(b.tokens_used_current_cycle ?? 0);
          if (maxT > 0 && usedT / maxT >= 0.8) {
            evidence.pastAbuseHistory = true;
            break;
          }
        }
      }
    } catch (err) {
      console.warn("[assessSignupRisk] DB signal lookup notice:", err);
    }
  }

  const scored = computeRiskScore(evidence);
  return {
    ...scored,
    evidence,
    hashes: {
      canonicalEmailHash,
      deviceHash,
      ipHash,
      subnetHash,
      paymentFpHash,
    },
  };
}

/** Persists risk profile + provisions risk-calibrated free token budget via service_role */
export async function persistRiskAssessment(params: {
  userId: string;
  assessment: RiskAssessment;
  emailVerified: boolean;
}): Promise<void> {
  const admin = createAdminClient();
  if (!admin) return;

  const { userId, assessment, emailVerified } = params;
  // Unverified medium-risk accounts wait for email confirmation before getting starter tokens
  const effectiveTokens =
    assessment.band === "medium" && !emailVerified ? 0 : assessment.recommendedMonthlyTokens;

  try {
    await admin.from("security_risk_profiles").upsert(
      {
        user_id: userId,
        canonical_email_hash: assessment.hashes.canonicalEmailHash,
        device_hash: assessment.hashes.deviceHash,
        ip_hash: assessment.hashes.ipHash,
        subnet_hash: assessment.hashes.subnetHash,
        payment_fp_hash: assessment.hashes.paymentFpHash,
        risk_score: assessment.score,
        risk_band: assessment.band,
        signals: {
          reasons: assessment.reasons,
          evidence: assessment.evidence,
        },
        email_verified: emailVerified,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );

    await admin.rpc("apply_risk_token_budget", {
      p_user_id: userId,
      p_max_tokens: effectiveTokens,
    });
  } catch (err) {
    console.warn("[persistRiskAssessment] notice:", err);
  }
}
