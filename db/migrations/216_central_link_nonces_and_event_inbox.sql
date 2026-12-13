-- =============================================================================
-- 216_central_link_nonces_and_event_inbox.sql — durable single-use stores for
-- Titan Central account links and inbound events (issues #37 and #41)
--
-- Sorted signs account-link assertions (Central docs/LINKING.md) and consumes
-- Central's signed outbox events (Central docs/EVENTS.md). Both need a record
-- shared by every web process:
--
-- 1. central_link_nonces: each assertion nonce is issued once. A nonce is kept
--    until its assertion expires (at most 300 seconds), then swept.
-- 2. central_inbound_events: each event is handled once per consumer. A handler
--    failure releases its claim so Central's redelivery can run it again.
--
-- Neither table is company data, and the web role must not read or write them
-- directly. RLS is enabled with a deny-all policy, and the web role reaches them
-- only through the SECURITY DEFINER functions below, granted in
-- scripts/db-provision-runtime.sh.
--
-- Additive. Rollback (run by hand, in this order):
--   DROP FUNCTION IF EXISTS release_central_event(TEXT, TEXT);
--   DROP FUNCTION IF EXISTS claim_central_event(TEXT, TEXT);
--   DROP FUNCTION IF EXISTS reserve_central_link_nonce(TEXT, TIMESTAMPTZ);
--   DROP TABLE IF EXISTS central_inbound_events;
--   DROP TABLE IF EXISTS central_link_nonces;
-- =============================================================================

CREATE TABLE IF NOT EXISTS central_link_nonces (
  nonce      TEXT PRIMARY KEY CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_central_link_nonces_expires
  ON central_link_nonces (expires_at);

ALTER TABLE central_link_nonces ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS central_link_nonces_no_direct_access ON central_link_nonces;
CREATE POLICY central_link_nonces_no_direct_access ON central_link_nonces
  USING (false) WITH CHECK (false);

CREATE TABLE IF NOT EXISTS central_inbound_events (
  consumer   TEXT NOT NULL CHECK (consumer ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
  event_id   TEXT NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 128),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

ALTER TABLE central_inbound_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS central_inbound_events_no_direct_access ON central_inbound_events;
CREATE POLICY central_inbound_events_no_direct_access ON central_inbound_events
  USING (false) WITH CHECK (false);

-- Reserves one nonce. Returns false when it was already issued and has not
-- expired. Expired nonces are swept first, so the table stays small.
CREATE OR REPLACE FUNCTION reserve_central_link_nonce(p_nonce TEXT, p_expires_at TIMESTAMPTZ)
RETURNS BOOLEAN
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  inserted INTEGER;
BEGIN
  IF p_expires_at IS NULL OR p_expires_at <= now() OR p_expires_at > now() + interval '301 seconds' THEN
    RAISE EXCEPTION 'expires_at must be within the next 300 seconds';
  END IF;
  DELETE FROM central_link_nonces WHERE expires_at <= now();
  INSERT INTO central_link_nonces (nonce, expires_at)
  VALUES (p_nonce, p_expires_at)
  ON CONFLICT (nonce) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted = 1;
END;
$$;

-- Claims one event for one consumer. Returns false for a duplicate delivery.
CREATE OR REPLACE FUNCTION claim_central_event(p_consumer TEXT, p_event_id TEXT)
RETURNS BOOLEAN
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public
AS $$
DECLARE
  inserted INTEGER;
BEGIN
  INSERT INTO central_inbound_events (consumer, event_id)
  VALUES (p_consumer, p_event_id)
  ON CONFLICT (consumer, event_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted = 1;
END;
$$;

-- Drops a claim after the handler failed, so a redelivery runs it again.
CREATE OR REPLACE FUNCTION release_central_event(p_consumer TEXT, p_event_id TEXT)
RETURNS VOID
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = public
AS $$
  DELETE FROM central_inbound_events WHERE consumer = p_consumer AND event_id = p_event_id;
$$;

REVOKE ALL ON FUNCTION reserve_central_link_nonce(TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_central_event(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION release_central_event(TEXT, TEXT) FROM PUBLIC;
