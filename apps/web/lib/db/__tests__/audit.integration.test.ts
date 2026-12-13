/**
 * appendAuditLog against the migrated schema, as the restricted web runtime role (issue #95).
 *
 * Proves the INSERT columns match audit_log after migration 209 (company_id), that RLS
 * only lets a session write and read its own company's rows, and that a failed audit
 * write rolls back with its transaction.
 *
 * Requires TEST_RUNTIME_DATABASE_URL (ai_fsm_web) and TEST_DATABASE_URL (owner, used to
 * seed and clean up). Skipped when either is absent.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type PoolClient } from "pg";
import { appendAuditLog } from "../audit";

const RUNTIME_URL = process.env.TEST_RUNTIME_DATABASE_URL;
const OWNER_URL = process.env.TEST_ADMIN_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const RUN = !!RUNTIME_URL && !!OWNER_URL;

const COMPANY_A = randomUUID();
const COMPANY_B = randomUUID();
const USER_A = randomUUID();

async function asSession<T>(
  runtime: Client,
  companyId: string,
  role: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await runtime.query("BEGIN");
  try {
    await runtime.query(
      `SELECT set_config('app.current_user_id', $1, true),
              set_config('app.current_account_id', $2, true),
              set_config('app.current_role', $3, true)`,
      [USER_A, companyId, role],
    );
    const result = await fn(runtime as unknown as PoolClient);
    await runtime.query("COMMIT");
    return result;
  } catch (err) {
    await runtime.query("ROLLBACK");
    throw err;
  }
}

describe.skipIf(!RUN)("appendAuditLog on the runtime role", () => {
  let owner: Client;
  let runtime: Client;

  beforeAll(async () => {
    owner = new Client({ connectionString: OWNER_URL });
    await owner.connect();
    await owner.query(`INSERT INTO accounts (id, name) VALUES ($1, 'Audit A'), ($2, 'Audit B')`, [
      COMPANY_A,
      COMPANY_B,
    ]);
    runtime = new Client({ connectionString: RUNTIME_URL });
    await runtime.connect();
  });

  afterAll(async () => {
    await runtime?.end();
    if (owner) {
      await owner.query(`DELETE FROM audit_log WHERE company_id = ANY($1::uuid[])`, [[COMPANY_A, COMPANY_B]]);
      await owner.query(`DELETE FROM accounts WHERE id = ANY($1::uuid[])`, [[COMPANY_A, COMPANY_B]]);
      await owner.end();
    }
  });

  it("writes a row for the session's own company and an owner can read it back", async () => {
    const entityId = randomUUID();
    await asSession(runtime, COMPANY_A, "owner", (client) =>
      appendAuditLog(client, {
        company_id: COMPANY_A,
        entity_type: "client",
        entity_id: entityId,
        action: "delete",
        actor_id: USER_A,
        trace_id: randomUUID(),
        old_value: { name: "Gone" },
      }),
    );
    const rows = await asSession(runtime, COMPANY_A, "owner", async (client) =>
      (await client.query(`SELECT company_id, action, old_value FROM audit_log WHERE entity_id = $1`, [entityId])).rows,
    );
    expect(rows).toEqual([{ company_id: COMPANY_A, action: "delete", old_value: { name: "Gone" } }]);
  });

  it("refuses a row for another company", async () => {
    await expect(
      asSession(runtime, COMPANY_A, "owner", (client) =>
        appendAuditLog(client, {
          company_id: COMPANY_B,
          entity_type: "client",
          entity_id: randomUUID(),
          action: "update",
          actor_id: USER_A,
        }),
      ),
    ).rejects.toThrow(/row-level security/);
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM audit_log WHERE company_id = $1`, [COMPANY_B]);
    expect(rows[0].n).toBe(0);
  });

  it("keeps rows out of reach of another company and of non-admin roles", async () => {
    const seenByB = await asSession(runtime, COMPANY_B, "owner", async (client) =>
      (await client.query(`SELECT count(*)::int AS n FROM audit_log WHERE company_id = $1`, [COMPANY_A])).rows[0].n,
    );
    expect(seenByB).toBe(0);
    const seenByTech = await asSession(runtime, COMPANY_A, "tech", async (client) =>
      (await client.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n,
    );
    expect(seenByTech).toBe(0);
  });

  it("rolls the audit row back when its transaction fails", async () => {
    const entityId = randomUUID();
    await expect(
      asSession(runtime, COMPANY_A, "owner", async (client) => {
        await appendAuditLog(client, {
          company_id: COMPANY_A,
          entity_type: "client",
          entity_id: entityId,
          action: "insert",
          actor_id: USER_A,
        });
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");
    const { rows } = await owner.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [entityId]);
    expect(rows[0].n).toBe(0);
  });
});
