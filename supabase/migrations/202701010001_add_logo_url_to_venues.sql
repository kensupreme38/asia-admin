-- Add optional venue logo URL (shown next to the venue name on the public site).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.venues ADD COLUMN IF NOT EXISTS logo_url text;

COMMENT ON COLUMN public.venues.logo_url IS 'Optional venue logo image URL (Supabase storage admin-media or external). NULL = no logo.';

-- Table-level grants on public.venues already cover new columns; re-grant explicitly for safety.
GRANT SELECT ON public.venues TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
