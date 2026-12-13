/**
 * Database access for Central organisation memberships (migrations 210 and 212).
 *
 * The login-time lookup goes through the SECURITY DEFINER resolver, because no
 * account context exists before a session is scoped. Every other read is made
 * under a session (queryOneForSession), so row-level security applies.
 */

import { query, queryOne, queryOneForSession } from "@/lib/db";
import type { SessionPayload } from "@/lib/auth/session";
import type { MembershipRecord } from "./tenant";
import type { LinkedMembership } from "./field-sign-in";

type ResolverRow = {
  company_id: string;
  user_id: string;
  role: string;
  state: string;
  revision: number;
  [key: string]: unknown;
};

/** Resolves the membership for a verified Central subject and organisation. */
async function lookupOrganisationMembership(
  subject: string,
  organisationId: string,
): Promise<MembershipRecord | null> {
  const row = await queryOne<ResolverRow>(
    `SELECT company_id, user_id, role, state, revision
       FROM resolve_organisation_membership($1, $2)`,
    [subject, organisationId],
  );
  if (!row) return null;
  return {
    accountId: row.company_id,
    userId: row.user_id,
    role: row.role,
    state: row.state,
    revision: Number(row.revision),
  };
}

/** Reads the stored membership state for a session, under that session's account scope. */
export async function readSessionMembership(
  session: SessionPayload,
  organisationId: string,
): Promise<{ state: string; revision: number; centralSessionGeneration: number } | null> {
  const row = await queryOneForSession<{ state: string; revision: number; central_session_generation: number }>(
    session,
    `SELECT state, revision, central_session_generation
       FROM organisation_memberships
      WHERE company_id = $1 AND user_id = $2 AND titan_organisation_id = $3`,
    [session.accountId, session.userId, organisationId],
  );
  return row
    ? { state: row.state, revision: Number(row.revision), centralSessionGeneration: Number(row.central_session_generation) }
    : null;
}

type SubjectMembershipRow = {
  titan_organisation_id: string;
  account_id: string;
  user_id: string;
  role: string;
  revision: number;
  central_session_generation: number;
  [key: string]: unknown;
};

/**
 * Active memberships of a verified Central subject (migration 212). Login-time only:
 * the SECURITY DEFINER function is the one way to read them before a session exists.
 */
export async function listCentralSubjectMemberships(subject: string): Promise<LinkedMembership[]> {
  const rows = await query<SubjectMembershipRow>(
    `SELECT titan_organisation_id, account_id, user_id, role, revision, central_session_generation
       FROM list_central_subject_memberships($1)`,
    [subject],
  );
  return rows.map((r) => ({
    organisationId: r.titan_organisation_id,
    accountId: r.account_id,
    userId: r.user_id,
    role: r.role,
    revision: Number(r.revision),
    centralSessionGeneration: Number(r.central_session_generation),
  }));
}

/**
 * Applies Central's session_revoked event: stores a newer generation for the subject in that
 * organisation, which ends every Sorted session issued under an older one. Returns the rows changed
 * (0 for a duplicate, a late event, or a subject Sorted has no membership for).
 */
export async function endCentralSessions(subject: string, organisationId: string, generation: number): Promise<number> {
  const row = await queryOne<{ changed: number }>(
    `SELECT end_central_sessions($1, $2, $3) AS changed`,
    [subject, organisationId, generation],
  );
  return Number(row?.changed ?? 0);
}
