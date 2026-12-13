import { describe, it, expect } from "vitest";
import { signUnsignedFields } from "../events";
import { handleSessionRevoked } from "../session-revoked";

const SECRET = "route-secret-for-tests-only-0123456789";
const NOW = Date.parse("2026-12-13T10:00:00Z");
const ORG = "0b5e3c1e-1111-4a4a-8a8a-000000000001";

function envelope(overrides: Record<string, unknown> = {}, payload: Record<string, unknown> = {}, secret = SECRET): string {
  const unsigned = {
    eventId: "8f6a0c1e-0000-4000-8000-000000000001",
    organisationId: ORG,
    sourceProduct: "central",
    eventType: "session_revoked",
    schemaVersion: 1,
    correlationId: "session_revoked",
    idempotencyKey: `session_revoked:${ORG}:field:logto_subject_0001:3`,
    occurredAt: "2026-12-13T09:59:00Z",
    payload: { applicationId: "field", logtoSubject: "logto_subject_0001", generation: 3, ...payload },
    ...overrides,
  };
  return JSON.stringify({ ...unsigned, signature: signUnsignedFields(unsigned, secret) });
}

function recorder(changed = 1) {
  const calls: unknown[][] = [];
  return { calls, endSessions: async (...args: [string, string, number]) => { calls.push(args); return changed; } };
}

describe("Central session_revoked receiver", () => {
  it("ends Sorted sessions for the subject in that company", async () => {
    const r = recorder();
    const out = await handleSessionRevoked({ rawBody: envelope(), secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect(out).toEqual({ status: 200, body: { data: { outcome: "sessions_ended" } } });
    expect(r.calls).toEqual([["logto_subject_0001", ORG, 3]]);
  });

  it("answers 2xx to a duplicate or late delivery that changes nothing", async () => {
    const r = recorder(0);
    const out = await handleSessionRevoked({ rawBody: envelope(), secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect(out).toEqual({ status: 200, body: { data: { outcome: "no_change" } } });
  });

  it("accepts and ignores an event for another application", async () => {
    const r = recorder();
    const out = await handleSessionRevoked({ rawBody: envelope({}, { applicationId: "desk" }), secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect(out).toEqual({ status: 200, body: { data: { outcome: "other_application" } } });
    expect(r.calls).toEqual([]);
  });

  it("refuses a forged or altered envelope before reading it", async () => {
    const r = recorder();
    const forged = await handleSessionRevoked({ rawBody: envelope({}, {}, "another-secret-of-the-right-length-000"), secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect(forged.status).toBe(401);
    const altered = JSON.parse(envelope()) as Record<string, unknown>;
    altered.organisationId = "0b5e3c1e-2222-4a4a-8a8a-000000000002";
    const out = await handleSessionRevoked({ rawBody: JSON.stringify(altered), secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect(out.status).toBe(401);
    expect(r.calls).toEqual([]);
  });

  it("refuses another event type, source, schema version, a stale event and a bad payload", async () => {
    const r = recorder();
    const run = (body: string) => handleSessionRevoked({ rawBody: body, secret: SECRET, nowMs: NOW, endSessions: r.endSessions });
    expect((await run(envelope({ eventType: "job_created" }))).status).toBe(403);
    expect((await run(envelope({ sourceProduct: "scheduled" }))).status).toBe(403);
    expect((await run(envelope({ schemaVersion: 2 }))).status).toBe(400);
    expect((await run(envelope({ occurredAt: "2026-12-11T09:00:00Z" }))).status).toBe(400);
    expect((await run(envelope({}, { generation: 0 }))).status).toBe(400);
    expect((await run(envelope({}, { applicationId: "sorted" }))).status).toBe(400);
    expect((await run(envelope({}, { extra: "x" }))).status).toBe(400);
    expect((await run("not json")).status).toBe(400);
    expect(r.calls).toEqual([]);
  });
});
