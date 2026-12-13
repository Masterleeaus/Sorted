/**
 * Scheduled booking events against the migrated schema, as the restricted web runtime role
 * (issues #128 and #86). The unit tests use an in-memory client, so they cannot catch a
 * column or CHECK constraint that no longer matches the database. This file can.
 *
 * Requires TEST_RUNTIME_DATABASE_URL (ai_fsm_web) and TEST_DATABASE_URL (owner, used to
 * seed and clean up). Skipped when either is absent. Uses the seeded dev company and owner.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type PoolClient } from "pg";
import { applyScheduledBookingEvent } from "../apply";
import type { ScheduledBookingEventType, ScheduledEnvelope } from "../envelope";
import type { ScheduledBookingPayload } from "../payload";

const RUNTIME_URL = process.env.TEST_RUNTIME_DATABASE_URL;
const OWNER_URL = process.env.TEST_ADMIN_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const RUN = !!RUNTIME_URL && !!OWNER_URL;

const TENANT = "11111111-1111-1111-1111-111111111111";
const OWNER_USER = "11111111-1111-1111-1111-aaaaaaaaaaaa";
const CLIENT_ID = randomUUID();
const CUSTOMER_REF = `cus_${randomUUID().slice(0, 8)}`;
const BOOKING_ID = `bk_${randomUUID().slice(0, 8)}`;

function payload(occurredAt: string, overrides: Partial<ScheduledBookingPayload> = {}): ScheduledBookingPayload {
  return {
    bookingId: BOOKING_ID,
    companyId: TENANT,
    occurredAt,
    serviceId: "svc_clean",
    staffIds: ["st_1"],
    startAt: "2026-12-20T09:00:00.000Z",
    endAt: "2026-12-20T11:00:00.000Z",
    timezone: "Australia/Melbourne",
    status: "confirmed",
    customerRef: CUSTOMER_REF,
    ...overrides,
  };
}

function envelope(eventType: ScheduledBookingEventType, key: string, body: ScheduledBookingPayload): ScheduledEnvelope {
  return {
    eventId: randomUUID(),
    organisationId: TENANT,
    sourceProduct: "scheduled",
    eventType,
    schemaVersion: 1,
    correlationId: randomUUID(),
    idempotencyKey: key,
    occurredAt: body.occurredAt,
    payload: body as unknown as Record<string, unknown>,
    signature: "0".repeat(64),
  };
}

describe.skipIf(!RUN)("applyScheduledBookingEvent on the runtime role", () => {
  let owner: Client;
  let runtime: Client;

  async function apply(eventType: ScheduledBookingEventType, key: string, body: ScheduledBookingPayload) {
    await runtime.query("BEGIN");
    try {
      await runtime.query(
        `SELECT set_config('app.current_user_id', $1, true),
                set_config('app.current_account_id', $2, true),
                set_config('app.company_id', $2, true),
                set_config('app.current_role', 'owner', true)`,
        [OWNER_USER, TENANT],
      );
      const result = await applyScheduledBookingEvent(runtime as unknown as PoolClient, {
        tenantId: TENANT,
        actorUserId: OWNER_USER,
        eventType,
        envelope: envelope(eventType, key, body),
        payload: body,
      });
      await runtime.query("COMMIT");
      return result;
    } catch (err) {
      await runtime.query("ROLLBACK");
      throw err;
    }
  }

  beforeAll(async () => {
    owner = new Client({ connectionString: OWNER_URL });
    await owner.connect();
    await owner.query(`INSERT INTO clients (id, company_id, name) VALUES ($1, $2, 'Scheduled contract client')`, [
      CLIENT_ID,
      TENANT,
    ]);
    await owner.query(
      `INSERT INTO scheduled_customer_links (company_id, customer_ref, client_id) VALUES ($1, $2, $3)`,
      [TENANT, CUSTOMER_REF, CLIENT_ID],
    );
    runtime = new Client({ connectionString: RUNTIME_URL });
    await runtime.connect();
  });

  afterAll(async () => {
    await runtime?.end();
    if (owner) {
      const { rows } = await owner.query<{ job_id: string }>(
        `SELECT job_id FROM scheduled_booking_links WHERE company_id = $1 AND booking_id = $2`,
        [TENANT, BOOKING_ID],
      );
      await owner.query(`DELETE FROM scheduled_booking_links WHERE company_id = $1 AND booking_id = $2`, [TENANT, BOOKING_ID]);
      await owner.query(`DELETE FROM scheduled_booking_receipts WHERE company_id = $1 AND booking_id = $2`, [TENANT, BOOKING_ID]);
      for (const row of rows) {
        await owner.query(`DELETE FROM work_orders WHERE job_id = $1`, [row.job_id]).catch(() => undefined);
        await owner.query(`DELETE FROM jobs WHERE id = $1`, [row.job_id]);
      }
      await owner.query(`DELETE FROM scheduled_customer_links WHERE company_id = $1 AND customer_ref = $2`, [TENANT, CUSTOMER_REF]);
      await owner.query(`DELETE FROM clients WHERE id = $1`, [CLIENT_ID]);
      await owner.end();
    }
  });

  it("creates exactly one job for booking_created, and a replay is a no-op", async () => {
    const created = await apply("booking_created", "k-create", payload("2026-12-13T01:00:00.000Z"));
    expect(created.outcome).toBe("created");
    const replay = await apply("booking_created", "k-create", payload("2026-12-13T01:00:00.000Z"));
    expect(replay.outcome).toBe("duplicate");
    const { rows } = await owner.query(
      `SELECT j.company_id, j.client_id, j.status FROM jobs j
         JOIN scheduled_booking_links l ON l.job_id = j.id
        WHERE l.company_id = $1 AND l.booking_id = $2`,
      [TENANT, BOOKING_ID],
    );
    expect(rows).toEqual([{ company_id: TENANT, client_id: CLIENT_ID, status: "scheduled" }]);
  });

  it("records booking_rescheduled on the link", async () => {
    const moved = await apply(
      "booking_rescheduled",
      "k-move",
      payload("2026-12-13T02:00:00.000Z", { startAt: "2026-12-21T09:00:00.000Z", endAt: "2026-12-21T11:00:00.000Z" }),
    );
    expect(moved.outcome).toBe("rescheduled");
    const { rows } = await owner.query(
      `SELECT l.status, l.start_at, j.scheduled_start FROM scheduled_booking_links l
         JOIN jobs j ON j.id = l.job_id
        WHERE l.company_id = $1 AND l.booking_id = $2`,
      [TENANT, BOOKING_ID],
    );
    expect(rows[0].status).toBe("rescheduled");
    expect(new Date(rows[0].start_at).toISOString()).toBe("2026-12-21T09:00:00.000Z");
    expect(new Date(rows[0].scheduled_start).toISOString()).toBe("2026-12-21T09:00:00.000Z");
  });

  it("cancels the linked job on booking_cancelled", async () => {
    const cancelled = await apply("booking_cancelled", "k-cancel", payload("2026-12-13T03:00:00.000Z", { status: "cancelled" }));
    expect(cancelled.outcome).toBe("cancelled");
    const { rows } = await owner.query(`SELECT status FROM jobs WHERE id = $1`, [cancelled.jobId]);
    expect(rows[0].status).toBe("cancelled");
  });

  it("refuses the dotted prose names at the database", async () => {
    await expect(
      apply("booking.created" as ScheduledBookingEventType, "k-dotted", payload("2026-12-13T04:00:00.000Z")),
    ).rejects.toThrow(/event_type_check/);
  });
});
