import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.mjs";

process.env.GEMINI_API_KEY = "test-key-not-real";
delete process.env.GOOGLE_API_KEY;
delete process.env.GEMINI_RETRY_MODE;

const { generateJson, classifyRateLimit } = await loadTs("lib/gemini.ts");
const { setAiStoreForTests } = await loadTs("lib/ai/store.ts");
const { ContentPolicyError } = await loadTs("lib/security/safety.ts");

const realFetch = globalThis.fetch;
let store;
let calls; // { model, at }
let inFlight;
let maxInFlight;

function fakeStore(slots = {}) {
  return {
    blocked: [],
    records: [],
    async acquireSlot(model) { return slots[model] ?? "ok"; },
    async blockModel(model, reason, seconds) { this.blocked.push({ model, reason, seconds }); },
    async recordAttempts(rows) { this.records.push(...rows); },
  };
}

const okBody = (obj = { ok: true }) => ({
  candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(obj) }] } }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 200 },
});

/** behaviour(model, nthCallForModel) -> { delayMs, status, body } */
function mockGemini(behaviour) {
  const perModel = {};
  globalThis.fetch = (url, init) => {
    const model = /models\/([^:]+):/.exec(String(url))[1];
    perModel[model] = (perModel[model] ?? 0) + 1;
    calls.push({ model, at: Date.now() });
    const { delayMs = 5, status = 200, body = okBody() } = behaviour(model, perModel[model]);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        inFlight -= 1;
        resolve(new Response(JSON.stringify(body), { status }));
      }, delayMs);
      init.signal.addEventListener("abort", () => {
        clearTimeout(t);
        inFlight -= 1;
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    });
  };
}

const ask = (deadlineMs = 6000) =>
  generateJson({ system: "s", user: "u" }, {}, (v) => (v && v.ok ? v : null), { deadlineMs, task: "test", userId: null });

let modelSeq = 0;
/** Fresh model names per test, so blocks from one test do not leak into the next */
function useModels(...names) {
  const tag = ++modelSeq;
  const models = names.map((n) => `${n}-t${tag}`);
  process.env.GEMINI_MODELS = models.join(",");
  return models;
}

beforeEach(() => {
  calls = [];
  inFlight = 0;
  maxInFlight = 0;
  store = fakeStore();
  setAiStoreForTests(store);
});
after(() => {
  globalThis.fetch = realFetch;
  setAiStoreForTests(null);
});

test("answers with one call when the first model succeeds", async () => {
  const [a] = useModels("lite-a", "lite-b");
  mockGemini(() => ({ delayMs: 50 }));
  const { value, usage } = await ask();
  assert.deepEqual(value, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, a);
  assert.deepEqual(usage, { promptTokens: 100, completionTokens: 200 });
  assert.deepEqual(store.records.map((r) => r.outcome), ["success"]);
  assert.equal(store.records[0].prompt_tokens, 100);
});

test("never runs two calls at once, even when the model is slow", async () => {
  useModels("lite-a", "lite-b");
  // 5.5s answer: the old code would have started a second model at 4s
  mockGemini(() => ({ delayMs: 5500 }));
  await ask(12000);
  assert.equal(calls.length, 1);
  assert.equal(maxInFlight, 1);
});

test("a slow model may use the whole deadline (a 40s lesson must not be cut off)", async () => {
  const [a] = useModels("lite-a", "lite-b");
  mockGemini(() => ({ delayMs: 7000 }));
  await ask(8000);
  assert.deepEqual(calls.map((c) => c.model), [a]);
  assert.deepEqual(store.records.map((r) => r.outcome), ["success"]);
});

test("a model that never answers times out at the deadline, without a parallel backup", async () => {
  useModels("lite-a", "lite-b");
  mockGemini(() => ({ delayMs: 60000 }));
  await assert.rejects(ask(4000), /timeout/);
  assert.equal(calls.length, 1);
  assert.deepEqual(store.records.map((r) => r.outcome), ["timeout"]);
});

test("daily quota: pauses the model everywhere until the reset and moves on", async () => {
  const [a, b] = useModels("flash-a", "lite-b");
  mockGemini((model) =>
    model === a
      ? {
          status: 429,
          body: { error: { code: 429, details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } },
        }
      : {}
  );
  await ask();
  assert.deepEqual(calls.map((c) => c.model), [a, b]);
  assert.deepEqual(store.blocked, [{ model: a, reason: "daily quota", seconds: null }]);
  // The pause also holds on this instance without asking the store
  calls = [];
  await ask();
  assert.deepEqual(calls.map((c) => c.model), [b]);
});

test("per-minute quota with a short wait: retries the same model once", async () => {
  const [a] = useModels("lite-a", "lite-b");
  mockGemini((model, n) =>
    model === a && n === 1
      ? { status: 429, body: { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "1s" }] } } }
      : {}
  );
  const t0 = Date.now();
  await ask(10000);
  assert.deepEqual(calls.map((c) => c.model), [a, a]);
  assert.ok(Date.now() - t0 >= 1000, "waited for the retry delay");
  assert.deepEqual(store.blocked, []);
});

test("per-minute quota with a long wait: moves on and pauses the model for that long", async () => {
  const [a, b] = useModels("lite-a", "lite-b");
  mockGemini((model) =>
    model === a ? { status: 429, body: { error: { details: [{ retryDelay: "40s" }] } } } : {}
  );
  await ask();
  assert.deepEqual(calls.map((c) => c.model), [a, b]);
  assert.deepEqual(store.blocked, [{ model: a, reason: "per-minute quota", seconds: 40 }]);
});

test("503 and bad output try the next model", async () => {
  const [a, b, c] = useModels("lite-a", "lite-b", "lite-c");
  mockGemini((model) =>
    model === a ? { status: 503, body: { error: { code: 503 } } } : model === b ? { body: okBody({ wrong: 1 }) } : {}
  );
  await ask();
  assert.deepEqual(calls.map((x) => x.model), [a, b, c]);
  assert.deepEqual(store.records.map((r) => r.outcome), ["server_error", "invalid_output", "success"]);
  assert.equal(store.records[1].completion_tokens, 200, "tokens of a rejected answer are still logged");
});

test("404 pauses that model for 6 hours", async () => {
  const [a, b] = useModels("gone-a", "lite-b");
  mockGemini((model) => (model === a ? { status: 404, body: { error: { code: 404 } } } : {}));
  await ask();
  assert.deepEqual(calls.map((c) => c.model), [a, b]);
  assert.deepEqual(store.blocked, [{ model: a, reason: "model not found", seconds: 21600 }]);
});

test("400 stops at once: other models would refuse the same request", async () => {
  useModels("lite-a", "lite-b");
  mockGemini(() => ({ status: 400, body: { error: { code: 400 } } }));
  await assert.rejects(ask(), /refused the request/);
  assert.equal(calls.length, 1);
  assert.deepEqual(store.records.map((r) => r.outcome), ["client_error"]);
});

test("a safety block throws the policy error without trying other models", async () => {
  useModels("lite-a", "lite-b");
  mockGemini(() => ({ body: { candidates: [{ finishReason: "SAFETY" }] } }));
  await assert.rejects(ask(), (err) => err instanceof ContentPolicyError);
  assert.equal(calls.length, 1);
  assert.deepEqual(store.records.map((r) => r.outcome), ["blocked"]);
});

test("models over the shared limit are skipped without calling Gemini", async () => {
  const [a, b] = useModels("flash-a", "lite-b");
  store = fakeStore({ [a]: "day" });
  setAiStoreForTests(store);
  mockGemini(() => ({}));
  await ask();
  assert.deepEqual(calls.map((c) => c.model), [b]);
  assert.deepEqual(store.records.map((r) => r.outcome), ["skipped_local_limit", "success"]);
});

test("at most 4 calls, then gives up", async () => {
  useModels("m1", "m2", "m3", "m4", "m5", "m6");
  mockGemini(() => ({ status: 503, body: {} }));
  await assert.rejects(ask(20000));
  assert.equal(calls.length, 4);
  assert.equal(store.records.length, 4);
});

test("the attempt log is written even when everything fails", async () => {
  useModels("m1");
  mockGemini(() => ({ status: 503, body: {} }));
  await assert.rejects(ask());
  assert.equal(store.records.length, 1);
  assert.equal(store.records[0].task, "test");
});

test("GEMINI_RETRY_MODE=legacy restores the old parallel behaviour", async () => {
  useModels("lite-a", "lite-b");
  process.env.GEMINI_RETRY_MODE = "legacy";
  try {
    mockGemini(() => ({ delayMs: 4500 }));
    await ask(10000);
    assert.equal(maxInFlight, 2, "legacy starts a second model after 4s");
  } finally {
    delete process.env.GEMINI_RETRY_MODE;
  }
});

test("classifyRateLimit reads quota type and wait", () => {
  assert.deepEqual(
    classifyRateLimit({ error: { details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel" }] }, { retryDelay: "12.4s" }] } }),
    { perDay: false, retryAfterS: 13 }
  );
  assert.deepEqual(classifyRateLimit(null), { perDay: false, retryAfterS: null });
});
