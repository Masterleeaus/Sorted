/**
 * Completes Sorted sign-in through Titan Central (the /auth/titan/field/callback route).
 *
 * Order, each step before the next:
 *   1. feature switch and settings (names from Central's sorted.env)
 *   2. one-use login transaction (sealed cookie) and constant-time state check
 *   3. discovery from the configured issuer, code exchange with PKCE and the
 *      client secret, `resource` sent so the access token is a JWT for Sorted's audience
 *   4. ID token: signature, issuer, audience (the client id), expiry, nonce
 *   5. the person's linked Sorted memberships, each checked with Central's access
 *      check (session:open on application `field`) using the person's access token
 *   6. one allowed company opens a session; several go to Central's company list
 *
 * Company chosen on Central's list (company-handback.ts): when the start route kept
 * a verified choice in the login transaction, it is used first, but only if its sub
 * equals the ID token's sub and the company is one of the person's linked Sorted
 * companies; Central's access check is still asked for it. Otherwise sign-in goes on
 * as without a choice. When the hand-back is on, a trip to Central's list carries
 * return_to and a fresh state (returned as handbackState for the route's cookie).
 * A trip after an unusable choice goes to the plain list, so a bad choice cannot loop.
 *
 * Network, keys, clock and database are injected so tests use fakes only.
 */

import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { createEntitlementReader } from "@ai-fsm/central-client";
import { CentralConfigError, type EnvSource } from "./config";
import { LoginStateError, openLoginTransaction } from "./login-state";
import { newHandbackState, readHandbackSettings, type HandbackSettings } from "./company-handback";
import {
  OidcError,
  exchangeAuthorizationCode,
  fetchDiscovery,
  stateMatches,
  verifyIdToken,
  type FetchLike,
} from "./oidc";
import {
  centralCompanyListUrl,
  decideCompany,
  isCentralSignInEnabled,
  readFieldSignInConfig,
  toOidcConfig,
  type ChosenCompany,
  type CompanyDecision,
  type FieldSignInConfig,
  type FieldSignInError,
  type LinkedMembership,
  type SessionOpenCheck,
} from "./field-sign-in";

export interface FieldCallbackInput {
  readonly code: string | null;
  readonly state: string | null;
  readonly error: string | null;
  readonly loginCookie: string | undefined;
}

export interface FieldCallbackDeps {
  readonly env?: EnvSource;
  readonly fetch?: FetchLike;
  /** Seconds since epoch. */
  readonly now?: () => number;
  readonly jwks?: (jwksUri: string) => JWTVerifyGetKey;
  readonly listMemberships: (subject: string) => Promise<LinkedMembership[]>;
  readonly sessionOpenCheck?: (args: { config: FieldSignInConfig; accessToken: string; fetch: FetchLike }) => SessionOpenCheck;
  readonly log?: (event: string, fields?: Record<string, string>) => void;
}

export type FieldCallbackResult =
  | { readonly kind: "disabled" }
  | { readonly kind: "signed_in"; readonly subject: string; readonly company: ChosenCompany }
  | {
      readonly kind: "choose_in_central";
      readonly location: string;
      /** Set when the hand-back is on: the route keeps it in the start route's state cookie. */
      readonly handbackState?: string;
    }
  | { readonly kind: "refused"; readonly code: FieldSignInError; readonly variable?: string };

/** Default Central check: GET /v1/access/check?application=field&action=session:open with the person's token. */
function defaultSessionOpenCheck(args: { config: FieldSignInConfig; accessToken: string; fetch: FetchLike }): SessionOpenCheck {
  const reader = createEntitlementReader({
    origin: args.config.centralOrigin,
    accessToken: async () => args.accessToken,
    fetch: args.fetch,
  });
  return (organisationId) => reader.check(organisationId, "session:open");
}

export async function completeFieldSignIn(
  input: FieldCallbackInput,
  deps: FieldCallbackDeps,
): Promise<FieldCallbackResult> {
  const env = deps.env ?? process.env;
  if (!isCentralSignInEnabled(env)) return { kind: "disabled" };
  const log = deps.log ?? (() => {});
  const refused = (code: FieldSignInError, variable?: string): FieldCallbackResult =>
    ({ kind: "refused", code, ...(variable ? { variable } : {}) });

  let config: FieldSignInConfig;
  let handback: HandbackSettings | null;
  try {
    config = readFieldSignInConfig(env);
    handback = readHandbackSettings(env, config);
  } catch (error) {
    if (error instanceof CentralConfigError) return refused("central_unavailable", error.variable);
    throw error;
  }
  // The person declined or Logto refused. Nothing more is read from the query.
  if (input.error) return refused("central_sign_in");
  if (!input.code || !input.state) return refused("central_sign_in");

  const nowSeconds = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchImpl = deps.fetch ?? (fetch as FetchLike);

  try {
    const tx = openLoginTransaction(input.loginCookie, nowSeconds());
    if (!stateMatches(tx.state, input.state)) return refused("central_sign_in");

    const oidc = toOidcConfig(config);
    const discovery = await fetchDiscovery(oidc.origin, fetchImpl, { expectedIssuer: config.issuer });
    const tokens = await exchangeAuthorizationCode({
      discovery,
      config: oidc,
      code: input.code,
      verifier: tx.verifier,
      fetch: fetchImpl,
      includeResource: true,
    });
    const jwksUri = config.jwksUri ?? discovery.jwks_uri;
    const claims = await verifyIdToken({
      idToken: tokens.idToken,
      issuer: config.issuer,
      audience: config.clientId,
      nonce: tx.nonce,
      jwks: (deps.jwks ?? ((uri: string) => createRemoteJWKSet(new URL(uri))))(jwksUri),
      now: nowSeconds(),
    });
    if (!tokens.accessToken) {
      log("central sign-in: no access token for the Sorted resource");
      return refused("central_unavailable");
    }

    const memberships = await deps.listMemberships(claims.sub);
    const check = (deps.sessionOpenCheck ?? defaultSessionOpenCheck)({
      config,
      accessToken: tokens.accessToken,
      fetch: fetchImpl,
    });

    let decision: CompanyDecision | null = null;
    const chosen = tx.company;
    if (chosen) {
      if (chosen.sub !== claims.sub) {
        log("central company choice ignored", { reason: "subject_mismatch" });
      } else {
        const wanted = chosen.organisationId.toLowerCase();
        const linked = memberships.filter(
          (m) => typeof m.organisationId === "string" && m.organisationId.toLowerCase() === wanted,
        );
        if (linked.length === 0) log("central company choice ignored", { reason: "company_not_linked" });
        // One company only: the access check still decides, and the answer is never "choose".
        else decision = await decideCompany(linked, check);
      }
    }
    decision ??= await decideCompany(memberships, check);

    if (decision.kind === "single") return { kind: "signed_in", subject: claims.sub, company: decision.company };
    if (decision.kind === "choose_in_central") {
      if (!handback || chosen) return { kind: "choose_in_central", location: centralCompanyListUrl(config) };
      const state = newHandbackState();
      return {
        kind: "choose_in_central",
        location: centralCompanyListUrl(config, { returnTo: handback.returnTo, state }),
        handbackState: state,
      };
    }
    log("central sign-in refused", { code: decision.code });
    return refused(decision.code);
  } catch (error) {
    if (error instanceof LoginStateError) return refused("central_sign_in");
    if (error instanceof OidcError) {
      log("central sign-in refused", { code: error.code });
      return refused(
        error.code === "token_exchange_failed" || error.code === "discovery_failed" || error.code === "bad_discovery"
          ? "central_unavailable"
          : "central_sign_in",
      );
    }
    throw error;
  }
}
