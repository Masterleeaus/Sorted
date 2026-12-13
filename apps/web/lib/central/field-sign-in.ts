/**
 * Sorted sign-in through Titan Central (Logto), framework-free core.
 *
 * Contract (Central docs/CONNECT_YOUR_APPS.md, deploy/logto-applications.json,
 * tools/logto-provision):
 *   - Sorted's Logto application id in Central is the legacy id `field`.
 *   - Callback (exact, registered in Logto): https://app.sortedat.work/auth/titan/field/callback
 *   - After sign-out Logto returns to the registered post-logout URI (the app origin, `/`).
 *   - The sign-in request carries `resource` = Sorted's user audience
 *     (urn:titan-central:app:sorted), so the access token is a JWT Central accepts.
 *   - Before a session opens, Central's access check must allow `session:open` on
 *     application `field` for the company. That is where Central's plans and
 *     entitlements (plan-catalogue.ts sorted_* plans) are honoured.
 *   - The company is never taken from a token claim, query string or form field.
 *     Sorted lists the person's own linked memberships, keeps those Central allows,
 *     and when more than one remains it sends the person to Central's company list
 *     instead of choosing for them (owner decision 2026-12-13).
 *
 * Settings use the names Central's provisioning tool writes into sorted.env.
 * Off unless TITAN_SORTED_CENTRAL_ENABLED is exactly "true" (the switch in sorted-sign-in.ts).
 * Sorted's application id in Central is the legacy id `field`; it is never renamed.
 */

import { roleSchema, type Role } from "@ai-fsm/domain";
import { isCentralSignInEnabled } from "./sorted-sign-in";
import { CentralConfigError, type CentralOidcConfig, type EnvSource } from "./config";
import { LOGIN_STATE_PATH } from "./login-state";

export { isCentralSignInEnabled };

export const FIELD_START_PATH = "/auth/titan/field/start";
const FIELD_CALLBACK_PATH = "/auth/titan/field/callback";
/** Cookie path for the sealed login transaction: sent to start and callback only. */
export const FIELD_LOGIN_COOKIE_PATH = LOGIN_STATE_PATH;
/** Central's own sign-in, which shows the company list (last choice first) when a person has several. */
const CENTRAL_COMPANY_LIST_PATH = "/auth/central/start";
/**
 * A Central-scoped session is short so that Central's entitlement answer
 * (session:open) is asked again at least twice a day. Membership changes and
 * Central sign-out end it sooner through the session_revoked event.
 */
export const CENTRAL_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
/** Upper bound on companies checked with Central at one sign-in. */
const MAX_COMPANIES_CHECKED = 25;

const DEFAULT_SCOPES = "openid profile email";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FieldSignInConfig {
  readonly centralOrigin: string;
  readonly issuer: string;
  readonly jwksUri: string | null;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly postLogoutRedirectUri: string;
  readonly resource: string;
  readonly scopes: string;
}

function value(env: EnvSource, name: string): string {
  const v = env[name]?.trim();
  if (!v || /REPLACE_ME/.test(v)) {
    throw new CentralConfigError(name, `${name} is not set. Copy it from Central's sorted.env (see .env.example).`);
  }
  return v;
}

function httpsUrl(env: EnvSource, name: string): URL {
  const raw = value(env, name);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CentralConfigError(name, `${name} must be an absolute URL.`);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new CentralConfigError(name, `${name} must be an https URL with no credentials, query or fragment.`);
  }
  return url;
}

/**
 * Reads the sign-in settings. Throws CentralConfigError naming the variable, never its value.
 * The names are exactly those tools/logto-provision writes into sorted.env.
 */
export function readFieldSignInConfig(env: EnvSource = process.env): FieldSignInConfig {
  const central = httpsUrl(env, "TITAN_CENTRAL_ORIGIN");
  if (central.pathname !== "/") {
    throw new CentralConfigError("TITAN_CENTRAL_ORIGIN", "TITAN_CENTRAL_ORIGIN must be an origin only.");
  }
  const issuerUrl = httpsUrl(env, "TITAN_OIDC_ISSUER");
  const issuer = value(env, "TITAN_OIDC_ISSUER");

  let jwksUri: string | null = null;
  if (env.TITAN_OIDC_JWKS_URI?.trim()) {
    const jwks = httpsUrl(env, "TITAN_OIDC_JWKS_URI");
    if (jwks.origin !== issuerUrl.origin) {
      throw new CentralConfigError("TITAN_OIDC_JWKS_URI", "TITAN_OIDC_JWKS_URI must share the issuer origin.");
    }
    jwksUri = jwks.href;
  }

  const clientId = value(env, "TITAN_OIDC_CLIENT_ID");
  if (clientId.length > 256 || /\s/.test(clientId)) {
    throw new CentralConfigError("TITAN_OIDC_CLIENT_ID", "TITAN_OIDC_CLIENT_ID is malformed.");
  }
  const clientSecret = value(env, "TITAN_OIDC_CLIENT_SECRET");

  const redirect = httpsUrl(env, "TITAN_OIDC_REDIRECT_URI");
  if (redirect.pathname !== FIELD_CALLBACK_PATH) {
    throw new CentralConfigError(
      "TITAN_OIDC_REDIRECT_URI",
      `TITAN_OIDC_REDIRECT_URI must end in ${FIELD_CALLBACK_PATH}, the path registered for Sorted in Logto.`,
    );
  }
  const postLogout = httpsUrl(env, "TITAN_OIDC_POST_LOGOUT_REDIRECT_URI");
  if (postLogout.origin !== redirect.origin) {
    throw new CentralConfigError(
      "TITAN_OIDC_POST_LOGOUT_REDIRECT_URI",
      "TITAN_OIDC_POST_LOGOUT_REDIRECT_URI must be on the same origin as TITAN_OIDC_REDIRECT_URI.",
    );
  }

  const resource = value(env, "TITAN_OIDC_RESOURCE");
  if (resource.length > 256 || /\s/.test(resource)) {
    throw new CentralConfigError("TITAN_OIDC_RESOURCE", "TITAN_OIDC_RESOURCE is malformed.");
  }
  const scopes = (env.TITAN_OIDC_SCOPES?.trim() || DEFAULT_SCOPES).split(/\s+/);
  if (!scopes.includes("openid") || scopes.some((s) => !/^[A-Za-z0-9:_./-]{1,128}$/.test(s))) {
    throw new CentralConfigError("TITAN_OIDC_SCOPES", "TITAN_OIDC_SCOPES must be space-separated scopes including openid.");
  }

  return Object.freeze({
    centralOrigin: central.origin,
    // Kept exactly as configured: discovery's issuer and the ID token's iss must equal it.
    issuer,
    jwksUri,
    clientId,
    clientSecret,
    redirectUri: redirect.href,
    postLogoutRedirectUri: postLogout.href,
    resource,
    scopes: scopes.join(" "),
  });
}

/** The shape lib/central/oidc.ts takes. The resource is sent as the per-app `resource` indicator. */
export function toOidcConfig(config: FieldSignInConfig): CentralOidcConfig {
  return {
    origin: new URL(config.issuer).origin,
    audience: config.resource,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: config.redirectUri,
    scope: config.scopes,
  };
}

/**
 * Central's company list. The person picks there; Central remembers the last choice.
 * With `handback` (lib/central/company-handback.ts), Central sends the chosen company
 * back to `returnTo` (Sorted's start route) inside a signed token bound to `state`.
 */
export function centralCompanyListUrl(
  config: Pick<FieldSignInConfig, "centralOrigin">,
  handback?: { readonly returnTo: string; readonly state: string },
): string {
  const url = new URL(CENTRAL_COMPANY_LIST_PATH, config.centralOrigin);
  if (handback) {
    url.searchParams.set("return_to", handback.returnTo);
    url.searchParams.set("state", handback.state);
  }
  return url.toString();
}

/**
 * Logto's RP-initiated logout URL. No network call: Logto serves end-session at
 * `<issuer>/session/end` (the same rule Central's global logout uses). `client_id`
 * identifies Sorted, so the registered post-logout URI is accepted without an ID token.
 */
export function endSessionUrl(config: FieldSignInConfig): string {
  const url = new URL(`${config.issuer.replace(/\/+$/, "")}/session/end`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("post_logout_redirect_uri", config.postLogoutRedirectUri);
  return url.toString();
}

/** One of the person's linked Sorted memberships, as stored by migrations 210 and 212. */
export interface LinkedMembership {
  readonly organisationId: string;
  readonly accountId: string;
  readonly userId: string;
  readonly role: string;
  readonly revision: number;
  readonly centralSessionGeneration: number;
}

export interface CentralAnswer {
  readonly allowed: boolean;
  readonly reason: string;
}

/** Asks Central whether the signed-in person may open Sorted (session:open) for one company. */
export type SessionOpenCheck = (organisationId: string) => Promise<CentralAnswer>;

export interface ChosenCompany {
  readonly organisationId: string;
  readonly accountId: string;
  readonly userId: string;
  readonly role: Role;
  readonly revision: number;
  readonly centralSessionGeneration: number;
}

export type CompanyDecision =
  | { readonly kind: "single"; readonly company: ChosenCompany }
  | { readonly kind: "choose_in_central" }
  | {
      readonly kind: "refused";
      readonly code: "account_link_required" | "central_access_denied" | "central_sign_in_again" | "central_unavailable";
    };

/** Central reasons that are a decision, not an outage. Anything else is treated as "could not decide". */
const DENIAL_REASONS = /^(?!http_|network_error$|token_unavailable$|malformed_response$|unauthenticated$)[a-z][a-z_]{0,39}$/;

/**
 * Decides which company the sign-in lands in.
 *
 * - Only well-formed, active links with a Sorted role count. The company id must be
 *   a Central company UUID, because that is what Central's access check takes.
 * - Each company is checked with Central (session:open). A 401 means sign in again.
 *   Any answer that is not a clear allow or deny fails closed for the whole sign-in,
 *   so Sorted never lands someone in a company because another one was unreachable.
 * - Exactly one allowed company: open it. More than one: Central's list decides.
 */
export async function decideCompany(
  memberships: readonly LinkedMembership[],
  checkSessionOpen: SessionOpenCheck,
): Promise<CompanyDecision> {
  const candidates: ChosenCompany[] = [];
  const seen = new Set<string>();
  for (const m of memberships) {
    const role = roleSchema.safeParse(m.role);
    // Kept as stored: the session check matches the stored text. Compared case-insensitively here.
    const organisationId = typeof m.organisationId === "string" ? m.organisationId : "";
    const key = organisationId.toLowerCase();
    if (
      !role.success || !UUID_RE.test(organisationId) || seen.has(key) ||
      !UUID_RE.test(m.accountId) || !UUID_RE.test(m.userId) ||
      !Number.isSafeInteger(m.revision) || m.revision < 1 ||
      !Number.isSafeInteger(m.centralSessionGeneration) || m.centralSessionGeneration < 0
    ) continue;
    seen.add(key);
    candidates.push({
      organisationId,
      accountId: m.accountId,
      userId: m.userId,
      role: role.data,
      revision: m.revision,
      centralSessionGeneration: m.centralSessionGeneration,
    });
  }
  if (candidates.length === 0) return { kind: "refused", code: "account_link_required" };
  if (candidates.length > MAX_COMPANIES_CHECKED) return { kind: "choose_in_central" };

  const answers = await Promise.all(
    candidates.map(async (c) => {
      try {
        return await checkSessionOpen(c.organisationId);
      } catch {
        return { allowed: false, reason: "network_error" } satisfies CentralAnswer;
      }
    }),
  );
  if (answers.some((a) => a.allowed !== true && a.reason === "unauthenticated")) {
    return { kind: "refused", code: "central_sign_in_again" };
  }
  if (answers.some((a) => a.allowed !== true && !DENIAL_REASONS.test(a.reason))) {
    return { kind: "refused", code: "central_unavailable" };
  }
  const allowed = candidates.filter((_, i) => answers[i].allowed === true);
  if (allowed.length === 0) return { kind: "refused", code: "central_access_denied" };
  if (allowed.length > 1) return { kind: "choose_in_central" };
  return { kind: "single", company: allowed[0] };
}

/** Message codes the login page shows after a refused Central sign-in. */
export const FIELD_SIGN_IN_ERRORS = [
  "account_link_required",
  "central_access_denied",
  "central_sign_in_again",
  "central_unavailable",
  "central_sign_in",
] as const;
export type FieldSignInError = (typeof FIELD_SIGN_IN_ERRORS)[number];
