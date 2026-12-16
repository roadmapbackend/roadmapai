import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const { getGoalClarification, normalizeGoal } = await loadTs("lib/goal-clarify.ts");

test("a bare broad goal like 'data' asks a follow-up with specific options", () => {
  for (const goal of ["data", "Data", "  DATA! ", "learn data", "I want to learn data", "ai", "coding", "design", "maths"]) {
    const c = getGoalClarification(goal);
    assert.ok(c, `expected a follow-up for "${goal}"`);
    assert.ok(c.question.length > 0);
  }
  const data = getGoalClarification("data");
  assert.ok(data.options.length >= 4);
  assert.ok(data.options.some((o) => /analysis/i.test(o.goal)));
  assert.ok(data.options.some((o) => /engineering/i.test(o.goal)));
});

test("specific goals plan straight away", () => {
  for (const goal of [
    "Data analysis with SQL",
    "data engineering",
    "Classical guitar",
    "React and Next.js",
    "machine learning with python",
    "Spanish for travel",
    "",
  ]) {
    assert.equal(getGoalClarification(goal), null, `"${goal}" should not ask a follow-up`);
  }
});

test("every offered option is itself specific, so picking one never asks again", () => {
  for (const goal of ["data", "ai", "coding", "design", "marketing", "finance", "business", "science", "math", "music", "cloud", "security"]) {
    for (const o of getGoalClarification(goal).options) {
      assert.ok(o.goal.trim().length > 0, `${goal} → ${o.label} has no goal`);
      assert.equal(getGoalClarification(o.goal), null, `${o.goal} would ask again`);
    }
  }
  assert.equal(normalizeGoal("Learn about Data."), "data");
});

test("the backup template no longer matches 'ai' or 'ml' inside other words", async () => {
  const { classifyDomain } = await loadTs("lib/supabase-roadmap.ts");
  assert.equal(classifyDomain("data"), "data_science");
  assert.equal(classifyDomain("AI for beginners"), "data_science");
  assert.equal(classifyDomain("HTML and CSS"), "web_development");
  assert.equal(classifyDomain("Neuroscience"), "science_math");
  assert.notEqual(classifyDomain("Car maintenance"), "data_science");
  assert.notEqual(classifyDomain("Explaining things clearly"), "data_science");
  assert.equal(classifyDomain("Next.js"), "web_development");
  assert.equal(classifyDomain("CI/CD pipelines"), "devops_cloud");
});
