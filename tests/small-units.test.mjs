import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

const { paymentPollDelayMs } = await loadTs("lib/billing/poll.ts");
const { isOutdatedLesson } = await loadTs("lib/lesson-quality.ts");

test("payment checks back off: about 46 in a 5-minute QR window instead of 120", () => {
  let elapsed = 0;
  let checks = 0;
  while (true) {
    elapsed += paymentPollDelayMs(elapsed);
    if (elapsed > 300_000) break;
    checks += 1;
  }
  assert.equal(paymentPollDelayMs(0), 3000);
  assert.equal(paymentPollDelayMs(60_000), 5000);
  assert.equal(paymentPollDelayMs(200_000), 10000);
  assert.ok(checks >= 40 && checks <= 50, `checks=${checks}`);
});

test("isOutdatedLesson keeps real lessons and flags template ones", () => {
  const real = { content_markdown: "x".repeat(2000), citations: [], recommended_courses: [] };
  assert.equal(isOutdatedLesson(real, 60), false);
  assert.equal(isOutdatedLesson({ content_markdown: "short" }), true);
  assert.equal(isOutdatedLesson({ ...real, content_markdown: "x".repeat(500) }, 60), true);
  assert.equal(isOutdatedLesson({ ...real, content_markdown: "In this institutional module on " + "x".repeat(900) }), true);
  assert.equal(isOutdatedLesson({ ...real, citations: [{ title: "Seminal Foundations & Standard Specification" }] }), true);
});
