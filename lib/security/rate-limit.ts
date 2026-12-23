import { createAdminClient } from "@/lib/supabase/admin";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/** Process-local fallback window store when SUPABASE_SERVICE_ROLE_KEY is unavailable */
const memoryWindows = new Map<string, number[]>();

function checkMemoryWindow(bucketKey: string, limit: number, windowMs: number, recordHit: boolean): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = (memoryWindows.get(bucketKey) ?? []).filter((ts) => ts > cutoff);

  if (timestamps.length >= limit) {
    const oldest = timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    memoryWindows.set(bucketKey, timestamps);
    return { allowed: false, count: timestamps.length, retryAfterSeconds };
  }

  if (recordHit) {
    timestamps.push(now);
    memoryWindows.set(bucketKey, timestamps);
  }
  return { allowed: true, count: timestamps.length, retryAfterSeconds: 0 };
}

/**
 * Sliding-window rate limiter backed by Postgres `security_velocity_events` (via service_role)
 * with an automatic in-memory fallback for local development.
 */
export async function checkAndRecordVelocity(params: {
  eventType:
    | "signup"
    | "roadmap_plan"
    | "teach"
    | "structure"
    | "socratic"
    | "goal_check"
    | "source_upload"
    | "source_process"
    | "syllabus_parse"
    | "source_view"
    | "billing_checkout"
    | "contact";
  ipHash?: string | null;
  deviceHash?: string | null;
  userId?: string | null;
  limit: number;
  windowMs: number;
  recordHit?: boolean;
}): Promise<RateLimitResult> {
  const { eventType, ipHash = null, deviceHash = null, userId = null, limit, windowMs, recordHit = true } = params;

  const bucketKey = `${eventType}:${userId ?? ""}:${ipHash ?? ""}:${deviceHash ?? ""}`;
  const memResult = checkMemoryWindow(bucketKey, limit, windowMs, recordHit);
  if (!memResult.allowed) return memResult;

  const admin = createAdminClient();
  if (!admin) return memResult;

  try {
    const sinceIso = new Date(Date.now() - windowMs).toISOString();
    let query = admin
      .from("security_velocity_events")
      .select("id", { count: "exact", head: true })
      .eq("event_type", eventType)
      .gte("created_at", sinceIso);

    if (userId) query = query.eq("user_id", userId);
    else if (deviceHash) query = query.eq("device_hash", deviceHash);
    else if (ipHash) query = query.eq("ip_hash", ipHash);

    const { count } = await query;
    const currentCount = count ?? 0;

    if (currentCount >= limit) {
      return {
        allowed: false,
        count: currentCount,
        retryAfterSeconds: Math.max(15, Math.ceil(windowMs / 1000 / 2)),
      };
    }

    if (recordHit) {
      await admin.from("security_velocity_events").insert({
        event_type: eventType,
        ip_hash: ipHash,
        device_hash: deviceHash,
        user_id: userId,
      });
    }

    return { allowed: true, count: currentCount + (recordHit ? 1 : 0), retryAfterSeconds: 0 };
  } catch {
    return memResult;
  }
}
