import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { roleSchema, type Role } from "@ai-fsm/domain";
import { queryOneForSession } from "../db";
import { getEnv } from "../env";
import { readSessionMembership } from "../central/membership";
import { membershipIsCurrent } from "../central/tenant";

const COOKIE_NAME = "fsm_session";
const EXPIRY = "7d";

export interface SessionPayload {
  userId: string;
  accountId: string;
  role: Role;
  /**
   * Set only for a session scoped to a Central organisation (issue #40). Such a
   * session stays valid only while its membership is still active at this revision.
   */
  titanOrganisationId?: string;
  membershipRevision?: number;
  /**
   * Set only for a session opened through Central sign-in (migration 212): the Central session
   * generation it was issued under. Central's session_revoked event ends it.
   */
  centralSessionGeneration?: number;
}

export interface CreateSessionOptions {
  /** jose expiry string, for example "12h". Defaults to seven days. */
  readonly expiresIn?: string;
}

type UserSessionRow = {
  id: string;
  company_id: string;
  role: string;
  [key: string]: unknown;
};

function getSecret(): Uint8Array {
  return new TextEncoder().encode(getEnv().AUTH_SECRET);
}

export async function createSession(payload: SessionPayload, options: CreateSessionOptions = {}): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? EXPIRY)
    .sign(getSecret());
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;

  const verified = await verifySession(token);
  if (!verified) return null;

  const user = await queryOneForSession<UserSessionRow>(
    verified,
    `SELECT id, company_id, role FROM users WHERE id = $1 AND company_id = $2`,
    [verified.userId, verified.accountId],
  );
  if (!user) return null;

  const role = roleSchema.safeParse(user.role);
  if (!role.success) return null;

  if (verified.titanOrganisationId !== undefined) {
    const membership = await readSessionMembership(verified, verified.titanOrganisationId);
    if (!membershipIsCurrent(
      membership,
      verified.membershipRevision ?? Number.NaN,
      verified.centralSessionGeneration,
    )) return null;
  }

  return {
    userId: user.id,
    accountId: user.company_id,
    role: role.data,
    ...(verified.titanOrganisationId !== undefined
      ? { titanOrganisationId: verified.titanOrganisationId, membershipRevision: verified.membershipRevision }
      : {}),
    ...(verified.centralSessionGeneration !== undefined
      ? { centralSessionGeneration: verified.centralSessionGeneration }
      : {}),
  };
}

export async function setSessionCookie(token: string, maxAgeSeconds: number = 7 * 24 * 60 * 60): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.SECURE_COOKIES !== "false" && process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds, // 7 days unless the caller sets a shorter session
  });
}

/** Reads the signed session cookie without database checks. Used by sign-out only. */
export async function readSessionCookieClaims(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  return token ? verifySession(token) : null;
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}
