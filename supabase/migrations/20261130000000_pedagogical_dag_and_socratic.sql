-- Phase 1 & 4 Migration: Pedagogical Concept Edges & Closed-Loop Learner State
-- Safe additive migration (existing roadmaps continue working via metadata fallback)

-- 1. Typed pedagogical edges connecting concepts/topics across days (Novakian propositions)
CREATE TABLE IF NOT EXISTS public.roadmap_edges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    roadmap_id UUID NOT NULL REFERENCES public.roadmaps(id) ON DELETE CASCADE,
    from_topic_id UUID NOT NULL REFERENCES public.roadmap_topics(id) ON DELETE CASCADE,
    to_topic_id UUID NOT NULL REFERENCES public.roadmap_topics(id) ON DELETE CASCADE,
    relation TEXT NOT NULL CHECK (relation IN ('prerequisite_for', 'builds_on', 'contrasts_with', 'synthesizes')),
    rationale TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (roadmap_id, from_topic_id, to_topic_id, relation)
);

-- 2. Persistent Socratic claims, 4D mastery, confidence calibration, and spaced-review schedule
CREATE TABLE IF NOT EXISTS public.learner_topic_state (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    topic_id UUID NOT NULL REFERENCES public.roadmap_topics(id) ON DELETE CASCADE,
    roadmap_id UUID NOT NULL REFERENCES public.roadmaps(id) ON DELETE CASCADE,
    socratic_state JSONB DEFAULT '{}'::jsonb,
    mastery_avg NUMERIC(5,2) DEFAULT 0,
    retrieval_passed BOOLEAN DEFAULT FALSE,
    misconceptions JSONB DEFAULT '[]'::jsonb,
    last_practiced_at TIMESTAMPTZ DEFAULT NOW(),
    next_review_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (user_id, topic_id)
);

ALTER TABLE public.roadmap_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learner_topic_state ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users manage own roadmap edges') THEN
        CREATE POLICY "Users manage own roadmap edges" ON public.roadmap_edges FOR ALL USING (
            roadmap_id IN (SELECT id FROM public.roadmaps WHERE user_id = auth.uid())
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Users manage own learner topic state') THEN
        CREATE POLICY "Users manage own learner topic state" ON public.learner_topic_state FOR ALL USING (auth.uid() = user_id);
    END IF;
END $$;
