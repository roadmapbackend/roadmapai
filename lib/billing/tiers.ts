export type PaidRoadmapTier = "sprint" | "mastery" | "deep";
export type RoadmapTier = "free_trial" | PaidRoadmapTier;

export interface RoadmapTierConfig {
  id: PaidRoadmapTier;
  name: string;
  tokenBudget: number;
  amountPaise: number;
  displayPrice: string;
  recommendedDays: string;
  badge?: string;
  description: string;
}

export const ROADMAP_TIERS: Record<PaidRoadmapTier, RoadmapTierConfig> = {
  sprint: {
    id: "sprint",
    name: "Sprint",
    tokenBudget: 75_000,
    amountPaise: 9_900,
    displayPrice: "₹99",
    recommendedDays: "3–7 days",
    description: "Focused short-term crash course and core lessons.",
  },
  mastery: {
    id: "mastery",
    name: "Mastery",
    tokenBudget: 260_000,
    amountPaise: 14_900,
    displayPrice: "₹149",
    recommendedDays: "14–30 days",
    badge: "Most popular",
    description: "Balanced curriculum with full lessons and Socratic coaching.",
  },
  deep: {
    id: "deep",
    name: "Deep Dive",
    tokenBudget: 600_000,
    amountPaise: 26_900,
    displayPrice: "₹269",
    recommendedDays: "45–90+ days",
    description: "Heavy multi-month roadmap with high daily study depth and remediation.",
  },
};

/** Allowance of the one free roadmap. Also enforced by protect_roadmap_billing_columns() in the database. */
export const FREE_ROADMAP_TOKEN_BUDGET = 25_000;
/** Longest free roadmap, matching Sprint's recommended length */
export const FREE_ROADMAP_MAX_DAYS = 7;

export const ORDERED_PAID_TIERS: RoadmapTierConfig[] = [
  ROADMAP_TIERS.sprint,
  ROADMAP_TIERS.mastery,
  ROADMAP_TIERS.deep,
];

export function isPaidRoadmapTier(value: unknown): value is PaidRoadmapTier {
  return value === "sprint" || value === "mastery" || value === "deep";
}

export function recommendTierForSchedule(days: number, dailyHours: number): PaidRoadmapTier {
  const totalStudyHours = Math.max(1, days) * Math.max(0.5, dailyHours);
  if (totalStudyHours <= 15) return "sprint";
  if (totalStudyHours <= 70) return "mastery";
  return "deep";
}
