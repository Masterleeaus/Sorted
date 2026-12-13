/**
 * list_active_central_memberships on the restricted web runtime role (issue #35).
 *
 * The Central callback has a verified subject but no company context, so it reads
 * memberships through this SECURITY DEFINER function. Proves the runtime role can call
 * it with no session settings, that it returns only that subject's active memberships,
 * and that a person with two companies gets both rows (Sorted then refuses until
 * Central's company choice reaches it).
 *
 * Requires TEST_RUNTIME_DATABASE_URL (ai_fsm_web) and TEST_DATABASE_URL (owner).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

const RUNTIME_URL = process.env.TEST_RUNTIME_DATABASE_URL;
const OWNER_URL = process.env.TEST_ADMIN_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const RUN = !!RUNTIME_URL && !!OWNER_URL;

const COMPANY_A = randomUUID();
const COMPANY_B = randomUUID();
const USER_A = randomUUID();
const USER_B = randomUUID();
const SOLO = `central-solo-${randomUUID().slice(0, 8)}`;
const MULTI = `central-multi-${randomUUID().slice(0, 8)}`;
const GONE = `central-gone-${randomUUID().slice(0, 8)}`;

describe.skipIf(!RUN)("list_active_central_memberships on the runtime role", () => {
  let owner: Client;
  let runtime: Client;

  beforeAll(async () => {
    owner = new Client({ connectionString: OWNER_URL });
    await owner.connect();
    await owner.query(`INSERT INTO accounts (id, name) VALUES ($1, 'Central A'), ($2, 'Central B')`, [COMPANY_A, COMPANY_B]);
    await owner.query(
      `INSERT INTO users (id, company_id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, 'Central A', 'x', 'owner'), ($4, $5, $6, 'Central B', 'x', 'tech')`,
      [USER_A, COMPANY_A, `${USER_A}@example.test`, USER_B, COMPANY_B, `${USER_B}@example.test`],
    );
    await owner.query(
      `INSERT INTO organisation_memberships (company_id, user_id, central_subject, titan_organisation_id, role, state)
       VALUES ($1, $2, $3, $4, 'owner', 'active'),
              ($1, $2, $5, $6, 'owner', 'active'),
              ($7, $8, $5, $9, 'tech', 'active'),
              ($7, $8, $10, $11, 'tech', 'revoked')`,
      [COMPANY_A, USER_A, SOLO, `org-${COMPANY_A}`, MULTI, `org2-${COMPANY_A}`, COMPANY_B, USER_B, `org-${COMPANY_B}`, GONE, `org3-${COMPANY_B}`],
    );
    runtime = new Client({ connectionString: RUNTIME_URL });
    await runtime.connect();
  });

  afterAll(async () => {
    await runtime?.end();
    if (owner) {
      await owner.query(`DELETE FROM accounts WHERE id IN ($1, $2)`, [COMPANY_A, COMPANY_B]);
      await owner.end();
    }
  });

  const list = (sub: string) =>
    runtime.query<{ company_id: string; user_id: string; role: string }>(
      `SELECT company_id, user_id, role FROM list_active_central_memberships($1)`,
      [sub],
    );

  it("returns the one active membership of a single-company person", async () => {
    const { rows } = await list(SOLO);
    expect(rows).toEqual([{ company_id: COMPANY_A, user_id: USER_A, role: "owner" }]);
  });

  it("returns every active company for a person with several", async () => {
    const { rows } = await list(MULTI);
    expect(rows.map((r) => r.company_id).sort()).toEqual([COMPANY_A, COMPANY_B].sort());
  });

  it("leaves out revoked memberships and unknown subjects", async () => {
    expect((await list(GONE)).rows).toEqual([]);
    expect((await list("central-nobody-000")).rows).toEqual([]);
  });

  it("still keeps the table itself closed to the runtime role without a company", async () => {
    const { rows } = await runtime.query(`SELECT 1 FROM organisation_memberships WHERE central_subject = $1`, [SOLO]);
    expect(rows).toEqual([]);
  });
});
