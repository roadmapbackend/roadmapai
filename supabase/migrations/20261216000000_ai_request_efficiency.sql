-- Fewer, measurable AI and payment requests.
--   1. ai_call_attempts: one row per Gemini HTTP attempt, including failures (server-only)
--   2. Shared per-model request limits across all Cloud Run instances (server-only RPCs)
--   3. One lesson generation per topic at a time
--   4. Throttle Razorpay reconciliation per order
-- Everything here is additive. Rollback: drop the objects below; the app falls back when they are missing.

-- 1. Attempt log -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_call_attempts (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    request_id UUID NOT NULL,
    task TEXT NOT NULL,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    attempt SMALLINT NOT NULL,
    model TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN (
        'success', 'rate_limited_minute', 'rate_limited_day', 'server_error', 'client_error',
        'model_not_found', 'timeout', 'network_error', 'invalid_output', 'blocked', 'skipped_local_limit'
    )),
    http_status SMALLINT,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_ai_call_attempts_created ON public.ai_call_attempts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_call_attempts_request ON public.ai_call_attempts (request_id);

ALTER TABLE public.ai_call_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_call_attempts FROM anon, authenticated;

-- 2. Shared model limits -----------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_model_usage (
    model TEXT NOT NULL,
    window_kind TEXT NOT NULL CHECK (window_kind IN ('minute', 'day')),
    window_start TIMESTAMPTZ NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (model, window_kind, window_start)
);

CREATE TABLE IF NOT EXISTS public.ai_model_blocks (
    model TEXT PRIMARY KEY,
    blocked_until TIMESTAMPTZ NOT NULL,
    reason TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.ai_model_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_model_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_model_usage FROM anon, authenticated;
REVOKE ALL ON public.ai_model_blocks FROM anon, authenticated;

-- Gemini daily quotas reset at midnight Pacific time
CREATE OR REPLACE FUNCTION public.ai_quota_day_start()
RETURNS TIMESTAMPTZ AS $$
    SELECT (date_trunc('day', NOW() AT TIME ZONE 'America/Los_Angeles')) AT TIME ZONE 'America/Los_Angeles';
$$ LANGUAGE sql STABLE;

-- Takes one request slot for a model. Returns 'ok', 'minute', 'day' or 'blocked'.
CREATE OR REPLACE FUNCTION public.ai_acquire_model_slot(p_model TEXT, p_rpm INTEGER, p_rpd INTEGER)
RETURNS TEXT AS $$
DECLARE
    v_minute TIMESTAMPTZ := date_trunc('minute', NOW());
    v_day TIMESTAMPTZ := public.ai_quota_day_start();
    v_count INTEGER;
BEGIN
    IF EXISTS (SELECT 1 FROM public.ai_model_blocks WHERE model = p_model AND blocked_until > NOW()) THEN
        RETURN 'blocked';
    END IF;

    INSERT INTO public.ai_model_usage AS u (model, window_kind, window_start, request_count)
    VALUES (p_model, 'minute', v_minute, 1)
    ON CONFLICT (model, window_kind, window_start)
    DO UPDATE SET request_count = u.request_count + 1
    WHERE u.request_count < p_rpm
    RETURNING request_count INTO v_count;
    IF v_count IS NULL THEN
        RETURN 'minute';
    END IF;

    INSERT INTO public.ai_model_usage AS u (model, window_kind, window_start, request_count)
    VALUES (p_model, 'day', v_day, 1)
    ON CONFLICT (model, window_kind, window_start)
    DO UPDATE SET request_count = u.request_count + 1
    WHERE u.request_count < p_rpd
    RETURNING request_count INTO v_count;
    IF v_count IS NULL THEN
        UPDATE public.ai_model_usage
        SET request_count = request_count - 1
        WHERE model = p_model AND window_kind = 'minute' AND window_start = v_minute;
        RETURN 'day';
    END IF;

    IF random() < 0.02 THEN
        DELETE FROM public.ai_model_usage WHERE window_start < NOW() - INTERVAL '3 days';
    END IF;
    RETURN 'ok';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Stops using a model for p_seconds, or until the next daily quota reset when p_seconds is NULL
CREATE OR REPLACE FUNCTION public.ai_block_model(p_model TEXT, p_reason TEXT, p_seconds INTEGER DEFAULT NULL)
RETURNS VOID AS $$
DECLARE
    v_until TIMESTAMPTZ := CASE
        WHEN p_seconds IS NULL THEN public.ai_quota_day_start() + INTERVAL '1 day'
        ELSE NOW() + make_interval(secs => GREATEST(1, p_seconds))
    END;
BEGIN
    INSERT INTO public.ai_model_blocks (model, blocked_until, reason, updated_at)
    VALUES (p_model, v_until, p_reason, NOW())
    ON CONFLICT (model) DO UPDATE
    SET blocked_until = GREATEST(public.ai_model_blocks.blocked_until, EXCLUDED.blocked_until),
        reason = EXCLUDED.reason,
        updated_at = NOW();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 3. One lesson generation per topic at a time --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.lesson_generation_locks (
    topic_id UUID PRIMARY KEY REFERENCES public.roadmap_topics(id) ON DELETE CASCADE,
    locked_until TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.lesson_generation_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lesson_generation_locks FROM anon, authenticated;

-- TRUE if this caller may generate the lesson now; an expired lock is taken over
CREATE OR REPLACE FUNCTION public.claim_lesson_generation(p_topic_id UUID, p_ttl_seconds INTEGER)
RETURNS BOOLEAN AS $$
DECLARE
    v_rows INTEGER;
BEGIN
    INSERT INTO public.lesson_generation_locks AS l (topic_id, locked_until)
    VALUES (p_topic_id, NOW() + make_interval(secs => p_ttl_seconds))
    ON CONFLICT (topic_id) DO UPDATE
    SET locked_until = EXCLUDED.locked_until, created_at = NOW()
    WHERE l.locked_until < NOW();
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.release_lesson_generation(p_topic_id UUID)
RETURNS VOID AS $$
    DELETE FROM public.lesson_generation_locks WHERE topic_id = p_topic_id;
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public;

-- 4. Razorpay reconciliation throttle -------------------------------------------------------------
ALTER TABLE public.roadmap_orders ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ;

-- TRUE when this caller may ask Razorpay about the order now (at most once per p_min_seconds)
CREATE OR REPLACE FUNCTION public.claim_order_reconcile(p_order_id UUID, p_min_seconds INTEGER)
RETURNS BOOLEAN AS $$
DECLARE
    v_rows INTEGER;
BEGIN
    UPDATE public.roadmap_orders
    SET last_reconciled_at = NOW()
    WHERE id = p_order_id
      AND status = 'created'
      AND (last_reconciled_at IS NULL OR last_reconciled_at < NOW() - make_interval(secs => p_min_seconds));
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.ai_acquire_model_slot(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_block_model(TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_lesson_generation(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_lesson_generation(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_order_reconcile(UUID, INTEGER) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ai_acquire_model_slot(TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_block_model(TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_lesson_generation(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_lesson_generation(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_order_reconcile(UUID, INTEGER) TO service_role;
