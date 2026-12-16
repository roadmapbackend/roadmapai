import { readGeminiUsage, type TokenUsage } from "@/lib/usage";
import {
  assertSafeModelOutput,
  ContentPolicyError,
  DIAMOND_SAFETY_MANDATE,
  GEMINI_SAFETY_SETTINGS,
} from "@/lib/security/safety";

const MODELS = Array.from(
  new Set([
    process.env.GEMINI_MODEL || "gemini-flash-lite-latest",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
    "gemini-3.5-flash",
    "gemini-3-flash-preview",
  ])
);

/** Start the next model when the current one has not answered by now */
const HEDGE_MS = 4000;
/** Overloads are often brief, so go round the models more than once */
const ROUNDS = 2;
const ROUND_PAUSE_MS = 1500;

const BLOCKED_FINISH_REASONS = new Set(["SAFETY", "PROHIBITED_CONTENT", "SPII", "BLOCKLIST"]);

/**
 * Previous behaviour, kept for rollback (GEMINI_RETRY_MODE=legacy): starts another model every
 * 4 seconds while earlier ones are still running.
 *
 * Asks Gemini for JSON with mandatory constitutional safety instructions, native strict safety thresholds,
 * and post-generation output scanning. Throws immediately on safety policy violations without retrying.
 */
export async function generateJsonLegacy<T>(
  prompt: { system: string; user: string },
  schema: object,
  validate: (value: unknown) => T | null,
  { deadlineMs = 30000, temperature = 0.6, maxOutputTokens = 4096 } = {}
): Promise<{ value: T; usage: TokenUsage }> {
  const apiKey = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("No Gemini API key configured");

  const hardenedSystemPrompt = `${DIAMOND_SAFETY_MANDATE}\n\n${prompt.system}`;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), deadlineMs);

  const attempt = async (model: string): Promise<{ value: T; usage: TokenUsage }> => {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: hardenedSystemPrompt }] },
        contents: [{ role: "user", parts: [{ text: prompt.user }] }],
        safetySettings: GEMINI_SAFETY_SETTINGS,
        generationConfig: {
          temperature,
          maxOutputTokens,
          responseMimeType: "application/json",
          responseSchema: schema,
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`${model} returned ${res.status}`);
    const data = await res.json();

    const promptBlockReason = data?.promptFeedback?.blockReason;
    const finishReason = data?.candidates?.[0]?.finishReason;
    if (promptBlockReason || (typeof finishReason === "string" && BLOCKED_FINISH_REASONS.has(finishReason))) {
      throw new ContentPolicyError(
        "harmful_or_dangerous",
        "Request blocked by Daari's safety policy. Please keep all topics clean and educational."
      );
    }

    const parts: Array<{ text?: string }> = data.candidates?.[0]?.content?.parts ?? [];
    const value = validate(JSON.parse(parts.map((p) => p.text ?? "").join("")));
    if (value === null) throw new Error(`${model} returned an unexpected shape`);

    // Verify generated model output contains no restricted or obfuscated unsafe language
    assertSafeModelOutput(value);
    return { value, usage: readGeminiUsage(data) };
  };

  try {
    return await new Promise<{ value: T; usage: TokenUsage }>((resolve, reject) => {
      let started = 0;
      let failed = 0;
      let settled = false;
      const errors: string[] = [];
      controller.signal.addEventListener("abort", () => {
        if (!settled) {
          settled = true;
          reject(new Error("Gemini timed out"));
        }
      });

      const total = MODELS.length * ROUNDS;

      const startNext = () => {
        if (settled || started >= total || controller.signal.aborted) return;
        const model = MODELS[started++ % MODELS.length];
        const hedge = setTimeout(startNext, HEDGE_MS);
        attempt(model).then(
          (value) => {
            clearTimeout(hedge);
            if (!settled) {
              settled = true;
              resolve(value);
            }
          },
          (err) => {
            clearTimeout(hedge);
            if (err instanceof ContentPolicyError) {
              if (!settled) {
                settled = true;
                controller.abort();
                reject(err);
              }
              return;
            }
            errors.push(String(err?.message ?? err));
            failed += 1;
            if (failed === total && !settled) {
              settled = true;
              reject(new Error(errors.join("; ")));
            } else if (failed === MODELS.length) {
              setTimeout(startNext, ROUND_PAUSE_MS);
            } else {
              startNext();
            }
          }
        );
      };
      startNext();
    });
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
}
