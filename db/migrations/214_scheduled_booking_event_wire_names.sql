-- =============================================================================
-- 214: Scheduled booking event types use the wire names (issue #128)
--
-- Scheduled emits booking_created, booking_cancelled and booking_rescheduled, and
-- Central's event registry accepts only those (its eventType rule refuses dots).
-- Migration 209 allowed the dotted prose names, so a receipt for a real event
-- failed this CHECK. Existing rows, if any, are rewritten to the wire names.
--
-- Rollback:
--   ALTER TABLE scheduled_booking_receipts DROP CONSTRAINT IF EXISTS scheduled_booking_receipts_event_type_check;
--   UPDATE scheduled_booking_receipts SET event_type = replace(event_type, '_', '.');
--   ALTER TABLE scheduled_booking_receipts ADD CONSTRAINT scheduled_booking_receipts_event_type_check
--     CHECK (event_type IN ('booking.created', 'booking.cancelled', 'booking.rescheduled'));
-- =============================================================================

BEGIN;

ALTER TABLE scheduled_booking_receipts DROP CONSTRAINT IF EXISTS scheduled_booking_receipts_event_type_check;

UPDATE scheduled_booking_receipts
   SET event_type = replace(event_type, '.', '_')
 WHERE event_type IN ('booking.created', 'booking.cancelled', 'booking.rescheduled');

ALTER TABLE scheduled_booking_receipts ADD CONSTRAINT scheduled_booking_receipts_event_type_check
  CHECK (event_type IN ('booking_created', 'booking_cancelled', 'booking_rescheduled'));

COMMIT;
