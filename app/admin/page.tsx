import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdminUser } from "@/lib/admin/access";
import {
  isRangeKey,
  loadAnalytics,
  MODE_LABELS,
  periodForRange,
  RANGES,
  TIER_LABELS,
  type Count,
  type RangeKey,
} from "@/lib/admin/analytics";
import { UsersTable } from "./users-table";
import { cn } from "@/lib/utils";

// Always rendered for the signed-in admin; never prerendered or shared from a cache
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin | Daari",
  robots: { index: false, follow: false },
};

const number = new Intl.NumberFormat("en-IN");
const inr = (paise: number) => `₹${number.format(Math.round(paise / 100))}`;
const dateFmt = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });

function Change({ now, before }: { now: number; before: number | null }) {
  if (before === null) return null;
  const d = now - before;
  return (
    <span className={cn("text-xs font-medium", d > 0 ? "text-emerald-600 dark:text-emerald-400" : d < 0 ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>
      {d === 0 ? "no change" : `${d > 0 ? "+" : "−"}${number.format(Math.abs(d))}`} vs period before
    </span>
  );
}

function Tile({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-card/60 p-4">
      <p className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-1 text-3xl font-black tracking-tight text-foreground">{value}</p>
      <div className="mt-0.5 min-h-4 text-xs text-muted-foreground">{children}</div>
    </div>
  );
}

function BarList({ title, counts, total, empty = "Nothing in this period" }: { title: string; counts: Count[]; total: number; empty?: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card/60 p-4">
      <h3 className="mb-3 text-sm font-bold text-foreground">{title}</h3>
      {total === 0 || counts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-2.5">
          {counts.map((c) => {
            const pct = total ? Math.round((c.count / total) * 100) : 0;
            return (
              <li key={c.key}>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="truncate text-foreground">{c.label}</span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">
                    {number.format(c.count)} · {pct}%
                  </span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-foreground/10">
                  <div className="h-1.5 rounded-full bg-orange-500" style={{ width: `${c.count ? Math.max(2, pct) : 0}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function WeeklyChart({ weeks }: { weeks: Array<{ weekStart: string; count: number }> }) {
  const max = Math.max(1, ...weeks.map((w) => w.count));
  const label = (w: { weekStart: string }) => shortDate.format(new Date(`${w.weekStart}T00:00:00+05:30`));
  return (
    <div className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-bold text-foreground">Roadmaps made per week</h3>
        <span className="text-xs text-muted-foreground">last 12 weeks · weeks start Monday, India time</span>
      </div>
      <ol className="flex items-end gap-1 sm:gap-2" aria-label="Roadmaps made per week, last 12 weeks">
        {weeks.map((w) => (
          <li key={w.weekStart} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`Week of ${label(w)}: ${w.count}`}>
            <span className="h-4 text-[11px] font-semibold leading-4 text-foreground">{w.count || ""}</span>
            <div className="relative h-28 w-full rounded-md bg-foreground/[0.05] sm:h-36">
              <div
                className="absolute inset-x-0 bottom-0 rounded-md bg-orange-500"
                style={{ height: w.count ? `${Math.max(4, (w.count / max) * 100)}%` : 0 }}
              />
            </div>
            <span className="w-full truncate text-center text-[9px] leading-3 text-muted-foreground sm:text-[11px]">{label(w)}</span>
            <span className="sr-only">{`${w.count} roadmap${w.count === 1 ? "" : "s"}`}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Anyone but an admin sees the ordinary "not found" page
  if (!isAdminUser(user)) notFound();

  const admin = createAdminClient();
  const sp = await searchParams;
  const range: RangeKey = isRangeKey(sp.range) ? sp.range : "30d";

  let analytics: Awaited<ReturnType<typeof loadAnalytics>> | null = null;
  if (admin) {
    try {
      analytics = await loadAnalytics(admin, periodForRange(range));
    } catch (err) {
      console.error("[admin] analytics failed:", err instanceof Error ? err.message : err);
    }
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-background font-sans text-foreground">
      <main className="mx-auto max-w-6xl px-5 pb-24 pt-24 sm:px-10 md:pt-44">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-orange-600 dark:text-orange-400">Admin</p>
            <h1 className="text-4xl font-black tracking-[-0.03em] sm:text-5xl">Daari analytics</h1>
          </div>
          <nav aria-label="Period" className="flex flex-wrap gap-1.5 rounded-full border border-border bg-card/60 p-1">
            {RANGES.map((r) => (
              <Link
                key={r.key}
                href={`/admin?range=${r.key}`}
                aria-current={r.key === range ? "page" : undefined}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                  r.key === range ? "bg-orange-500 text-black" : "text-muted-foreground hover:text-foreground"
                )}
              >
                {r.label}
              </Link>
            ))}
          </nav>
        </div>

        {!analytics ? (
          <p className="rounded-2xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-300">
            The analytics could not be loaded. Check that the server has its service-role key, then reload.
          </p>
        ) : (
          <div className="space-y-10">
            <section aria-label="Summary" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <Tile label="Users" value={number.format(analytics.people.total)}>
                +{number.format(analytics.people.newInPeriod)} new
              </Tile>
              <Tile label="Active users" value={number.format(analytics.people.activeInPeriod)}>
                signed in or built a roadmap
              </Tile>
              <Tile label="Roadmaps made" value={number.format(analytics.roadmaps.inPeriod)}>
                <Change now={analytics.roadmaps.inPeriod} before={analytics.roadmaps.prevPeriod} />
              </Tile>
              <Tile label="Paid roadmaps" value={number.format(analytics.money.newRoadmapOrders)}>
                {number.format(analytics.money.topups)} top-up{analytics.money.topups === 1 ? "" : "s"}
              </Tile>
              <Tile label="Revenue" value={inr(analytics.money.revenuePaise)}>
                {analytics.money.prevRevenuePaise !== null && `${inr(analytics.money.prevRevenuePaise)} period before`}
              </Tile>
            </section>

            <p className="-mt-6 text-xs text-muted-foreground">
              {analytics.period.label}
              {analytics.period.from && ` (${dateFmt.format(new Date(analytics.period.from))} – today)`} · all time: {number.format(analytics.roadmaps.total)} roadmaps,{" "}
              {number.format(analytics.people.withRoadmap)} people with a roadmap, {number.format(analytics.people.paying)} paying ·{" "}
              {analytics.testAccounts} test account{analytics.testAccounts === 1 ? "" : "s"} left out of the numbers
            </p>

            <WeeklyChart weeks={analytics.weekly} />

            <section aria-label="Roadmap breakdown" className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              <BarList title="Type" counts={analytics.roadmaps.byMode} total={analytics.roadmaps.inPeriod} />
              <BarList title="Tier" counts={analytics.roadmaps.byTier} total={analytics.roadmaps.inPeriod} />
              <BarList title="Level" counts={analytics.roadmaps.byLevel} total={analytics.roadmaps.inPeriod} />
              <div className="md:col-span-2 lg:col-span-3">
                <BarList title="Genres" counts={analytics.roadmaps.byGenre} total={analytics.roadmaps.inPeriod} />
              </div>
            </section>

            <section aria-labelledby="people-h">
              <h2 id="people-h" className="mb-3 text-xl font-black tracking-tight">
                People <span className="text-sm font-medium text-muted-foreground">({number.format(analytics.users.length)})</span>
              </h2>
              <UsersTable users={analytics.users} modeLabels={MODE_LABELS} />
            </section>

            <section aria-labelledby="recent-h">
              <h2 id="recent-h" className="mb-3 text-xl font-black tracking-tight">
                Recent roadmaps <span className="text-sm font-medium text-muted-foreground">({analytics.period.label.toLowerCase()}, latest 50)</span>
              </h2>
              {analytics.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">No roadmaps in this period.</p>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-border">
                  <table className="w-full min-w-[760px] text-left text-sm">
                    <thead className="bg-card/80 text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5 font-medium">Goal</th>
                        <th className="px-3 py-2.5 font-medium">By</th>
                        <th className="px-3 py-2.5 font-medium">Genre</th>
                        <th className="px-3 py-2.5 font-medium">Type</th>
                        <th className="px-3 py-2.5 font-medium">Tier</th>
                        <th className="px-3 py-2.5 text-right font-medium">Days</th>
                        <th className="px-3 py-2.5 font-medium">Made</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {analytics.recent.map((r) => (
                        <tr key={r.id} className="align-top">
                          <td className="max-w-[260px] px-3 py-2.5">
                            <span className="line-clamp-2 text-foreground" title={r.title}>
                              {r.goal || r.title}
                            </span>
                          </td>
                          <td className="max-w-[200px] truncate px-3 py-2.5 text-muted-foreground">{r.ownerEmail}</td>
                          <td className="whitespace-nowrap px-3 py-2.5">{r.genre}</td>
                          <td className="whitespace-nowrap px-3 py-2.5">{MODE_LABELS[r.mode] ?? r.mode}</td>
                          <td className="whitespace-nowrap px-3 py-2.5">{TIER_LABELS[r.tier] ?? r.tier}</td>
                          <td className="px-3 py-2.5 text-right font-mono">{r.days}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{dateFmt.format(new Date(r.createdAt))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
