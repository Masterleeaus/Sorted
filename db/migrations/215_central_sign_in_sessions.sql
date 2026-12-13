-- =============================================================================
-- 215_central_sign_in_sessions.sql — Titan Central sign-in and session revocation
--
-- Builds on 210_organisation_memberships.sql and 212_organisation_memberships_company_id.sql.
-- First merged as 212_central_sign_in_sessions.sql, which collided with the
-- 212 prefix and sorted before the company_id rename, so its lookup read a
-- column that no longer exists. Renumbered to 215 and reads company_id. Every
-- statement is idempotent (IF NOT EXISTS / CREATE OR REPLACE), so a database
-- that already ran the 212 file applies this one safely. Two additions:
--
-- 1. list_central_subject_memberships(subject): the login-time list of a
--    verified Central subject's active memberships. Sign-in checks each one
--    with Central's access check (session:open) before any session is opened.
--    SECURITY DEFINER because no account context exists before sign-in.
--
-- 2. central_session_generation + end_central_sessions(subject, organisation,
--    generation): Central's signed `session_revoked` event (Central
--    docs/EVENTS.md, issues #6 and #102) carries a generation counter. The
--    receiver stores the newest generation on the membership. A Central-scoped
--    Sorted session records the generation it was issued under, and
--    lib/auth/session.ts refuses it once the stored value moves on. Only a
--    newer generation is stored, so a duplicate or late event changes nothing.
--
-- Additive. Nothing existing is altered except one new column with a default.
-- Rollback (run by hand, in this order):
--   DROP FUNCTION IF EXISTS end_central_sessions(TEXT, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS list_central_subject_memberships(TEXT);
--   ALTER TABLE organisation_memberships DROP COLUMN IF EXISTS central_session_generation;
-- =============================================================================

ALTER TABLE organisation_memberships
  ADD COLUMN IF NOT EXISTS central_session_generation INTEGER NOT NULL DEFAULT 0
    CHECK (central_session_generation >= 0);

-- Active memberships of one verified Central subject. Bounded: sign-in checks
-- each row with Central, so a runaway list must not turn into a request flood.
CREATE OR REPLACE FUNCTION list_central_subject_memberships(p_subject TEXT)
RETURNS TABLE (
  titan_organisation_id      TEXT,
  account_id                 UUID,
  user_id                    UUID,
  role                       TEXT,
  revision                   INTEGER,
  central_session_generation INTEGER
)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public
AS $$
  SELECT m.titan_organisation_id, m.company_id, m.user_id, m.role, m.revision, m.central_session_generation
    FROM organisation_memberships m
   WHERE m.central_subject = p_subject
     AND m.state = 'active'
   ORDER BY m.titan_organisation_id
   LIMIT 26;
$$;

-- Records a newer revocation generation for one subject in one organisation.
-- Returns the number of memberships changed: 0 for a duplicate, a late event,
-- or an organisation and subject Sorted has no membership for.
CREATE OR REPLACE FUNCTION end_central_sessions(p_subject TEXT, p_organisation_id TEXT, p_generation INTEGER)
RETURNS INTEGER
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  changed INTEGER;
BEGIN
  IF p_generation IS NULL OR p_generation < 1 THEN
    RAISE EXCEPTION 'generation must be a positive integer';
  END IF;
  UPDATE organisation_memberships
     SET central_session_generation = p_generation,
         updated_at = now()
   WHERE central_subject = p_subject
     AND titan_organisation_id = p_organisation_id
     AND central_session_generation < p_generation;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END;
$$;

-- EXECUTE for the web role is granted by scripts/db-provision-runtime.sh,
-- like the other pre-account lookups (migration 204).
REVOKE ALL ON FUNCTION list_central_subject_memberships(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION end_central_sessions(TEXT, TEXT, INTEGER) FROM PUBLIC;
