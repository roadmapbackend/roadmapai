-- Roadmap modes (general / syllabus / materials) and the learner's own sources.
-- Everything here is private to its owner: browsers can only read their own rows, and every write goes through
-- the server (service role), so users cannot change a file's status, page count, tokens or roadmap.

ALTER TABLE public.roadmaps
    ADD COLUMN IF NOT EXISTS source_mode TEXT NOT NULL DEFAULT 'general'
    CHECK (source_mode IN ('general', 'syllabus', 'materials'));

-- One row per uploaded file or pasted syllabus
CREATE TABLE IF NOT EXISTS public.learning_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    -- Empty until the roadmap is created; set back to empty when the roadmap is deleted (then cleaned up)
    roadmap_id UUID REFERENCES public.roadmaps(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('syllabus', 'material')),
    input_type TEXT NOT NULL CHECK (input_type IN ('pdf', 'pptx', 'docx', 'text', 'image')),
    title TEXT NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
    storage_path TEXT CHECK (storage_path IS NULL OR storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|pptx|docx|txt|md|jpg|png|webp)$'),
    byte_size BIGINT NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
    sha256 TEXT CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
    page_count INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'extracting', 'ready', 'failed')),
    error TEXT CHECK (error IS NULL OR char_length(error) <= 300),
    retries INTEGER NOT NULL DEFAULT 0,
    -- Next page to read with Gemini, for scanned PDFs processed over several requests
    progress_cursor INTEGER NOT NULL DEFAULT 0,
    extracted_tokens INTEGER NOT NULL DEFAULT 0,
    ai_tokens_spent INTEGER NOT NULL DEFAULT 0,
    flagged_count INTEGER NOT NULL DEFAULT 0,
    -- Compact outline for the planner: [{ref, heading, gist, pages, tokens}]
    outline JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- Scanned pages (or the photo) still to be read by the AI
    vision_pages INTEGER[] NOT NULL DEFAULT '{}',
    -- Plain-language notes for the learner ("3 hidden slides were skipped")
    notes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_learning_sources_user ON public.learning_sources (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_sources_roadmap ON public.learning_sources (roadmap_id);
CREATE INDEX IF NOT EXISTS idx_learning_sources_hash ON public.learning_sources (user_id, sha256) WHERE sha256 IS NOT NULL;

-- Extracted text in pieces of roughly 600-900 tokens
CREATE TABLE IF NOT EXISTS public.source_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID NOT NULL REFERENCES public.learning_sources(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    page_start INTEGER,
    page_end INTEGER,
    heading TEXT NOT NULL DEFAULT '' CHECK (char_length(heading) <= 300),
    content TEXT NOT NULL CHECK (char_length(content) <= 8000),
    token_estimate INTEGER NOT NULL DEFAULT 0,
    -- Pieces that look like instructions aimed at the AI are kept out of every prompt
    flagged BOOLEAN NOT NULL DEFAULT FALSE,
    flag_reason TEXT CHECK (flag_reason IS NULL OR char_length(flag_reason) <= 120),
    tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', coalesce(heading, '') || ' ' || content)) STORED,
    UNIQUE (source_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_source_chunks_tsv ON public.source_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_source_chunks_user ON public.source_chunks (user_id);

-- A syllabus as the learner confirmed it: units, topics and subtopics in order
CREATE TABLE IF NOT EXISTS public.syllabus_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID NOT NULL REFERENCES public.learning_sources(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    parent_id UUID REFERENCES public.syllabus_items(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    code TEXT NOT NULL DEFAULT '' CHECK (char_length(code) <= 40),
    title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
    details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 2000),
    weight NUMERIC CHECK (weight IS NULL OR (weight >= 0 AND weight <= 100)),
    uncertain BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (source_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_syllabus_items_source ON public.syllabus_items (source_id, ordinal);

-- Which syllabus items and which pieces of the materials each topic covers, and what each lesson used
ALTER TABLE public.roadmap_topics
    ADD COLUMN IF NOT EXISTS syllabus_item_ids UUID[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS source_chunk_ids UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE public.topic_lessons
    ADD COLUMN IF NOT EXISTS grounding JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Owner-only reads; no browser writes at all
ALTER TABLE public.learning_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.source_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.syllabus_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners read their sources" ON public.learning_sources;
CREATE POLICY "Owners read their sources" ON public.learning_sources FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Owners read their source chunks" ON public.source_chunks;
CREATE POLICY "Owners read their source chunks" ON public.source_chunks FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Owners read their syllabus items" ON public.syllabus_items;
CREATE POLICY "Owners read their syllabus items" ON public.syllabus_items FOR SELECT USING (auth.uid() = user_id);

REVOKE ALL ON public.learning_sources, public.source_chunks, public.syllabus_items FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.learning_sources, public.source_chunks, public.syllabus_items FROM authenticated;
GRANT SELECT ON public.learning_sources, public.source_chunks, public.syllabus_items TO authenticated;
GRANT ALL ON public.learning_sources, public.source_chunks, public.syllabus_items TO service_role;

-- Keyword search over one roadmap's materials. The query is a parameter, never spliced into SQL.
-- SECURITY INVOKER: a signed-in caller only ever sees their own pieces (row-level security applies).
CREATE OR REPLACE FUNCTION public.search_source_chunks(p_roadmap_id UUID, p_query TEXT, p_limit INTEGER DEFAULT 6)
RETURNS TABLE (
    id UUID,
    source_id UUID,
    ordinal INTEGER,
    page_start INTEGER,
    page_end INTEGER,
    heading TEXT,
    content TEXT,
    token_estimate INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    SELECT c.id, c.source_id, c.ordinal, c.page_start, c.page_end, c.heading, c.content, c.token_estimate
    FROM public.source_chunks c
    JOIN public.learning_sources s ON s.id = c.source_id
    WHERE s.roadmap_id = p_roadmap_id
      AND s.status = 'ready'
      AND NOT c.flagged
      AND c.tsv @@ websearch_to_tsquery('simple', left(coalesce(p_query, ''), 200))
    ORDER BY ts_rank(c.tsv, websearch_to_tsquery('simple', left(coalesce(p_query, ''), 200))) DESC, c.ordinal
    LIMIT least(greatest(coalesce(p_limit, 6), 1), 12);
$$;
REVOKE ALL ON FUNCTION public.search_source_chunks(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_source_chunks(UUID, TEXT, INTEGER) TO authenticated, service_role;

-- Private storage bucket for the original files. No storage policies are added on purpose:
-- browsers upload with a one-file signed link made by the server, and open files with 5-minute signed links,
-- so nobody can list or read the bucket directly. The bucket also enforces size and type limits itself.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'storage')
       AND EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES (
            'learning-sources',
            'learning-sources',
            FALSE,
            26214400,
            ARRAY[
                'application/pdf',
                'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'text/plain',
                'text/markdown',
                'image/jpeg',
                'image/png',
                'image/webp'
            ]
        )
        ON CONFLICT (id) DO UPDATE
        SET public = FALSE,
            file_size_limit = EXCLUDED.file_size_limit,
            allowed_mime_types = EXCLUDED.allowed_mime_types;
    END IF;
END $$;
