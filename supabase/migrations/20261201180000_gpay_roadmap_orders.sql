-- GPay-Only Per-Roadmap Payments & Token Budget Migration
-- Enforces:
--   1. First roadmap free (1 free slot per verified learner, protected against client tampering)
--   2. 3 paid per-roadmap tiers (sprint, mastery, deep) + GPay top-ups via Razorpay UPI/GPay
--   3. Per-roadmap token accounting on public.roadmaps + RLS-protected public.roadmap_orders

-- 1. Track one-time free roadmap slot on profiles
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS free_roadmap_claimed BOOLEAN NOT NULL DEFAULT FALSE;

-- Mark profiles that already own at least one roadmap as having claimed their free slot
UPDATE public.profiles p
SET free_roadmap_claimed = TRUE
WHERE p.free_roadmap_claimed = FALSE
  AND EXISTS (SELECT 1 FROM public.roadmaps r WHERE r.user_id = p.id);

-- 2. Extend roadmaps with per-roadmap tier & token quota columns
ALTER TABLE public.roadmaps
    ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'free_trial',
    ADD COLUMN IF NOT EXISTS token_budget INTEGER NOT NULL DEFAULT 250000,
    ADD COLUMN IF NOT EXISTS tokens_used INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_free_trial BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS order_id UUID;

DO $$ BEGIN
    ALTER TABLE public.roadmaps
        ADD CONSTRAINT roadmaps_tier_check CHECK (tier IN ('free_trial', 'sprint', 'mastery', 'deep'));
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 3. Order ledger for Razorpay GPay-only purchases & roadmap top-ups
CREATE TABLE IF NOT EXISTS public.roadmap_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    roadmap_id UUID REFERENCES public.roadmaps(id) ON DELETE SET NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('new_roadmap', 'topup')),
    tier TEXT NOT NULL CHECK (tier IN ('sprint', 'mastery', 'deep')),
    token_budget INTEGER NOT NULL CHECK (token_budget > 0),
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    currency TEXT NOT NULL DEFAULT 'INR',
    razorpay_order_id TEXT UNIQUE NOT NULL,
    razorpay_qr_id TEXT UNIQUE,
    razorpay_payment_id TEXT UNIQUE,
    qr_image_url TEXT,
    gpay_intent_url TEXT,
    payer_vpa_hash TEXT,
    status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'consumed', 'expired', 'failed')),
    expires_at TIMESTAMPTZ NOT NULL,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_roadmap_orders_user_created
    ON public.roadmap_orders (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_roadmap_orders_status
    ON public.roadmap_orders (user_id, status);

ALTER TABLE public.roadmap_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own roadmap orders" ON public.roadmap_orders;
CREATE POLICY "Users read own roadmap orders"
    ON public.roadmap_orders
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

-- 4. Freeze billing columns against direct client-side mutation (Supabase browser SDK)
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
            NEW.free_roadmap_claimed := OLD.free_roadmap_claimed;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_protect_profile_billing_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_billing_columns
    BEFORE INSERT OR UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.protect_profile_billing_columns();

CREATE OR REPLACE FUNCTION public.protect_roadmap_billing_columns()
RETURNS TRIGGER AS $$
DECLARE
    v_claimed BOOLEAN;
    v_risk_band TEXT;
    v_budget_limit INTEGER := 250000;
BEGIN
    IF auth.role() <> 'service_role' THEN
        IF TG_OP = 'INSERT' THEN
            SELECT p.free_roadmap_claimed INTO v_claimed
            FROM public.profiles p
            WHERE p.id = NEW.user_id
            FOR UPDATE;

            IF COALESCE(v_claimed, FALSE) THEN
                RAISE EXCEPTION 'PAYMENT_REQUIRED: Free starter roadmap already claimed. Unlock a roadmap tier via Google Pay.';
            END IF;

            SELECT srp.risk_band INTO v_risk_band
            FROM public.security_risk_profiles srp
            WHERE srp.user_id = NEW.user_id;

            IF v_risk_band = 'high' THEN
                RAISE EXCEPTION 'PAYMENT_REQUIRED: Free roadmap is restricted on this account. Unlock via Google Pay.';
            ELSIF v_risk_band = 'medium' THEN
                SELECT COALESCE(tb.max_tokens_monthly, 40000) INTO v_budget_limit
                FROM public.token_budgets tb
                WHERE tb.user_id = NEW.user_id;
            END IF;

            UPDATE public.profiles
            SET free_roadmap_claimed = TRUE, updated_at = NOW()
            WHERE id = NEW.user_id;

            NEW.tier := 'free_trial';
            NEW.token_budget := GREATEST(0, COALESCE(v_budget_limit, 250000));
            NEW.tokens_used := 0;
            NEW.is_free_trial := TRUE;
            NEW.order_id := NULL;
        ELSIF TG_OP = 'UPDATE' THEN
            NEW.tier := OLD.tier;
            NEW.token_budget := OLD.token_budget;
            NEW.tokens_used := OLD.tokens_used;
            NEW.is_free_trial := OLD.is_free_trial;
            NEW.order_id := OLD.order_id;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_protect_roadmap_billing_columns ON public.roadmaps;
CREATE TRIGGER trg_protect_roadmap_billing_columns
    BEFORE INSERT OR UPDATE ON public.roadmaps
    FOR EACH ROW EXECUTE FUNCTION public.protect_roadmap_billing_columns();

-- 5. Atomic server-only RPCs for roadmap token accounting & paid GPay order redemption
CREATE OR REPLACE FUNCTION public.consume_roadmap_tokens(
    p_user_id UUID,
    p_roadmap_id UUID,
    p_tokens INTEGER
)
RETURNS BOOLEAN AS $$
DECLARE
    v_used INTEGER;
    v_budget INTEGER;
BEGIN
    IF p_tokens IS NULL OR p_tokens <= 0 THEN
        RETURN TRUE;
    END IF;

    SELECT tokens_used, token_budget INTO v_used, v_budget
    FROM public.roadmaps
    WHERE id = p_roadmap_id AND user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    UPDATE public.roadmaps
    SET tokens_used = COALESCE(tokens_used, 0) + p_tokens,
        updated_at = NOW()
    WHERE id = p_roadmap_id AND user_id = p_user_id;

    RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.claim_free_roadmap_slot(p_user_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE public.profiles
    SET free_roadmap_claimed = TRUE,
        updated_at = NOW()
    WHERE id = p_user_id AND free_roadmap_claimed = FALSE;

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated > 0;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.consume_paid_roadmap_order(
    p_user_id UUID,
    p_order_id UUID,
    p_roadmap_id UUID
)
RETURNS INTEGER AS $$
DECLARE
    v_budget INTEGER := 0;
BEGIN
    UPDATE public.roadmap_orders
    SET status = 'consumed',
        roadmap_id = p_roadmap_id,
        updated_at = NOW()
    WHERE id = p_order_id
      AND user_id = p_user_id
      AND purpose = 'new_roadmap'
      AND status = 'paid'
    RETURNING token_budget INTO v_budget;

    RETURN COALESCE(v_budget, 0);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.apply_paid_topup_order(p_order_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    v_order RECORD;
BEGIN
    SELECT * INTO v_order
    FROM public.roadmap_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND OR v_order.purpose <> 'topup' OR v_order.status <> 'paid' OR v_order.roadmap_id IS NULL THEN
        RETURN FALSE;
    END IF;

    UPDATE public.roadmaps
    SET token_budget = COALESCE(token_budget, 0) + v_order.token_budget,
        tier = CASE
            WHEN v_order.tier = 'deep' THEN 'deep'
            WHEN v_order.tier = 'mastery' AND tier IN ('free_trial', 'sprint') THEN 'mastery'
            WHEN v_order.tier = 'sprint' AND tier = 'free_trial' THEN 'sprint'
            ELSE tier
        END,
        updated_at = NOW()
    WHERE id = v_order.roadmap_id AND user_id = v_order.user_id;

    UPDATE public.roadmap_orders
    SET status = 'consumed',
        updated_at = NOW()
    WHERE id = p_order_id;

    RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.consume_roadmap_tokens(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_free_roadmap_slot(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_paid_roadmap_order(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_paid_topup_order(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.consume_roadmap_tokens(UUID, UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_free_roadmap_slot(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_paid_roadmap_order(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_paid_topup_order(UUID) TO service_role;
