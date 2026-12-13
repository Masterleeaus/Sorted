import { NextResponse } from "next/server";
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
 */
export async function GET() {
  if (!isCentralSignInEnabled(process.env)) return new NextResponse(null, { status: 404 });
  try {
    const config = readFieldSignInConfig(process.env);
    const oidc = toOidcConfig(config);
    const discovery = await fetchDiscovery(oidc.origin, fetch, { expectedIssuer: config.issuer });
    const request = createAuthorizationRequest(discovery, oidc);

    const res = NextResponse.redirect(request.url, 303);
    res.cookies.set(LOGIN_STATE_COOKIE, sealLoginTransaction({
      state: request.state,
      nonce: request.nonce,
      verifier: request.verifier,
      iat: Math.floor(Date.now() / 1000),
    }), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: FIELD_LOGIN_COOKIE_PATH,
      maxAge: LOGIN_STATE_MAX_AGE_SECONDS,
    });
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
