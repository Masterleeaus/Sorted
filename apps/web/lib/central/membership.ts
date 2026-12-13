/**
 * Database access for Central organisation memberships (migrations 210 and 212).
 *
 * The login-time lookup goes through the SECURITY DEFINER resolver, because no
 * account context exists before a session is scoped. Every other read is made
 * under a session (queryOneForSession), so row-level security applies.
 */

import { query, queryOne, queryOneForSession } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { LinkedLocalUser } from "./sorted-sign-in";
import type { SessionPayload } from "@/lib/auth/session";
import type { MembershipRecord } from "./tenant";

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
): Promise<{ state: string; revision: number } | null> {
  const row = await queryOneForSession<{ state: string; revision: number }>(
    session,
    `SELECT state, revision
       FROM organisation_memberships
      WHERE company_id = $1 AND user_id = $2 AND titan_organisation_id = $3`,
    [session.accountId, session.userId, organisationId],
  );
  return row ? { state: row.state, revision: Number(row.revision) } : null;
}

const SORTED_ROLES = new Set(["owner", "admin", "tech"]);

/**
 * Maps a verified Central subject to the one local user and company it may sign in as.
 *
 * Central owns the company choice (Central docs/integration/FRONT_DESK_COMPANY_IDENTITY_MAPPING.md,
 * section 3.1). With one active membership there is no choice to make. With several, Sorted must
 * not pick one itself, so it refuses until Central hands the chosen company to products
 * (Central #186 and #32). The subject is never logged.
 */
export async function resolveCentralMember(subject: { sub: string }): Promise<LinkedLocalUser | null> {
  const rows = await query<{ company_id: string; user_id: string; role: string }>(
    `SELECT company_id, user_id, role FROM list_active_central_memberships($1)`,
    [subject.sub],
  );
  if (rows.length === 0) return null;
  if (rows.length > 1) {
    logger.warn("central sign-in refused: several companies, waiting for Central's company choice", {
      companies: rows.length,
    });
    return null;
  }
  const [row] = rows;
  if (!SORTED_ROLES.has(row.role)) return null;
  return { userId: row.user_id, accountId: row.company_id, role: row.role as LinkedLocalUser["role"] };
}
