/**
 * Receiver for Central's signed `session_revoked` event (Central docs/EVENTS.md,
 * "Session revocation events"; issues #6 and #102).
 *
 * Central writes one event each time it bumps a session generation: a membership
 * is suspended, demoted or removed, a company is suspended, a link changes, or the
 * person signs out of Titan everywhere. Payload (exact keys): applicationId,
 * logtoSubject, generation. Sorted acts only on applicationId `field`; an event for
 * another application in the same company is accepted and ends nothing.
 *
 * Order: size and shape, HMAC signature (lib/central/events.ts, the same canonical
 * JSON rule as Central), event type, freshness, then source, schema version and payload.
 * The effect stores the newer generation on the membership (migration 212), so a
 * duplicate or late delivery changes nothing and Central gets a 2xx for it.
 *
 * Tenant: Central routes one company per route. Sorted serves several companies
 * with one route secret, so the envelope's own (signed) organisationId is the
 * tenant, and the effect only touches memberships of that company.
 */

import { InboundEventError, verifyInboundEnvelope } from "./events";

const SESSION_REVOKED_EVENT_TYPE = "session_revoked";
const SESSION_REVOKED_CONSUMER = "session-revoked:sorted";
const SESSION_REVOKED_SCHEMA_VERSION = 1;
const SORTED_APPLICATION_ID = "field";
const KNOWN_APPLICATIONS = new Set(["field", "desk", "academy", "scheduled", "synced", "solo"]);
const SUBJECT_RE = /^[A-Za-z0-9:_-]{1,200}$/;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_GENERATION = 2_147_483_647; // PostgreSQL INTEGER

export type EndCentralSessions = (subject: string, organisationId: string, generation: number) => Promise<number>;

export interface SessionRevokedResult {
  readonly status: number;
  readonly body:
    | { readonly data: { readonly outcome: "sessions_ended" | "no_change" | "other_application" } }
    | { readonly error: { readonly code: string } };
}

const fail = (status: number, code: string): SessionRevokedResult => ({ status, body: { error: { code } } });

export async function handleSessionRevoked(args: {
  rawBody: string;
  secret: string;
  nowMs: number;
  endSessions: EndCentralSessions;
}): Promise<SessionRevokedResult> {
  if (Buffer.byteLength(args.rawBody, "utf8") > MAX_BODY_BYTES) return fail(413, "envelope_too_large");
  let raw: unknown;
  try {
    raw = JSON.parse(args.rawBody);
  } catch {
    return fail(400, "invalid_envelope");
  }
  const tenant = typeof raw === "object" && raw !== null && typeof (raw as { organisationId?: unknown }).organisationId === "string"
    ? (raw as { organisationId: string }).organisationId
    : "";

  let envelope;
  try {
    envelope = verifyInboundEnvelope(raw, {
      consumer: SESSION_REVOKED_CONSUMER,
      organisationId: tenant,
      eventTypes: [SESSION_REVOKED_EVENT_TYPE],
      keys: [{ id: "current", secret: args.secret, notBefore: "1970-01-01T00:00:00Z" }],
    }, args.nowMs);
  } catch (error) {
    if (error instanceof InboundEventError) {
      if (error.code === "bad_signature") return fail(401, error.code);
      if (error.code === "envelope_too_large" || error.code === "payload_too_large") return fail(413, error.code);
      if (error.code === "event_type_not_routed" || error.code === "tenant_mismatch") return fail(403, error.code);
      return fail(400, error.code);
    }
    throw error;
  }

  if (envelope.sourceProduct !== "central") return fail(403, "source_not_allowed");
  if (envelope.schemaVersion !== SESSION_REVOKED_SCHEMA_VERSION) return fail(400, "unknown_schema_version");
  const payload = envelope.payload;
  const keys = Object.keys(payload).sort().join(",");
  if (keys !== "applicationId,generation,logtoSubject") return fail(400, "invalid_payload");
  const { applicationId, logtoSubject, generation } = payload as Record<string, unknown>;
  if (typeof applicationId !== "string" || !KNOWN_APPLICATIONS.has(applicationId)) return fail(400, "invalid_payload");
  if (typeof logtoSubject !== "string" || !SUBJECT_RE.test(logtoSubject)) return fail(400, "invalid_payload");
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1 || generation > MAX_GENERATION) {
    return fail(400, "invalid_payload");
  }
  if (applicationId !== SORTED_APPLICATION_ID) return { status: 200, body: { data: { outcome: "other_application" } } };

  const changed = await args.endSessions(logtoSubject, envelope.organisationId, generation);
  return { status: 200, body: { data: { outcome: changed > 0 ? "sessions_ended" : "no_change" } } };
}
