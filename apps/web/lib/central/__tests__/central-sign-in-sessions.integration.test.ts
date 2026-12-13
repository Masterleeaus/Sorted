/**
 * Migration 215 (Central sign-in and session revocation) on the restricted web role.
 *
 * The Central callback has a verified subject but no company yet, so it reads
 * memberships through list_central_subject_memberships and ends sessions through
 * end_central_sessions. Both first shipped as 212_central_sign_in_sessions.sql,
 * which sorted before the company_id rename and failed at call time. This proves
 * they run on a freshly migrated database, return only active memberships, and only
 * ever move the revocation generation forward.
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
const ORG_A = `org-a-${COMPANY_A.slice(0, 8)}`;

describe.skipIf(!RUN)("Central sign-in lookups on the runtime role (migration 215)", () => {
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
      [COMPANY_A, USER_A, SOLO, ORG_A, MULTI, `org2-${COMPANY_A.slice(0, 8)}`, COMPANY_B, USER_B, `org-b-${COMPANY_B.slice(0, 8)}`, GONE, `org3-${COMPANY_B.slice(0, 8)}`],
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
    runtime.query<{ account_id: string; user_id: string; role: string; central_session_generation: number }>(
      `SELECT titan_organisation_id, account_id, user_id, role, revision, central_session_generation
         FROM list_central_subject_memberships($1)`,
      [sub],
    );

  it("returns the company of a single-company person", async () => {
    const { rows } = await list(SOLO);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ account_id: COMPANY_A, user_id: USER_A, role: "owner", central_session_generation: 0 });
  });

  it("returns every active company for a person with several", async () => {
    const { rows } = await list(MULTI);
    expect(rows.map((r) => r.account_id).sort()).toEqual([COMPANY_A, COMPANY_B].sort());
  });

  it("leaves out revoked memberships and unknown subjects", async () => {
    expect((await list(GONE)).rows).toEqual([]);
    expect((await list("central-nobody-000")).rows).toEqual([]);
  });

  it("only moves the session generation forward", async () => {
    const end = (generation: number) =>
      runtime.query<{ changed: number }>(`SELECT end_central_sessions($1, $2, $3) AS changed`, [SOLO, ORG_A, generation]);
    expect((await end(2)).rows[0].changed).toBe(1);
    expect((await end(2)).rows[0].changed).toBe(0);
    expect((await end(1)).rows[0].changed).toBe(0);
    expect((await list(SOLO)).rows[0].central_session_generation).toBe(2);
  });
});
