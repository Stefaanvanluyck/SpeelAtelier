-- ============================================================================
-- NIEUWSBRIEF / MAILINGLIJST — jufvalerie.be / SpeelAtelier
-- ============================================================================
-- Doel: bezoekers kunnen zich via de homepage ("Mis geen enkel thema 💌")
-- inschrijven om een seintje te krijgen bij nieuwe thema's en zaterdagen.
--
-- Rechten:
--   * anon (iedereen op de website) : ENKEL INSERT van (email, name).
--                                      Geen SELECT/UPDATE/DELETE: e-mailadressen
--                                      blijven privé.
--   * authenticated                : enkel leden van admin_users hebben volledige
--                                      toegang (zelfde aanpak als in
--                                      rls_hardening.sql / beurtenkaarten.sql).
--
-- Dubbele inschrijving (zelfde e-mail, hoofdletterongevoelig) geeft fout
-- 23505 (unique_violation); de website toont dan "Je staat al op de lijst".
--
-- Idempotent: mag meerdere keren uitgevoerd worden.
--
-- UITVOEREN IN:  Supabase Dashboard  →  SQL Editor  →  Run
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tabel aanmaken
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.newsletter_subscribers (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email           text        NOT NULL,
    name            text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    unsubscribed_at timestamptz
);

-- ---------------------------------------------------------------------------
-- 2. Controles (idempotent: eerst droppen, dan opnieuw toevoegen)
-- ---------------------------------------------------------------------------
ALTER TABLE public.newsletter_subscribers
    DROP CONSTRAINT IF EXISTS newsletter_subscribers_email_check;
ALTER TABLE public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_email_check
    CHECK (
        char_length(email) <= 254
        AND email ~* '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'
    );

ALTER TABLE public.newsletter_subscribers
    DROP CONSTRAINT IF EXISTS newsletter_subscribers_name_check;
ALTER TABLE public.newsletter_subscribers
    ADD CONSTRAINT newsletter_subscribers_name_check
    CHECK (name IS NULL OR char_length(name) <= 100);

-- ÉÉN inschrijving per e-mailadres (hoofdletterongevoelig).
CREATE UNIQUE INDEX IF NOT EXISTS newsletter_subscribers_email_lower_uidx
    ON public.newsletter_subscribers (LOWER(email));

-- ---------------------------------------------------------------------------
-- 3. RLS inschakelen
-- ---------------------------------------------------------------------------
ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. Rechten (grants)
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.newsletter_subscribers FROM anon;
GRANT INSERT (email, name) ON public.newsletter_subscribers TO anon;

GRANT ALL ON public.newsletter_subscribers TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Policies
-- ---------------------------------------------------------------------------

-- anon: mag zich enkel inschrijven (geen lezen!)
DROP POLICY IF EXISTS "anon_insert_newsletter" ON public.newsletter_subscribers;
CREATE POLICY "anon_insert_newsletter"
    ON public.newsletter_subscribers
    FOR INSERT
    TO anon
    WITH CHECK (true);

-- alleen admin_users mogen de lijst beheren
DROP POLICY IF EXISTS "admin_full_newsletter" ON public.newsletter_subscribers;
CREATE POLICY "admin_full_newsletter"
    ON public.newsletter_subscribers TO authenticated
    USING (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE email = LOWER(auth.jwt() ->> 'email')
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM public.admin_users
        WHERE email = LOWER(auth.jwt() ->> 'email')
    ));
