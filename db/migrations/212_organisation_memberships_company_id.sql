-- =============================================================================
-- 212_organisation_memberships_company_id.sql — membership tenant key (issue #40)
--
-- 210_organisation_memberships.sql sorts after 209_rename_account_id_to_company_id.sql,
-- so it created organisation_memberships with an account_id column after every
-- other tenant table had been renamed to company_id. This brings the table onto
-- the shared company_id tenant key used by Central and the other apps.
--
-- Forward only. No row value changes; the column, its index, its unique
-- constraint, its policies and the login resolver are renamed or recreated.
-- Policies bind by column number, so their logic carries over the rename.
--
-- Rollback (run by hand, in this order):
--   ALTER TABLE organisation_memberships RENAME COLUMN company_id TO account_id;
--   ALTER INDEX idx_organisation_memberships_company RENAME TO idx_organisation_memberships_account;
--   ALTER TABLE organisation_memberships RENAME CONSTRAINT organisation_memberships_company_user_org_unique
--     TO organisation_memberships_account_user_org_unique;
--   then re-run the resolver definition from 210_organisation_memberships.sql
--   (DROP FUNCTION resolve_organisation_membership(TEXT, TEXT) first).
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'organisation_memberships' AND column_name = 'account_id'
  ) THEN
    ALTER TABLE organisation_memberships RENAME COLUMN account_id TO company_id;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'idx_organisation_memberships_account' AND relkind = 'i') THEN
    ALTER INDEX idx_organisation_memberships_account RENAME TO idx_organisation_memberships_company;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organisation_memberships_account_user_org_unique'
  ) THEN
    ALTER TABLE organisation_memberships
      RENAME CONSTRAINT organisation_memberships_account_user_org_unique
      TO organisation_memberships_company_user_org_unique;
  END IF;
END $$;

-- The RETURNS TABLE column name changes, so the function is dropped and recreated.
DROP FUNCTION IF EXISTS resolve_organisation_membership(TEXT, TEXT);

CREATE FUNCTION resolve_organisation_membership(p_subject TEXT, p_organisation_id TEXT)
RETURNS TABLE (company_id UUID, user_id UUID, role TEXT, state TEXT, revision INTEGER)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public
AS $$
  SELECT m.company_id, m.user_id, m.role, m.state, m.revision
    FROM organisation_memberships m
   WHERE m.central_subject = p_subject
     AND m.titan_organisation_id = p_organisation_id;
$$;

COMMIT;
