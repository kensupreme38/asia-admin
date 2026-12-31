-- Restrict admin session tokens to server-side service_role access.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin can manage all sessions" ON public.admin_sessions;
DROP POLICY IF EXISTS "Service role can manage admin sessions" ON public.admin_sessions;

REVOKE ALL PRIVILEGES ON TABLE public.admin_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_sessions TO service_role;

CREATE POLICY "Service role can manage admin sessions" ON public.admin_sessions
  AS PERMISSIVE
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON FUNCTION public.cleanup_expired_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_sessions() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
