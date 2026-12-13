import { NextRequest, NextResponse } from "next/server";
import {
  HANDBACK_PARAM,
  HANDBACK_STATE_COOKIE,
  HANDBACK_STATE_COOKIE_PATH,
  acceptCompanyHandback,
  readHandbackSettings,
} from "@/lib/central/company-handback";
import { CentralConfigError } from "@/lib/central/config";
import { createAuthorizationRequest, fetchDiscovery } from "@/lib/central/oidc";
import {
  FIELD_LOGIN_COOKIE_PATH,
  isCentralSignInEnabled,
  readFieldSignInConfig,
  toOidcConfig,
} from "@/lib/central/field-sign-in";
import {
  LOGIN_STATE_COOKIE,
  LOGIN_STATE_MAX_AGE_SECONDS,
  sealLoginTransaction,
} from "@/lib/central/login-state";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Starts sign-in through Titan Central (Logto): PKCE, state and nonce, sealed in a
 * host-only cookie. The callback is the one registered for Sorted in Logto,
 * /auth/titan/field/callback. Answers 404 unless TITAN_SORTED_CENTRAL_ENABLED is "true".
 *
 * Central's company list returns here with `central_company` (lib/central/company-handback.ts).
 * A token that passes every check is kept in the sealed login transaction for this
 * sign-in only; any other token is ignored and sign-in goes on as without one. The
 * nonce cookie is cleared once a token has arrived.
 */
export async function GET(request: NextRequest) {
  if (!isCentralSignInEnabled(process.env)) return new NextResponse(null, { status: 404 });
  try {
    const config = readFieldSignInConfig(process.env);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const params = request.nextUrl.searchParams;
    const handback = params.has(HANDBACK_PARAM)
      ? acceptCompanyHandback(
          params,
          request.cookies.get(HANDBACK_STATE_COOKIE)?.value,
          readHandbackSettings(process.env, config),
          nowSeconds,
        )
      : { present: false, company: null };
    if (handback.present && !handback.company) logger.warn("central company choice refused");

    const oidc = toOidcConfig(config);
    const discovery = await fetchDiscovery(oidc.origin, fetch, { expectedIssuer: config.issuer });
    const authorization = createAuthorizationRequest(discovery, oidc);

    const res = NextResponse.redirect(authorization.url, 303);
    res.cookies.set(LOGIN_STATE_COOKIE, sealLoginTransaction({
      state: authorization.state,
      nonce: authorization.nonce,
      verifier: authorization.verifier,
      iat: nowSeconds,
      ...(handback.company ? { company: handback.company } : {}),
    }), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: FIELD_LOGIN_COOKIE_PATH,
      maxAge: LOGIN_STATE_MAX_AGE_SECONDS,
    });
    if (handback.present) {
      res.cookies.set(HANDBACK_STATE_COOKIE, "", { path: HANDBACK_STATE_COOKIE_PATH, maxAge: 0, httpOnly: true, secure: true });
    }
    return res;
  } catch (error) {
    if (error instanceof CentralConfigError) {
      logger.error("central sign-in not configured", undefined, { variable: error.variable });
      return NextResponse.json(
        { error: { code: "central_not_configured", variable: error.variable } },
        { status: 503 },
      );
    }
    logger.error("central sign-in start failed", error);
    return NextResponse.json({ error: { code: "central_unavailable" } }, { status: 503 });
  }
}
