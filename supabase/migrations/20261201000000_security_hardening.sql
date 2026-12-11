-- Security Hardening Migration
-- Closes privilege escalation on token_budgets, profiles, and billing/token RPCs.

-- 0. Ensure expected columns exist on token_budgets (in case 20261016180000 was skipped)
ALTER TABLE public.token_budgets
    ADD COLUMN IF NOT EXISTS tier TEXT DEFAULT 'free',
    ADD COLUMN IF NOT EXISTS cycle_resets_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days'),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 1. Restrict token_budgets to read-only for authenticated users (mutations only via RPC / service_role)
DROP POLICY IF EXISTS "Users insert own token budget" ON public.token_budgets;
DROP POLICY IF EXISTS "Users update own token budget" ON public.token_budgets;
DROP POLICY IF EXISTS "Users manage own token budget" ON public.token_budgets;
DROP POLICY IF EXISTS "Users view own token budget" ON public.token_budgets;

CREATE POLICY "Users view own token budget"
    ON public.token_budgets
    FOR SELECT
    USING (auth.uid() = user_id);

-- 2. Revoke public/authenticated execution of update_user_subscription if present (service_role only)
DO $$ BEGIN
    IF to_regprocedure('public.update_user_subscription(uuid, text, integer)') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.update_user_subscription(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.update_user_subscription(UUID, TEXT, INTEGER) TO service_role;
    END IF;
END $$;

-- 3. Harden increment_token_budget: drop prior VOID signature if needed, require positive tokens and caller identity match
DROP FUNCTION IF EXISTS public.increment_token_budget(UUID, INTEGER);
CREATE OR REPLACE FUNCTION public.increment_token_budget(p_user_id UUID, p_tokens INTEGER)
RETURNS INTEGER AS $$
DECLARE
    v_record RECORD;
    v_current_used INTEGER := 0;
    v_max_monthly INTEGER := 250000;
    v_resets_at TIMESTAMPTZ;
    v_new_total INTEGER;
BEGIN
    IF auth.role() <> 'service_role' AND auth.uid() IS DISTINCT FROM p_user_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Cannot modify another user token budget.';
    END IF;

    IF p_tokens IS NULL OR p_tokens <= 0 THEN
        RAISE EXCEPTION 'INVALID_TOKENS: p_tokens must be a positive integer.';
    END IF;

    SELECT * INTO v_record FROM public.token_budgets WHERE user_id = p_user_id FOR UPDATE;

    IF FOUND THEN
        v_current_used := COALESCE(v_record.tokens_used_current_cycle, 0);
        v_max_monthly := COALESCE(v_record.max_tokens_monthly, 250000);
        v_resets_at := v_record.cycle_resets_at;

        IF v_resets_at IS NOT NULL AND NOW() >= v_resets_at THEN
            v_current_used := 0;
            UPDATE public.token_budgets
            SET tokens_used_current_cycle = 0,
                cycle_resets_at = NOW() + INTERVAL '30 days',
                updated_at = NOW()
            WHERE user_id = p_user_id;
        END IF;

        IF (v_current_used + p_tokens) > v_max_monthly THEN
            RAISE EXCEPTION 'TOKEN_QUOTA_EXCEEDED: User has exhausted their monthly reasoning token budget (% / % tokens used).',
                v_current_used, v_max_monthly;
        END IF;

        v_new_total := v_current_used + p_tokens;
        UPDATE public.token_budgets
        SET tokens_used_current_cycle = v_new_total,
            updated_at = NOW()
        WHERE user_id = p_user_id;

        RETURN v_new_total;
    ELSE
        IF p_tokens > 250000 THEN
            RAISE EXCEPTION 'TOKEN_QUOTA_EXCEEDED: Requested tokens exceed monthly quota.';
        END IF;

        INSERT INTO public.token_budgets (user_id, tokens_used_current_cycle, max_tokens_monthly, updated_at)
        VALUES (p_user_id, p_tokens, 250000, NOW())
        RETURNING tokens_used_current_cycle INTO v_new_total;

        RETURN v_new_total;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.increment_token_budget(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.increment_token_budget(UUID, INTEGER) TO authenticated, service_role;

-- 4. Prevent users from self-promoting subscription_tier or spoofing Stripe IDs on public.profiles
CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF auth.role() <> 'service_role' THEN
        IF TG_OP = 'INSERT' THEN
            NEW.subscription_tier := 'free';
            NEW.stripe_customer_id := NULL;
            NEW.stripe_subscription_id := NULL;
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.subscription_tier := OLD.subscription_tier;
            NEW.stripe_customer_id := OLD.stripe_customer_id;
            NEW.stripe_subscription_id := OLD.stripe_subscription_id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_protect_profile_billing_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_billing_columns
    BEFORE INSERT OR UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.protect_profile_billing_columns();
