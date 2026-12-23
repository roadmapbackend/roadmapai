-- Halve the free roadmap's token budget: 50,000 -> 25,000.
-- Only new free roadmaps get the lower budget; roadmaps that already exist keep theirs.
-- Same trigger function as 20261217000000_billing_exempt_test_accounts.sql with only c_free_budget changed.

CREATE OR REPLACE FUNCTION public.protect_roadmap_billing_columns()
RETURNS TRIGGER AS $$
DECLARE
    c_free_budget CONSTANT INTEGER := 25000; -- keep in sync with FREE_ROADMAP_TOKEN_BUDGET in lib/billing/tiers.ts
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

ALTER TABLE public.roadmaps ALTER COLUMN token_budget SET DEFAULT 25000;
