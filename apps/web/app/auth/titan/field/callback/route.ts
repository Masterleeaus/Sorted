import { NextRequest, NextResponse } from "next/server";
import { createSession, setSessionCookie } from "@/lib/auth/session";
import {
  HANDBACK_STATE_COOKIE,
  HANDBACK_STATE_COOKIE_PATH,
  HANDBACK_STATE_MAX_AGE_SECONDS,
} from "@/lib/central/company-handback";
import { completeFieldSignIn } from "@/lib/central/field-callback";
import { CENTRAL_SESSION_MAX_AGE_SECONDS, FIELD_LOGIN_COOKIE_PATH } from "@/lib/central/field-sign-in";
import { LOGIN_STATE_COOKIE } from "@/lib/central/login-state";
import { listCentralSubjectMemberships } from "@/lib/central/membership";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function redirect(request: NextRequest, location: string): NextResponse {
  const res = NextResponse.redirect(new URL(location, request.url), 303);
  // The login transaction is one-use: cleared on every outcome.
  res.cookies.set(LOGIN_STATE_COOKIE, "", { path: FIELD_LOGIN_COOKIE_PATH, maxAge: 0, httpOnly: true });
  return res;
}

/**
 * Completes sign-in through Titan Central. See lib/central/field-callback.ts for the checks.
 *
 * One company that Central allows: a Sorted session scoped to that company, its
 * membership revision and its Central session generation (12 hours at most).
 * Several: the person is sent to Central's company list (with the hand-back on, a
 * nonce for Central's answer goes in a 10-minute cookie sent only to the start
 * route). A company chosen there comes back through the start route and is used
 * here only after the checks in field-callback.ts. Anything else returns to
 * the sign-in page with a short code; no session is created.
 * Answers 404 unless TITAN_SORTED_CENTRAL_ENABLED is "true".
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  let result;
  try {
    result = await completeFieldSignIn(
      {
        code: params.get("code"),
        state: params.get("state"),
        error: params.get("error"),
        loginCookie: request.cookies.get(LOGIN_STATE_COOKIE)?.value,
      },
      {
        listMemberships: listCentralSubjectMemberships,
        log: (event, fields) => logger.warn(event, fields),
      },
    );
  } catch (error) {
    logger.error("central sign-in callback failed", error);
    return redirect(request, "/login?error=central_unavailable");
  }

  if (result.kind === "disabled") return new NextResponse(null, { status: 404 });
  if (result.kind === "refused") {
    if (result.variable) logger.error("central sign-in not configured", undefined, { variable: result.variable });
    return redirect(request, `/login?error=${result.code}`);
  }
  if (result.kind === "choose_in_central") {
    const res = NextResponse.redirect(result.location, 303);
    res.cookies.set(LOGIN_STATE_COOKIE, "", { path: FIELD_LOGIN_COOKIE_PATH, maxAge: 0, httpOnly: true });
    if (result.handbackState) {
      res.cookies.set(HANDBACK_STATE_COOKIE, result.handbackState, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: HANDBACK_STATE_COOKIE_PATH,
        maxAge: HANDBACK_STATE_MAX_AGE_SECONDS,
      });
    }
    return res;
  }

  const { company } = result;
  const token = await createSession(
    {
      userId: company.userId,
      accountId: company.accountId,
      role: company.role,
      titanOrganisationId: company.organisationId,
      membershipRevision: company.revision,
      centralSessionGeneration: company.centralSessionGeneration,
    },
    { expiresIn: `${CENTRAL_SESSION_MAX_AGE_SECONDS}s` },
  );
  // setSessionCookie writes through next/headers, which route handlers merge into the response.
  await setSessionCookie(token, CENTRAL_SESSION_MAX_AGE_SECONDS);
  return redirect(request, "/");
}
