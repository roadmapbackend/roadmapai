import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const s = await loadTs("lib/sources/server.ts");

// A stand-in for the service-role client: records each query and answers from `rows` by table
function fakeAdmin(rows) {
  const calls = [];
  const admin = {
    calls,
    from(table) {
      const q = { table, filters: [] };
      calls.push(q);
      const chain = {
        select: () => chain,
        eq: (col, val) => (q.filters.push([col, val]), chain),
        in: () => chain,
        is: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        then: (res) => res({ data: rows[table] ?? [], error: null }),
      };
      return chain;
    },
  };
  return admin;
}

const ID = "00000000-0000-4000-8000-000000000001";

test("free roadmaps cannot use syllabus or materials mode, and nothing is read first", async () => {
  for (const mode of ["syllabus", "materials"]) {
    const admin = fakeAdmin({});
    const out = await s.loadRoadmapSources(admin, "u1", mode, [ID], "free_trial");
    assert.equal(out.status, 402);
    assert.equal(out.code, "MODES_NEED_PASS");
    assert.equal(admin.calls.length, 0);
  }
});

test("general mode still works on a free roadmap", async () => {
  assert.equal(await s.loadRoadmapSources(fakeAdmin({}), "u1", "general", [], "free_trial"), null);
});

test("paid tiers get past the mode lock", async () => {
  const out = await s.loadRoadmapSources(fakeAdmin({ learning_sources: [] }), "u1", "syllabus", [ID], "sprint");
  assert.notEqual(out.code, "MODES_NEED_PASS");
});

test("source access: a test account or an unused paid pass, nothing else", async () => {
  assert.equal(await s.hasSourceModesAccess(fakeAdmin({}), "u1"), false);
  assert.equal(await s.hasSourceModesAccess(fakeAdmin({ profiles: { billing_exempt: false } }), "u1"), false);
  assert.equal(await s.hasSourceModesAccess(fakeAdmin({ profiles: { billing_exempt: true } }), "u1"), true);
  assert.equal(await s.hasSourceModesAccess(fakeAdmin({ roadmap_orders: { id: "o1" } }), "u1"), true);

  // Only this user's unused new-roadmap orders count
  const admin = fakeAdmin({});
  await s.hasSourceModesAccess(admin, "u1");
  const orders = admin.calls.find((c) => c.table === "roadmap_orders");
  assert.deepEqual(orders.filters, [["user_id", "u1"], ["purpose", "new_roadmap"], ["status", "paid"]]);
});
