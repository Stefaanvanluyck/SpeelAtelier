-- ============================================================================
-- THEMA-UITLEG
-- ============================================================================
-- Optionele uitleg per thema. Wordt op de website getoond als tooltip
-- wanneer een bezoeker met de muis over het thema hovert.
--
-- UITVOEREN IN: Supabase Dashboard → SQL Editor → Run   (idempotent)
-- ============================================================================

ALTER TABLE public.themes ADD COLUMN IF NOT EXISTS description text;

ALTER TABLE public.themes DROP CONSTRAINT IF EXISTS themes_description_len;
ALTER TABLE public.themes ADD CONSTRAINT themes_description_len
    CHECK (description IS NULL OR char_length(description) <= 1000);

-- Bezoekers mogen de uitleg lezen
GRANT SELECT (description) ON public.themes TO anon;
