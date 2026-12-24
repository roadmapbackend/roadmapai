-- One row per weekly admin recap email sent, so the cron can't email the same week twice.
-- Row-level security is on with no policies: only the service role (the server) can read or write it.
CREATE TABLE IF NOT EXISTS public.admin_recap_runs (
    week_start DATE PRIMARY KEY,
    recipient TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_recap_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_recap_runs FROM anon, authenticated;
