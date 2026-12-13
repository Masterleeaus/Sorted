-- =============================================================================
-- 215: list a Central identity's active company memberships at sign-in (issue #35)
--
-- The Central sign-in callback has a verified subject but no company context yet,
-- so it cannot read organisation_memberships under row-level security. This
-- SECURITY DEFINER function returns only that subject's active memberships, with
-- the columns the session needs. Same pattern and default EXECUTE grant as
-- resolve_organisation_membership (the runtime role is provisioned after migrations).
--
-- Rollback:
--   DROP FUNCTION IF EXISTS list_active_central_memberships(TEXT);
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION list_active_central_memberships(p_subject TEXT)
RETURNS TABLE (company_id UUID, user_id UUID, role TEXT, revision INTEGER)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT m.company_id, m.user_id, m.role, m.revision
    FROM organisation_memberships m
   WHERE m.central_subject = p_subject
     AND m.state = 'active'
   ORDER BY m.company_id
   LIMIT 20;
$$;

COMMIT;
