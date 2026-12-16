-- Billing-exempt test accounts: unlimited roadmaps of any length, no payment.
-- Only the SQL editor or the service role can set profiles.billing_exempt; users cannot set it on themselves.
-- To exempt an account (verified email only), run in the SQL editor:
--   UPDATE public.profiles p SET billing_exempt = TRUE
--   FROM auth.users u
--   WHERE u.id = p.id AND u.email_confirmed_at IS NOT NULL AND lower(u.email) IN ('someone@example.com');
-- To remove it: UPDATE public.profiles SET billing_exempt = FALSE WHERE billing_exempt;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS billing_exempt BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF auth.role() <> 'service_role' THEN
        IF TG_OP = 'INSERT' THEN
            NEW.subscription_tier := 'free';
            NEW.stripe_customer_id := NULL;
            NEW.stripe_subscription_id := NULL;
            NEW.free_roadmap_claimed := FALSE;
            NEW.billing_exempt := FALSE;
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.subscription_tier := OLD.subscription_tier;
            NEW.stripe_customer_id := OLD.stripe_customer_id;
            NEW.stripe_subscription_id := OLD.stripe_subscription_id;
            NEW.free_roadmap_claimed := OLD.free_roadmap_claimed OR COALESCE(NEW.free_roadmap_claimed, FALSE);
            NEW.billing_exempt := OLD.billing_exempt;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.protect_roadmap_billing_columns()
RETURNS TRIGGER AS $$
DECLARE
    c_free_budget CONSTANT INTEGER := 50000; -- keep in sync with FREE_ROADMAP_TOKEN_BUDGET in lib/billing/tiers.ts
    c_free_max_days CONSTANT INTEGER := 7; -- keep in sync with FREE_ROADMAP_MAX_DAYS in lib/billing/tiers.ts
    v_role TEXT := auth.role();
    c_exempt_budget CONSTANT INTEGER := 600000; -- ROADMAP_TIERS.deep.tokenBudget in lib/billing/tiers.ts
    v_claimed BOOLEAN;
    v_exempt BOOLEAN;
    v_risk_band TEXT;
    v_budget_limit INTEGER := c_free_budget;
BEGIN
    -- No API role: SQL editor / migrations
    IF v_role IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF v_role <> 'service_role' THEN
            NEW.tier := OLD.tier;
            NEW.token_budget := OLD.token_budget;
            NEW.tokens_used := OLD.tokens_used;
            NEW.is_free_trial := OLD.is_free_trial;
            NEW.order_id := OLD.order_id;
            -- A free roadmap cannot be stretched after it is created
            IF OLD.tier = 'free_trial' THEN
                NEW.total_days := LEAST(NEW.total_days, GREATEST(OLD.total_days, c_free_max_days));
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    -- Only the server can attach a paid order
    IF v_role <> 'service_role' THEN
        NEW.order_id := NULL;
        NEW.tokens_used := 0;
        NEW.token_budget := c_free_budget;
    ELSIF NEW.order_id IS NOT NULL THEN
        RETURN NEW;
    END IF;

    -- Lock the profile so two simultaneous requests cannot both take the free slot
    SELECT p.free_roadmap_claimed, p.billing_exempt INTO v_claimed, v_exempt
    FROM public.profiles p
    WHERE p.id = NEW.user_id
    FOR UPDATE;

    -- Test accounts: any number of roadmaps, any length, no payment, Deep Dive allowance
    IF COALESCE(v_exempt, FALSE) THEN
        NEW.tier := 'deep';
        NEW.is_free_trial := FALSE;
        NEW.token_budget := c_exempt_budget;
        RETURN NEW;
    END IF;

    -- The server claims the slot (claim_free_roadmap_slot) just before inserting, so for it
    -- a TRUE flag is expected and only an existing free roadmap blocks.
    IF (v_role <> 'service_role' AND COALESCE(v_claimed, FALSE))
        OR EXISTS (
            SELECT 1 FROM public.roadmaps r
            WHERE r.user_id = NEW.user_id AND r.order_id IS NULL
        )
    THEN
        RAISE EXCEPTION 'PAYMENT_REQUIRED: Free starter roadmap already claimed. Unlock a roadmap tier via Google Pay.';
    END IF;

    IF NEW.total_days > c_free_max_days THEN
        RAISE EXCEPTION 'PAYMENT_REQUIRED: The free roadmap covers up to % days. Unlock a longer one via Google Pay.', c_free_max_days;
    END IF;

    SELECT srp.risk_band INTO v_risk_band
    FROM public.security_risk_profiles srp
    WHERE srp.user_id = NEW.user_id;

    IF v_risk_band = 'high' THEN
        RAISE EXCEPTION 'PAYMENT_REQUIRED: Free roadmap is restricted on this account. Unlock via Google Pay.';
    ELSIF v_risk_band = 'medium' THEN
        SELECT tb.max_tokens_monthly INTO v_budget_limit
        FROM public.token_budgets tb
        WHERE tb.user_id = NEW.user_id;
        v_budget_limit := COALESCE(v_budget_limit, 40000);
    END IF;

    UPDATE public.profiles
    SET free_roadmap_claimed = TRUE, updated_at = NOW()
    WHERE id = NEW.user_id AND free_roadmap_claimed = FALSE;

    NEW.tier := 'free_trial';
    NEW.is_free_trial := TRUE;
    NEW.token_budget := GREATEST(0, LEAST(NEW.token_budget, v_budget_limit, c_free_budget));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
