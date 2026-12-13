-- =============================================================================
-- 213_force_rls_scheduled_links.sql — RLS hardening for Scheduled tables (issue #6, #86)
--
-- 209_scheduled_booking_links.sql enabled row level security on its three
-- tables but did not FORCE it, and 210_rls_force_and_pricing_policy.sql lists
-- its tables by name, so these were missed. FORCE applies the tenant policy to
-- the table owner too. The owner is the superuser migration role, which still
-- bypasses RLS, so no current runtime path changes; it closes the gap if the
-- owner ever runs as a non-superuser.
--
-- organisation_memberships is deliberately left unforced: its SECURITY
-- DEFINER resolver must read it before any company context exists
-- (see 210_organisation_memberships.sql).
--
-- Rollback:
--   ALTER TABLE scheduled_booking_receipts NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE scheduled_booking_links NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE scheduled_customer_links NO FORCE ROW LEVEL SECURITY;
-- =============================================================================

ALTER TABLE scheduled_booking_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE scheduled_booking_links FORCE ROW LEVEL SECURITY;
ALTER TABLE scheduled_customer_links FORCE ROW LEVEL SECURITY;
