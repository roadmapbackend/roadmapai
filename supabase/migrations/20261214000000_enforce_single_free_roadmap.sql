-- Enforce exactly one free roadmap per learner, sized to the first paid tier (Sprint, 100,000 tokens).
--
-- Fixes: trg_protect_roadmap_billing_columns set profiles.free_roadmap_claimed = TRUE, but for
-- signed-in users trg_protect_profile_billing_columns immediately restored the old FALSE value,
-- so the free slot was never used up. Service-role inserts were not checked at all.

-- 1. free_roadmap_claimed is one-way for users: it can become TRUE, never go back to FALSE
CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF auth.role() <> 'service_role' THEN
        IF TG_OP = 'INSERT' THEN
            NEW.subscription_tier := 'free';
            NEW.stripe_customer_id := NULL;
            NEW.stripe_subscription_id := NULL;
            NEW.free_roadmap_claimed := FALSE;
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.subscription_tier := OLD.subscription_tier;
            NEW.stripe_customer_id := OLD.stripe_customer_id;
            NEW.stripe_subscription_id := OLD.stripe_subscription_id;
            NEW.free_roadmap_claimed := OLD.free_roadmap_claimed OR COALESCE(NEW.free_roadmap_claimed, FALSE);
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- Deleting and re-creating a profile would reset the flag. Account deletion (auth.users cascade) still works.
REVOKE DELETE ON public.profiles FROM anon, authenticated;

-- 2. Every roadmap without a paid order counts as the free one, whoever inserts it
CREATE OR REPLACE FUNCTION public.protect_roadmap_billing_columns()
RETURNS TRIGGER AS $$
DECLARE
    c_free_budget CONSTANT INTEGER := 100000; -- keep in sync with ROADMAP_TIERS.sprint in lib/billing/tiers.ts
    v_role TEXT := auth.role();
    v_claimed BOOLEAN;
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
    SELECT p.free_roadmap_claimed INTO v_claimed
    FROM public.profiles p
    WHERE p.id = NEW.user_id
    FOR UPDATE;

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

ALTER TABLE public.roadmaps ALTER COLUMN token_budget SET DEFAULT 100000;

-- 3. Repair accounts whose claim was lost. Existing roadmaps and their budgets are left as they are.
UPDATE public.profiles p
SET free_roadmap_claimed = TRUE
WHERE p.free_roadmap_claimed = FALSE
  AND EXISTS (SELECT 1 FROM public.roadmaps r WHERE r.user_id = p.id AND r.order_id IS NULL);
