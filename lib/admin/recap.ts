/**
 * The weekly recap email. Counts only: no names or email addresses, so no personal data sits in
 * the inbox. Who did what is on the admin page, behind the admin check.
 */
import type { Analytics, Count } from "@/lib/admin/analytics";

const number = new Intl.NumberFormat("en-IN");
const inr = (paise: number) => `₹${number.format(Math.round(paise / 100))}`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function change(now: number, before: number | null): string {
  if (before === null) return "";
  const d = now - before;
  if (d === 0) return "same as the week before";
  return `${d > 0 ? "+" : "−"}${number.format(Math.abs(d))} on the week before`;
}

/** "15–21 Dec 2026", in India time */
function weekLabel(fromIso: string, toIso: string): string {
  const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...opts }).format(new Date(iso));
  const lastDay = new Date(Date.parse(toIso) - 1).toISOString();
  return `${fmt(fromIso, { day: "numeric", month: "short" })} – ${fmt(lastDay, { day: "numeric", month: "short", year: "numeric" })}`;
}

function rows(counts: Count[], total: number): Array<{ label: string; count: number; pct: number }> {
  return counts.map((c) => ({ label: c.label, count: c.count, pct: total ? Math.round((c.count / total) * 100) : 0 }));
}

export interface Recap {
  subject: string;
  html: string;
  text: string;
}

export function buildRecap(a: Analytics, opts: { adminUrl: string; test?: boolean }): Recap {
  const week = a.period.from ? weekLabel(a.period.from, a.period.to) : a.period.label;
  const made = a.roadmaps.inPeriod;
  const subject = `${opts.test ? "[Test] " : ""}Daari weekly recap, ${week}: ${number.format(made)} roadmap${made === 1 ? "" : "s"}, ${number.format(a.people.newInPeriod)} new user${a.people.newInPeriod === 1 ? "" : "s"}`;

  const tiles: Array<[string, string, string]> = [
    ["Roadmaps made", number.format(made), change(made, a.roadmaps.prevPeriod)],
    ["New users", number.format(a.people.newInPeriod), change(a.people.newInPeriod, a.people.newPrev)],
    ["Active users", number.format(a.people.activeInPeriod), "signed in or made a roadmap"],
    ["Revenue", inr(a.money.revenuePaise), `${number.format(a.money.paidOrders)} payment${a.money.paidOrders === 1 ? "" : "s"}`],
  ];
  const sections: Array<[string, Array<{ label: string; count: number; pct: number }>]> = [
    ["Type", rows(a.roadmaps.byMode, made)],
    ["Top genres", rows(a.roadmaps.byGenre.slice(0, 8), made)],
    ["Tier", rows(a.roadmaps.byTier, made)],
  ];

  // Plain text
  const text = [
    `Daari weekly recap: ${week} (India time)`,
    "",
    ...tiles.map(([k, v, note]) => `${k}: ${v}${note ? ` (${note})` : ""}`),
    `All users: ${number.format(a.people.total)} · with a roadmap: ${number.format(a.people.withRoadmap)} · paying: ${number.format(a.people.paying)}`,
    `All roadmaps: ${number.format(a.roadmaps.total)}`,
    "",
    ...sections.flatMap(([title, list]) => [
      `${title}:`,
      ...(list.length ? list.map((r) => `  ${r.label}: ${r.count} (${r.pct}%)`) : ["  none this week"]),
      "",
    ]),
    `Test accounts are left out of these numbers.`,
    `Full details: ${opts.adminUrl}`,
  ].join("\n");

  // HTML: tables and inline styles, so it lays out the same in Gmail and phone mail apps
  const tileHtml = tiles
    .map(
      ([k, v, note]) => `<td style="width:50%;padding:6px;vertical-align:top">
  <div style="border:1px solid #2a2a2a;border-radius:12px;padding:14px;background:#141414">
    <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#9a9a9a">${esc(k)}</div>
    <div style="font-size:26px;font-weight:800;color:#ffffff;margin-top:4px">${esc(v)}</div>
    <div style="font-size:12px;color:#9a9a9a;margin-top:2px">${esc(note || "\u00a0")}</div>
  </div></td>`
    )
    .reduce<string[]>((acc, cell, i) => (i % 2 ? (acc[acc.length - 1] += cell, acc) : [...acc, cell]), [])
    .map((pair) => `<tr>${pair}</tr>`)
    .join("");

  const sectionHtml = sections
    .map(([title, list]) => {
      const body = list.length
        ? list
            .map(
              (r) => `<tr>
  <td style="padding:5px 0;font-size:13px;color:#e5e5e5;width:38%">${esc(r.label)}</td>
  <td style="padding:5px 8px">
    <div style="background:#262626;border-radius:4px;height:8px;width:100%">
      <div style="background:#f97316;border-radius:4px;height:8px;width:${Math.max(r.count ? 2 : 0, r.pct)}%"></div>
    </div>
  </td>
  <td style="padding:5px 0;font-size:13px;color:#e5e5e5;text-align:right;white-space:nowrap;width:70px">${r.count} · ${r.pct}%</td>
</tr>`
            )
            .join("")
        : `<tr><td style="padding:5px 0;font-size:13px;color:#9a9a9a">None this week</td></tr>`;
      return `<h2 style="font-size:14px;color:#ffffff;margin:24px 0 6px">${esc(title)}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${body}</table>`;
    })
    .join("");

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 6px">
  <div style="font-size:13px;font-weight:700;color:#f97316">daari${opts.test ? " · test send" : ""}</div>
  <h1 style="font-size:22px;color:#ffffff;margin:6px 0 2px">Weekly recap</h1>
  <div style="font-size:13px;color:#9a9a9a">${esc(week)} · India time</div>
</td></tr>
<tr><td style="padding-top:14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${tileHtml}</table></td></tr>
<tr><td style="padding:4px 6px 0;font-size:13px;color:#9a9a9a">
  All users: <b style="color:#e5e5e5">${number.format(a.people.total)}</b> · with a roadmap: <b style="color:#e5e5e5">${number.format(a.people.withRoadmap)}</b> · paying: <b style="color:#e5e5e5">${number.format(a.people.paying)}</b> · all roadmaps: <b style="color:#e5e5e5">${number.format(a.roadmaps.total)}</b>
</td></tr>
<tr><td style="padding:0 6px">${sectionHtml}</td></tr>
<tr><td style="padding:28px 6px 0">
  <a href="${esc(opts.adminUrl)}" style="display:inline-block;background:#f97316;color:#0a0a0a;font-weight:700;font-size:14px;text-decoration:none;padding:11px 18px;border-radius:999px">Open the admin page</a>
  <p style="font-size:11px;color:#6b6b6b;margin:18px 0 0">Test accounts are left out of these numbers. Sent every Monday to Daari admins.</p>
</td></tr>
</table></td></tr></table></body></html>`;

  return { subject, html, text };
}
