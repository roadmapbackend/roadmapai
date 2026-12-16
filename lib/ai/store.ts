import { createAdminClient } from "@/lib/supabase/admin";

export type SlotResult = "ok" | "minute" | "day" | "blocked" | "unavailable";

export type AttemptOutcome =
  | "success"
  | "rate_limited_minute"
  | "rate_limited_day"
  | "server_error"
  | "client_error"
  | "model_not_found"
  | "timeout"
  | "network_error"
  | "invalid_output"
  | "blocked"
  | "skipped_local_limit";

export interface AttemptRecord {
  request_id: string;
  task: string;
  user_id: string | null;
  attempt: number;
  model: string;
  outcome: AttemptOutcome;
  http_status: number | null;
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
}

/** Shared model limits and the attempt log. Every method must never throw. */
export interface AiStore {
  /** Takes one request slot for the model across all server instances */
  acquireSlot(model: string, rpm: number, rpd: number): Promise<SlotResult>;
  /** Stops all instances using the model for `seconds`, or until the daily quota reset when null */
  blockModel(model: string, reason: string, seconds: number | null): Promise<void>;
  recordAttempts(rows: AttemptRecord[]): Promise<void>;
}

const supabaseStore: AiStore = {
  async acquireSlot(model, rpm, rpd) {
    const admin = createAdminClient();
    if (!admin) return "unavailable";
    const { data, error } = await admin.rpc("ai_acquire_model_slot", { p_model: model, p_rpm: rpm, p_rpd: rpd });
    if (error || typeof data !== "string") return "unavailable";
    return data as SlotResult;
  },
  async blockModel(model, reason, seconds) {
    const admin = createAdminClient();
    if (!admin) return;
    const { error } = await admin.rpc("ai_block_model", { p_model: model, p_reason: reason, p_seconds: seconds });
    if (error) console.warn("[ai/store] block model notice:", error.message);
  },
  async recordAttempts(rows) {
    if (rows.length === 0) return;
    const admin = createAdminClient();
    if (!admin) return;
    const { error } = await admin.from("ai_call_attempts").insert(rows);
    if (error) console.warn("[ai/store] attempt log notice:", error.message);
  },
};

let activeStore: AiStore = supabaseStore;

export function getAiStore(): AiStore {
  return activeStore;
}

/** For tests only */
export function setAiStoreForTests(store: AiStore | null): void {
  activeStore = store ?? supabaseStore;
}
