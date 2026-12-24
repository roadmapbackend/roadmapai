import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const access = await loadTs("lib/admin/access.ts");
const { classifyGenre } = await loadTs("lib/admin/genre.ts");
const an = await loadTs("lib/admin/analytics.ts");
const { buildRecap } = await loadTs("lib/admin/recap.ts");
const wr = await loadTs("lib/admin/weekly-recap.ts");

const confirmed = (email) => ({ email, email_confirmed_at: "2026-01-01T00:00:00Z" });

test("admin list: the two admins, gmail dots and +tags, case", () => {
  const list = access.adminEmails(undefined);
  assert.ok(access.isAdminUser(confirmed("parthasureshm@gmail.com"), list));
  assert.ok(access.isAdminUser(confirmed("DaariHQ@gmail.com"), list));
  assert.ok(access.isAdminUser(confirmed("partha.suresh.m@gmail.com"), list));
  assert.ok(access.isAdminUser(confirmed("daarihq+admin@googlemail.com"), list));
});

test("admin list: everyone else is refused", () => {
  const list = access.adminEmails(undefined);
  assert.equal(access.isAdminUser({ email: "daarihq@gmail.com", email_confirmed_at: null }, list), false, "unconfirmed");
  assert.equal(access.isAdminUser(null, list), false);
  assert.equal(access.isAdminUser(confirmed("daarihq@gmail.co"), list), false);
  assert.equal(access.isAdminUser(confirmed("daarihq@gmail.com.evil.io"), list), false);
  assert.equal(access.isAdminUser(confirmed("xdaarihq@gmail.com"), list), false);
  assert.equal(access.isAdminUser(confirmed("daarihq@yahoo.com"), list), false);
  // Dots only fold for Gmail
  const other = access.adminEmails("a.b@example.com");
  assert.ok(access.isAdminUser(confirmed("a.b@example.com"), other));
  assert.equal(access.isAdminUser(confirmed("ab@example.com"), other), false);
  // The env list replaces the default
  assert.equal(access.isAdminUser(confirmed("daarihq@gmail.com"), other), false);
});

test("genres for typical goals", () => {
  const cases = {
    data: "Data & AI", physics: "Science", "UPSC prelims": "Exams & Test prep", guitar: "Music", React: "Programming & Web",
    "spoken Japanese": "Languages", "marathon training": "Health & Fitness", "logic gates and digital electronics": "Science",
    "GATE CSE": "Exams & Test prep", "data structures and algorithms": "Programming & Web", "machine learning": "Data & AI",
    calculus: "Maths", "stock market investing": "Business & Finance", "UI/UX design": "Design & Art", "sourdough baking": "Cooking",
    "world history": "Humanities & Writing", Kubernetes: "Cloud & DevOps", "ethical hacking": "Cybersecurity", SEO: "Marketing",
    "public speaking": "Humanities & Writing", AI: "Data & AI", "maintain a garden": "Other", "Next.js": "Programming & Web",
    photography: "Design & Art", "quantum computing": "Science", Python: "Programming & Web", "personal finance": "Business & Finance",
    yoga: "Health & Fitness", French: "Languages", Excel: "Data & AI", "organic chemistry": "Science", "NEET biology": "Exams & Test prep",
    "JEE maths": "Exams & Test prep", "creative writing": "Humanities & Writing", "linear algebra": "Maths", DevOps: "Cloud & DevOps",
    Figma: "Design & Art", "cooking indian food": "Cooking", "": "Other", "Carnatic vocal": "Music",
    "impact of global warming": "Science", "Operations research for computer science": "Programming & Web",
  };
  for (const [goal, want] of Object.entries(cases)) assert.equal(classifyGenre(goal), want, goal);
  assert.equal(classifyGenre("", "7-Day Intensive: guitar"), "Music", "falls back to the title");
});

test("India-time weeks start Monday 00:00 IST", () => {
  // Sunday 23:00 IST is still the old week; Monday 00:30 IST is the new one
  assert.equal(an.istWeekStart(new Date("2026-12-20T17:30:00Z")).toISOString(), "2026-12-13T18:30:00.000Z");
  assert.equal(an.istWeekStart(new Date("2026-12-20T19:00:00Z")).toISOString(), "2026-12-20T18:30:00.000Z");
  const w = an.lastFullWeek(new Date("2026-12-24T10:00:00Z"));
  assert.equal(an.istDate(w.from), "2026-12-14");
  assert.equal(w.to.toISOString(), "2026-12-20T18:30:00.000Z");
});

function fixture() {
  const u = (id, created, signIn) => ({ id, email: `${id}@example.com`, created_at: created, last_sign_in_at: signIn });
  const r = (id, user, created, extra = {}) => ({
    id, user_id: user, title: `t ${id}`, domain_context: "guitar", source_mode: "general", tier: "free_trial",
    total_days: 7, skill_level: "beginner", tokens_used: 100, created_at: created, ...extra,
  });
  return {
    users: [u("a", "2026-12-01T00:00:00Z", "2026-12-15T00:00:00Z"), u("b", "2026-12-16T00:00:00Z", null), u("c", "2026-12-08T00:00:00Z", "2026-12-09T00:00:00Z"), u("test", "2026-11-01T00:00:00Z", "2026-12-16T00:00:00Z")],
    roadmaps: [
      r("1", "a", "2026-12-15T05:00:00Z", { domain_context: "physics", source_mode: "syllabus", tier: "sprint" }),
      r("2", "b", "2026-12-17T05:00:00Z", { source_mode: "materials", tier: "mastery", total_days: 14 }),
      r("3", "c", "2026-12-09T05:00:00Z"),
      r("4", "test", "2026-12-16T05:00:00Z", { source_mode: "materials", tier: "deep" }),
    ],
    orders: [
      { user_id: "a", purpose: "new_roadmap", amount_paise: 9900, status: "consumed", paid_at: "2026-12-15T04:00:00Z", created_at: "2026-12-15T04:00:00Z" },
      { user_id: "b", purpose: "new_roadmap", amount_paise: 14900, status: "consumed", paid_at: "2026-12-17T04:00:00Z", created_at: "2026-12-17T04:00:00Z" },
      { user_id: "c", purpose: "topup", amount_paise: 9900, status: "created", paid_at: null, created_at: "2026-12-17T04:00:00Z" },
      { user_id: "test", purpose: "new_roadmap", amount_paise: 26900, status: "paid", paid_at: "2026-12-16T04:00:00Z", created_at: "2026-12-16T04:00:00Z" },
    ],
    testUserIds: new Set(["test"]),
  };
}

test("analytics: counts for last week, test accounts left out", () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const a = an.summarize(fixture(), an.lastFullWeek(now), now);
  assert.equal(a.people.total, 3);
  assert.equal(a.people.newInPeriod, 1);
  assert.equal(a.people.newPrev, 1);
  assert.equal(a.people.activeInPeriod, 2);
  assert.equal(a.roadmaps.total, 3);
  assert.equal(a.roadmaps.inPeriod, 2);
  assert.equal(a.roadmaps.prevPeriod, 1);
  assert.equal(a.roadmaps.avgDays, 10.5);
  const get = (list, key) => list.find((c) => c.key === key)?.count;
  assert.equal(get(a.roadmaps.byMode, "general"), 0);
  assert.equal(get(a.roadmaps.byMode, "syllabus"), 1);
  assert.equal(get(a.roadmaps.byMode, "materials"), 1);
  assert.equal(get(a.roadmaps.byTier, "sprint"), 1);
  assert.equal(get(a.roadmaps.byTier, "deep"), 0, "the test account's deep roadmap is not counted");
  assert.deepEqual(a.roadmaps.byGenre.map((c) => [c.label, c.count]), [["Music", 1], ["Science", 1]]);
  assert.equal(a.money.paidOrders, 2, "unpaid orders and test accounts don't count");
  assert.equal(a.money.revenuePaise, 24800);
  assert.equal(a.money.prevRevenuePaise, 0);
  assert.equal(a.weekly.length, 12);
  assert.equal(a.weekly.at(-2).weekStart, "2026-12-14");
  assert.equal(a.weekly.at(-2).count, 2);
  // People table lists everyone, test account marked
  assert.equal(a.users.length, 4);
  assert.equal(a.users.find((u) => u.id === "test").test, true);
  assert.equal(a.users.find((u) => u.id === "a").paid, true);
  assert.equal(a.users.find((u) => u.id === "c").paid, false);
  assert.equal(a.recent[0].id, "2");
});

test("recap email: counts only, no addresses, escapes text", () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const a = an.summarize(fixture(), an.lastFullWeek(now), now);
  a.roadmaps.byGenre.push({ key: "x", label: "<script>alert(1)</script>", count: 1 });
  const r = buildRecap(a, { adminUrl: "https://daarihq.com/admin" });
  for (const part of [r.subject, r.html, r.text]) assert.equal(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(part), false, "no email addresses");
  assert.equal(r.html.includes("<script>"), false);
  assert.match(r.subject, /2 roadmaps, 1 new user/);
  assert.match(r.text, /Revenue: ₹248/);
  assert.match(buildRecap(a, { adminUrl: "x", test: true }).subject, /^\[Test\]/);
});

test("cron secret: exact bearer match only", () => {
  const secret = "s".repeat(40);
  assert.equal(wr.cronAuthorized(`Bearer ${secret}`, secret), true);
  assert.equal(wr.cronAuthorized(`Bearer ${secret}x`, secret), false);
  assert.equal(wr.cronAuthorized(secret, secret), false);
  assert.equal(wr.cronAuthorized(null, secret), false);
  assert.equal(wr.cronAuthorized("Bearer short", "short"), false, "a short secret is never accepted");
  assert.equal(wr.cronAuthorized("Bearer ", undefined), false);
});

function fakeAdmin() {
  const runs = new Map();
  return {
    runs,
    from(table) {
      assert.equal(table, "admin_recap_runs");
      return {
        insert: async (row) => {
          if (runs.has(row.week_start)) return { error: { code: "23505", message: "duplicate" } };
          runs.set(row.week_start, row);
          return { error: null };
        },
        delete: () => ({ eq: async (_c, v) => (runs.delete(v), { error: null }) }),
      };
    },
  };
}

test("weekly recap sends once per week, retries after a failure, test sends don't count", async () => {
  const now = new Date("2026-12-21T03:30:00Z");
  const sent = [];
  const send = async (m) => void sent.push(m);
  const admin = fakeAdmin();
  const base = { admin, to: "daarihq@gmail.com", adminUrl: "https://daarihq.com/admin", now, raw: fixture() };

  const failing = await wr.runWeeklyRecap({ ...base, send: async () => { throw new Error("smtp down"); } });
  assert.equal(failing.status, "failed");
  assert.equal(admin.runs.size, 0, "the week is given back after a failure");

  assert.equal((await wr.runWeeklyRecap({ ...base, send, test: true })).status, "sent");
  assert.equal(admin.runs.size, 0, "a test send doesn't claim the week");

  const first = await wr.runWeeklyRecap({ ...base, send });
  assert.equal(first.status, "sent");
  assert.equal(first.weekStart, "2026-12-14");
  assert.equal((await wr.runWeeklyRecap({ ...base, send })).status, "already_sent");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].to, "daarihq@gmail.com");
  assert.match(sent[0].subject, /^\[Test\]/);
});
