-- ============================================================================
-- BEURTENKAART ONLINE KOPEN — jufvalerie.be / SpeelAtelier
-- ============================================================================
-- Draai dit script NA beurtenkaarten.sql en security_hardening_2026.sql.
-- Idempotent.
--
-- Flow:
--   index.html -> Edge Function create-beurtenkaart-payment
--      -> rij in beurtenkaart_aankopen (pending) + Mollie-betaling
--   Mollie -> Edge Function beurtenkaart-webhook
--      -> bij 'paid': grant_beurtenkaart_aankoop() telt de beurten bij
--         (exact één keer per aankoop, ook bij herhaalde webhooks).
--
-- UITVOEREN:  Supabase Dashboard > SQL Editor > hele bestand plakken > Run
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.beurtenkaart_aankopen (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    public_token      uuid NOT NULL DEFAULT gen_random_uuid(),
    name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    email             text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
    type              smallint NOT NULL CHECK (type IN (5, 10)),
    amount            numeric(10,2) NOT NULL CHECK (amount > 0),
    payment_status    text NOT NULL DEFAULT 'pending'
                      CHECK (payment_status IN ('pending','paid','failed','cancelled','expired')),
    mollie_payment_id text,
    paid_at           timestamptz,
    granted_at        timestamptz,          -- gezet zodra beurten toegekend zijn
    created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bk_aankopen_email
    ON public.beurtenkaart_aankopen (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_bk_aankopen_created
    ON public.beurtenkaart_aankopen (created_at DESC);

ALTER TABLE public.beurtenkaart_aankopen ENABLE ROW LEVEL SECURITY;

-- Bezoekers: geen rechtstreekse toegang (alles via Edge Functions).
REVOKE ALL ON public.beurtenkaart_aankopen FROM anon;

DROP POLICY IF EXISTS admin_read_bk_aankopen ON public.beurtenkaart_aankopen;
CREATE POLICY admin_read_bk_aankopen ON public.beurtenkaart_aankopen
    FOR SELECT TO authenticated
    USING (public.is_admin());


-- ---------------------------------------------------------------------------
-- Beurten toekennen na betaling (idempotent, enkel service role)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.grant_beurtenkaart_aankoop(p_aankoop_id uuid)
RETURNS boolean          -- true = nu toegekend, false = was al toegekend
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row public.beurtenkaart_aankopen%ROWTYPE;
BEGIN
    IF NOT public.is_service_role() THEN
        RAISE EXCEPTION 'Niet toegestaan' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_row
    FROM public.beurtenkaart_aankopen
    WHERE id = p_aankoop_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Aankoop niet gevonden' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.payment_status <> 'paid' THEN
        RAISE EXCEPTION 'Aankoop is niet betaald' USING ERRCODE = 'P0001';
    END IF;
    IF v_row.granted_at IS NOT NULL THEN
        RETURN false;
    END IF;

    -- Bestaande kaart: beurten bijtellen, type = laatst gekochte kaart.
    UPDATE public.beurtenkaarten
    SET aantal_starts = aantal_starts + v_row.type,
        type          = v_row.type,
        updated_at    = now()
    WHERE LOWER(email) = LOWER(btrim(v_row.email));

    IF NOT FOUND THEN
        INSERT INTO public.beurtenkaarten (email, type, aantal_starts)
        VALUES (LOWER(btrim(v_row.email)), v_row.type, v_row.type);
    END IF;

    UPDATE public.beurtenkaart_aankopen
    SET granted_at = now()
    WHERE id = p_aankoop_id;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_beurtenkaart_aankoop(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_beurtenkaart_aankoop(uuid) TO service_role;
