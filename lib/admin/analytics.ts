/**
 * Admin analytics: who uses Daari and what roadmaps they make. Read with the service-role client,
 * and only after the caller passed isAdminUser. Totals are added up in Node, which is fine while
 * there are tens of thousands of rows; move them into SQL before that stops being true.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyGenre, type Genre } from "@/lib/admin/genre";

const DAY = 86_400_000;
/** India Standard Time is UTC+5:30 all year */
const IST_OFFSET = 5.5 * 3_600_000;
const PAGE = 1000;
const MAX_PAGES = 100;

export type RangeKey = "7d" | "30d" | "90d" | "all";
export const RANGES: Array<{ key: RangeKey; label: string; days: number | null }> = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
];

export function isRangeKey(v: unknown): v is RangeKey {
  return RANGES.some((r) => r.key === v);
}

export interface Period {
  /** Inclusive start; null means since the beginning */
  from: Date | null;
  /** Exclusive end */
  to: Date;
  /** The same length just before, for the change figures; null for all time */
  prevFrom: Date | null;
  label: string;
}

export function periodForRange(key: RangeKey, now = new Date()): Period {
  const r = RANGES.find((x) => x.key === key) ?? RANGES[1];
  if (r.days === null) return { from: null, to: now, prevFrom: null, label: r.label };
  const from = new Date(now.getTime() - r.days * DAY);
  return { from, to: now, prevFrom: new Date(from.getTime() - r.days * DAY), label: `Last ${r.label}` };
}

/** Monday 00:00 India time of the week holding `d`, as a Date */
export function istWeekStart(d: Date): Date {
  const shifted = new Date(d.getTime() + IST_OFFSET);
  const back = (shifted.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - back) - IST_OFFSET);
}

/** The last full Monday-to-Sunday week (India time) before `now` */
export function lastFullWeek(now = new Date()): Period {
  const to = istWeekStart(now);
  const from = new Date(to.getTime() - 7 * DAY);
  return { from, to, prevFrom: new Date(from.getTime() - 7 * DAY), label: "Last week" };
}

/** Calendar date (YYYY-MM-DD) in India time */
export function istDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET).toISOString().slice(0, 10);
}

// Raw rows

export interface UserRowIn {
  id: string;
  email: string | null;
  created_at: string;
  last_sign_in_at: string | null;
}
export interface RoadmapRowIn {
  id: string;
  user_id: string;
  title: string | null;
  domain_context: string | null;
  source_mode: string | null;
  tier: string | null;
  total_days: number | null;
  skill_level: string | null;
  tokens_used: number | null;
  created_at: string;
}
export interface OrderRowIn {
  user_id: string;
  purpose: string;
  amount_paise: number;
  status: string;
  paid_at: string | null;
  created_at: string;
}
export interface RawData {
  users: UserRowIn[];
  roadmaps: RoadmapRowIn[];
  orders: OrderRowIn[];
  /** Billing-exempt test accounts: listed, but left out of every count */
  testUserIds: Set<string>;
}

// Output

export interface Count {
  key: string;
  label: string;
  count: number;
}
export interface UserSummary {
  id: string;
  email: string;
  joinedAt: string;
  lastSignInAt: string | null;
  roadmaps: number;
  modes: string[];
  tokensUsed: number;
  paid: boolean;
  test: boolean;
}
export interface RoadmapSummary {
  id: string;
  title: string;
  goal: string;
  ownerEmail: string;
  genre: Genre;
  mode: string;
  tier: string;
  days: number;
  level: string;
  createdAt: string;
}
export interface Analytics {
  period: { from: string | null; to: string; label: string };
  people: { total: number; newInPeriod: number; newPrev: number | null; activeInPeriod: number; withRoadmap: number; paying: number };
  roadmaps: {
    total: number;
    inPeriod: number;
    prevPeriod: number | null;
    avgDays: number;
    byMode: Count[];
    byTier: Count[];
    byLevel: Count[];
    byGenre: Count[];
  };
  money: { paidOrders: number; newRoadmapOrders: number; topups: number; revenuePaise: number; prevRevenuePaise: number | null };
  weekly: Array<{ weekStart: string; count: number }>;
  users: UserSummary[];
  recent: RoadmapSummary[];
  testAccounts: number;
}

export const MODE_LABELS: Record<string, string> = { general: "General", syllabus: "Syllabus", materials: "Materials" };
export const TIER_LABELS: Record<string, string> = { free_trial: "Free", sprint: "Sprint", mastery: "Mastery", deep: "Deep Dive" };
const LEVEL_LABELS: Record<string, string> = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced", expert: "Expert" };

function within(iso: string | null | undefined, from: Date | null, to: Date): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && (from === null || t >= from.getTime()) && t < to.getTime();
}

/** Counts in a fixed order (known keys first, zeros kept), then anything unexpected */
function tally(values: string[], labels: Record<string, string>, keepOrder: boolean): Count[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const known = Object.keys(labels).map((key) => ({ key, label: labels[key], count: counts.get(key) ?? 0 }));
  const extra = [...counts.keys()]
    .filter((k) => !(k in labels))
    .map((key) => ({ key, label: key, count: counts.get(key) ?? 0 }));
  const all = [...known, ...extra];
  return keepOrder ? all : all.filter((c) => c.count > 0).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

const paidStatus = (o: OrderRowIn) => o.status === "paid" || o.status === "consumed";

export function summarize(data: RawData, period: Period, now = new Date(), recentLimit = 50): Analytics {
  const real = (userId: string) => !data.testUserIds.has(userId);
  const users = data.users.filter((u) => real(u.id));
  const roadmaps = data.roadmaps.filter((r) => real(r.user_id));
  const orders = data.orders.filter((o) => real(o.user_id) && paidStatus(o));
  const emailOf = new Map(data.users.map((u) => [u.id, u.email ?? "(no email)"]));

  const inPeriod = roadmaps.filter((r) => within(r.created_at, period.from, period.to));
  const prev = period.prevFrom && period.from ? roadmaps.filter((r) => within(r.created_at, period.prevFrom, period.from!)) : null;
  const makersInPeriod = new Set(inPeriod.map((r) => r.user_id));

  const periodOrders = orders.filter((o) => within(o.paid_at ?? o.created_at, period.from, period.to));
  const prevOrders =
    period.prevFrom && period.from ? orders.filter((o) => within(o.paid_at ?? o.created_at, period.prevFrom, period.from!)) : null;

  // Weekly series: the 12 India-time weeks up to and including this one
  const thisWeek = istWeekStart(now).getTime();
  const weekly = Array.from({ length: 12 }, (_, i) => {
    const start = new Date(thisWeek - (11 - i) * 7 * DAY);
    const end = new Date(start.getTime() + 7 * DAY);
    return { weekStart: istDate(start), count: roadmaps.filter((r) => within(r.created_at, start, end)).length };
  });

  // People table (test accounts included and marked)
  const byUser = new Map<string, RoadmapRowIn[]>();
  for (const r of data.roadmaps) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  const payers = new Set(data.orders.filter(paidStatus).map((o) => o.user_id));
  const lastActive = (u: UserRowIn) =>
    Math.max(Date.parse(u.last_sign_in_at ?? "") || 0, ...(byUser.get(u.id) ?? []).map((r) => Date.parse(r.created_at) || 0), Date.parse(u.created_at) || 0);
  const userRows: UserSummary[] = [...data.users]
    .sort((a, b) => lastActive(b) - lastActive(a))
    .map((u) => {
      const own = byUser.get(u.id) ?? [];
      return {
        id: u.id,
        email: u.email ?? "(no email)",
        joinedAt: u.created_at,
        lastSignInAt: u.last_sign_in_at,
        roadmaps: own.length,
        modes: [...new Set(own.map((r) => r.source_mode || "general"))],
        tokensUsed: own.reduce((s, r) => s + (Number(r.tokens_used) || 0), 0),
        paid: payers.has(u.id),
        test: data.testUserIds.has(u.id),
      };
    });

  const recent: RoadmapSummary[] = [...inPeriod]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, recentLimit)
    .map((r) => ({
      id: r.id,
      title: r.title ?? "",
      goal: r.domain_context ?? "",
      ownerEmail: emailOf.get(r.user_id) ?? "(deleted user)",
      genre: classifyGenre(r.domain_context, r.title),
      mode: r.source_mode || "general",
      tier: r.tier || "free_trial",
      days: Number(r.total_days) || 0,
      level: r.skill_level || "intermediate",
      createdAt: r.created_at,
    }));

  return {
    period: { from: period.from?.toISOString() ?? null, to: period.to.toISOString(), label: period.label },
    people: {
      total: users.length,
      newInPeriod: users.filter((u) => within(u.created_at, period.from, period.to)).length,
      newPrev: period.prevFrom && period.from ? users.filter((u) => within(u.created_at, period.prevFrom, period.from!)).length : null,
      activeInPeriod: users.filter((u) => within(u.last_sign_in_at, period.from, period.to) || makersInPeriod.has(u.id)).length,
      withRoadmap: new Set(roadmaps.map((r) => r.user_id)).size,
      paying: new Set(orders.map((o) => o.user_id)).size,
    },
    roadmaps: {
      total: roadmaps.length,
      inPeriod: inPeriod.length,
      prevPeriod: prev ? prev.length : null,
      avgDays: inPeriod.length ? Math.round((inPeriod.reduce((s, r) => s + (Number(r.total_days) || 0), 0) / inPeriod.length) * 10) / 10 : 0,
      byMode: tally(inPeriod.map((r) => r.source_mode || "general"), MODE_LABELS, true),
      byTier: tally(inPeriod.map((r) => r.tier || "free_trial"), TIER_LABELS, true),
      byLevel: tally(inPeriod.map((r) => r.skill_level || "intermediate"), LEVEL_LABELS, true),
      byGenre: tally(inPeriod.map((r) => classifyGenre(r.domain_context, r.title)), {}, false),
    },
    money: {
      paidOrders: periodOrders.length,
      newRoadmapOrders: periodOrders.filter((o) => o.purpose === "new_roadmap").length,
      topups: periodOrders.filter((o) => o.purpose === "topup").length,
      revenuePaise: periodOrders.reduce((s, o) => s + (Number(o.amount_paise) || 0), 0),
      prevRevenuePaise: prevOrders ? prevOrders.reduce((s, o) => s + (Number(o.amount_paise) || 0), 0) : null,
    },
    weekly,
    users: userRows,
    recent,
    testAccounts: data.testUserIds.size,
  };
}

async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(i * PAGE, i * PAGE + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/** Reads everything the analytics need. Service-role client only. */
export async function loadRawData(admin: SupabaseClient): Promise<RawData> {
  const listUsers = async (): Promise<UserRowIn[]> => {
    const out: UserRowIn[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE });
      if (error) throw new Error(error.message);
      out.push(
        ...data.users.map((u) => ({ id: u.id, email: u.email ?? null, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at ?? null }))
      );
      if (data.users.length < PAGE) break;
    }
    return out;
  };

  const [users, roadmaps, orders, exempt] = await Promise.all([
    listUsers(),
    readAll<RoadmapRowIn>((a, b) =>
      admin
        .from("roadmaps")
        .select("id, user_id, title, domain_context, source_mode, tier, total_days, skill_level, tokens_used, created_at")
        .order("created_at", { ascending: true })
        .range(a, b)
    ),
    readAll<OrderRowIn>((a, b) =>
      admin
        .from("roadmap_orders")
        .select("user_id, purpose, amount_paise, status, paid_at, created_at")
        .in("status", ["paid", "consumed"])
        .order("created_at", { ascending: true })
        .range(a, b)
    ),
    readAll<{ id: string }>((a, b) => admin.from("profiles").select("id").eq("billing_exempt", true).range(a, b)),
  ]);
  return { users, roadmaps, orders, testUserIds: new Set(exempt.map((p) => p.id)) };
}

export async function loadAnalytics(admin: SupabaseClient, period: Period, now = new Date()): Promise<Analytics> {
  return summarize(await loadRawData(admin), period, now);
}
