-- Phase A Migration: Probabilistic Multi-Signal Risk Engine & Velocity Store
-- Strictly service_role-only (RLS enabled with zero policies for anon/authenticated).

CREATE TABLE IF NOT EXISTS public.security_risk_profiles (
    user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    canonical_email_hash TEXT NOT NULL,
    device_hash TEXT,
    ip_hash TEXT,
    subnet_hash TEXT,
    payment_fp_hash TEXT,
    risk_score INTEGER NOT NULL DEFAULT 0,
    risk_band TEXT NOT NULL DEFAULT 'low' CHECK (risk_band IN ('low', 'medium', 'high')),
    signals JSONB NOT NULL DEFAULT '{}'::jsonb,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_risk_canonical_email ON public.security_risk_profiles (canonical_email_hash);
CREATE INDEX IF NOT EXISTS idx_risk_device_hash ON public.security_risk_profiles (device_hash) WHERE device_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_risk_ip_hash ON public.security_risk_profiles (ip_hash) WHERE ip_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_risk_payment_fp ON public.security_risk_profiles (payment_fp_hash) WHERE payment_fp_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.security_velocity_events (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    ip_hash TEXT,
    device_hash TEXT,
    user_id UUID,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vel_type_ip_created ON public.security_velocity_events (event_type, ip_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vel_type_device_created ON public.security_velocity_events (event_type, device_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vel_type_user_created ON public.security_velocity_events (event_type, user_id, created_at DESC);

ALTER TABLE public.security_risk_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_velocity_events ENABLE ROW LEVEL SECURITY;

-- Service-role RPC to apply risk-calibrated monthly token budget atomically
CREATE OR REPLACE FUNCTION public.apply_risk_token_budget(
    p_user_id UUID,
    p_max_tokens INTEGER
)
RETURNS VOID AS $$
BEGIN
    IF auth.role() <> 'service_role' THEN
        RAISE EXCEPTION 'UNAUTHORIZED: service_role required.';
    END IF;

    INSERT INTO public.token_budgets (user_id, tokens_used_current_cycle, max_tokens_monthly, updated_at)
    VALUES (p_user_id, 0, GREATEST(0, p_max_tokens), NOW())
    ON CONFLICT (user_id) DO UPDATE
    SET max_tokens_monthly = CASE
            WHEN public.token_budgets.tier = 'pro' THEN public.token_budgets.max_tokens_monthly
            ELSE GREATEST(0, p_max_tokens)
        END,
        updated_at = NOW();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

REVOKE ALL ON FUNCTION public.apply_risk_token_budget(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_risk_token_budget(UUID, INTEGER) TO service_role;
