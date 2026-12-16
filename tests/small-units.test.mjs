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

test("isOutdatedLesson flags every saved stand-in lesson, whatever the subject or level", async () => {
  const { synthesizeResearchedLesson } = await loadTs("lib/knowledge-engine.ts");
  const subjects = [
    ["Fingerpicking", "Classical guitar"],
    ["React hooks", "Web development"],
    ["Derivatives", "Calculus"],
    ["Kubernetes pods", "DevOps"],
    ["Raft consensus", "Distributed systems"],
  ];
  for (const [topic, domain] of subjects) {
    for (const skillLevel of ["beginner", "intermediate", "advanced"]) {
      const standIn = synthesizeResearchedLesson(topic, domain, "", "id", { estimatedMinutes: 60, skillLevel });
      assert.equal(isOutdatedLesson(standIn, 60), true, `${domain} ${skillLevel}`);
    }
  }
});

test("origin check: same host, configured public origin, and cross-site", async () => {
  const { checkSameOrigin } = await loadTs("lib/security/origin.ts");
  const req = (origin, host) => ({ headers: new Headers({ ...(origin ? { origin } : {}), host }) });
  process.env.DAARI_PUBLIC_ORIGIN = "https://daarihq.com";
  try {
    assert.equal(checkSameOrigin(req("http://localhost:3000", "localhost:3000")).ok, true, "direct / local");
    assert.equal(checkSameOrigin(req("https://daarihq.com", "daari-web-abc.a.run.app")).ok, true, "through the Worker");
    assert.equal(checkSameOrigin(req("https://evil.example", "daari-web-abc.a.run.app")).ok, false, "other site");
    assert.equal(checkSameOrigin(req("https://daarihq.com.evil.example", "daari-web-abc.a.run.app")).ok, false, "lookalike");
    assert.equal(checkSameOrigin(req("not a url", "daari-web-abc.a.run.app")).ok, false, "malformed");
    assert.equal(checkSameOrigin(req(null, "daari-web-abc.a.run.app")).ok, true, "no Origin header");
  } finally {
    delete process.env.DAARI_PUBLIC_ORIGIN;
  }
});

test("deep dive survives saving and loading a lesson, and older lessons still load", async () => {
  const { serializeStructuredLesson, parseStructuredLesson } = await loadTs("lib/curriculum-graph.ts");
  const base = {
    version: 2,
    advanceOrganizer: { coreQuestion: "q", buildsOn: "b", unlocks: "u" },
    refutation: { misconception: "m", whyItBreaks: "w", accurateModel: "a" },
    concretenessFading: { concreteAnchor: "c", formalRule: "f", keyInvariants: [] },
    conceptGraph: { title: "t", nodes: [], edges: [], steps: [] },
    workedExample: { title: "e", scenario: "s", walkthroughSteps: [], completionPrompt: "", completionAnswer: "" },
    pitfalls: [],
    retrievalCheck: { question: "", options: [], correctOption: "", expectedReasoning: "", misconceptionTrap: "" },
  };
  const deepDive = { sections: [{ heading: "Why tension matters", body: "First paragraph.\n\nSecond paragraph." }] };
  const saved = serializeStructuredLesson({ ...base, deepDive }, "Title");
  assert.deepEqual(parseStructuredLesson(saved).deepDive, deepDive);
  assert.match(saved, /## Why tension matters\nFirst paragraph/);
  assert.equal(parseStructuredLesson(serializeStructuredLesson(base, "Old")).deepDive, undefined);
});
