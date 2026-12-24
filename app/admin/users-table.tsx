"use client";

import React, { useMemo, useState } from "react";
import type { UserSummary } from "@/lib/admin/analytics";
import { cn } from "@/lib/utils";

type SortKey = "active" | "joined" | "roadmaps" | "tokens";

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "active", label: "Last active" },
  { key: "joined", label: "Newest" },
  { key: "roadmaps", label: "Most roadmaps" },
  { key: "tokens", label: "Most tokens" },
];

const number = new Intl.NumberFormat("en-IN");
const dateFmt = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
const fmt = (iso: string | null) => (iso ? dateFmt.format(new Date(iso)) : "—");

const PAGE = 50;

export function UsersTable({ users, modeLabels }: { users: UserSummary[]; modeLabels: Record<string, string> }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("active");
  const [shown, setShown] = useState(PAGE);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? users.filter((u) => u.email.toLowerCase().includes(q)) : users;
    if (sort === "active") return list; // already ordered by last activity
    const by: Record<Exclude<SortKey, "active">, (u: UserSummary) => number> = {
      joined: (u) => Date.parse(u.joinedAt) || 0,
      roadmaps: (u) => u.roadmaps,
      tokens: (u) => u.tokensUsed,
    };
    return [...list].sort((a, b) => by[sort](b) - by[sort](a));
  }, [users, query, sort]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE);
          }}
          placeholder="Search by email"
          aria-label="Search people by email"
          className="h-9 w-full max-w-xs rounded-full border border-border bg-card/60 px-4 text-sm outline-none focus:border-orange-500/60"
        />
        <div role="group" aria-label="Sort people" className="flex flex-wrap gap-1">
          {SORTS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={sort === s.key}
              onClick={() => setSort(s.key)}
              className={cn(
                "cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                sort === s.key ? "border-orange-500/60 bg-orange-500/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-border">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="bg-card/80 text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-2.5 font-medium">Email</th>
              <th className="px-3 py-2.5 font-medium">Joined</th>
              <th className="px-3 py-2.5 font-medium">Last sign-in</th>
              <th className="px-3 py-2.5 text-right font-medium">Roadmaps</th>
              <th className="px-3 py-2.5 font-medium">Types</th>
              <th className="px-3 py-2.5 text-right font-medium">Tokens</th>
              <th className="px-3 py-2.5 font-medium">Plan</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.slice(0, shown).map((u) => (
              <tr key={u.id}>
                <td className="max-w-[260px] px-3 py-2.5">
                  <span className="block truncate text-foreground" title={u.email}>
                    {u.email}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{fmt(u.joinedAt)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{fmt(u.lastSignInAt)}</td>
                <td className="px-3 py-2.5 text-right font-mono">{u.roadmaps}</td>
                <td className="px-3 py-2.5 text-muted-foreground">{u.modes.map((m) => modeLabels[m] ?? m).join(", ") || "—"}</td>
                <td className="px-3 py-2.5 text-right font-mono text-muted-foreground">{number.format(u.tokensUsed)}</td>
                <td className="px-3 py-2.5">
                  {u.test ? (
                    <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">Test</span>
                  ) : u.paid ? (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">Paid</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">Free</span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                  No one matches &ldquo;{query}&rdquo;.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > shown && (
        <button
          type="button"
          onClick={() => setShown((n) => n + PAGE)}
          className="cursor-pointer text-sm font-medium text-orange-600 underline underline-offset-4 dark:text-orange-400"
        >
          Show {Math.min(PAGE, rows.length - shown)} more of {number.format(rows.length - shown)}
        </button>
      )}
    </div>
  );
}
