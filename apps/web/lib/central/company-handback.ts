/**
 * Coming back from Central's company list (Central docs/CONNECT_YOUR_APPS.md,
 * "Coming back from Central's company list"; reference verifier
 * `verifyCompanyChoice` in Central's apps/control-api/src/company-handback.mjs).
 *
 *   1. Send. When Central allows a person in several companies, the callback sends
 *      them to `<TITAN_CENTRAL_ORIGIN>/auth/central/start?return_to=<Sorted origin>
 *      /auth/titan/field/start&state=<nonce>` and keeps the nonce in a short-lived,
 *      HttpOnly, Secure, SameSite=Lax cookie sent only to the start route.
 *   2. Return. Central redirects to the start route with `central_company=<token>`,
 *      a compact HS256 JWS signed with TITAN_CENTRAL_HANDBACK_SECRET (64 hex
 *      characters, used as 32 bytes).
 *   3. Verify. The start route accepts it only if the signature checks (constant
 *      time), alg is HS256, iss is TITAN_CENTRAL_ORIGIN, aud is `sorted`, purpose is
 *      `company_choice`, exp is in the future and state equals the cookie's nonce.
 *      It keeps {sub, organisationId} in the sealed login transaction for this
 *      sign-in only.
 *   4. Use. The callback uses the company only if the ID token's sub matches and the
 *      company is one of the person's linked Sorted companies, and still asks
 *      Central's access check (session:open) for it. The token is a choice, not access.
 *
 * Off unless TITAN_CENTRAL_HANDBACK_SECRET is set. Without a valid token Sorted
 * behaves exactly as before. No network calls here.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CentralConfigError, type EnvSource } from "./config";
import { FIELD_START_PATH, type FieldSignInConfig } from "./field-sign-in";

/** Query parameter Central puts on the return address. */
export const HANDBACK_PARAM = "central_company";
/** Holds the nonce sent to Central's list; sent only to the start route. */
export const HANDBACK_STATE_COOKIE = "fsm_titan_company_state";
export const HANDBACK_STATE_COOKIE_PATH = FIELD_START_PATH;
export const HANDBACK_STATE_MAX_AGE_SECONDS = 600;
export const HANDBACK_PURPOSE = "company_choice";
/** Canonical product id in Central; the token's audience. The legacy application id stays `field`. */
export const SORTED_PRODUCT_ID = "sorted";
/** Central's own allowance for an issued-at slightly ahead of this clock. */
const IAT_SKEW_SECONDS = 60;

const SECRET_RE = /^[0-9a-f]{64}$/;
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const SUBJECT_RE = /^[^\s\x00-\x1f\x7f]{1,256}$/u;

export interface HandbackSettings {
  /** The 32-byte key. */
  readonly key: Buffer;
  /** Central's origin, the token's iss. */
  readonly issuer: string;
  /** Exactly the return address Central has for Sorted: app origin + /auth/titan/field/start. */
  readonly returnTo: string;
}

/** The company a person chose on Central's list, kept for one sign-in. */
export interface HandbackCompany {
  readonly sub: string;
  readonly organisationId: string;
}

/**
 * Reads the hand-back settings. Null when TITAN_CENTRAL_HANDBACK_SECRET is empty (off).
 * Throws CentralConfigError naming the variable, never its value.
 */
export function readHandbackSettings(env: EnvSource, config: FieldSignInConfig): HandbackSettings | null {
  const secret = env.TITAN_CENTRAL_HANDBACK_SECRET?.trim();
  if (!secret) return null;
  if (!SECRET_RE.test(secret)) {
    throw new CentralConfigError(
      "TITAN_CENTRAL_HANDBACK_SECRET",
      "TITAN_CENTRAL_HANDBACK_SECRET must be 64 lowercase hex characters, copied from Central's sorted.env.",
    );
  }
  const product = env.TITAN_PRODUCT_ID?.trim();
  if (product && product !== SORTED_PRODUCT_ID) {
    throw new CentralConfigError("TITAN_PRODUCT_ID", `TITAN_PRODUCT_ID must be "${SORTED_PRODUCT_ID}" for Sorted.`);
  }
  return Object.freeze({
    key: Buffer.from(secret, "hex"),
    issuer: config.centralOrigin,
    returnTo: new URL(FIELD_START_PATH, new URL(config.redirectUri).origin).href,
  });
}

/** A fresh nonce for one trip to Central's list (43 characters of A-Z a-z 0-9 _ -). */
export function newHandbackState(): string {
  return randomBytes(32).toString("base64url");
}

function equalText(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

function decodeJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verifies Central's company choice token. Returns the chosen company or null.
 * `state` is the nonce from Sorted's own cookie; a missing or malformed cookie refuses.
 * `now` is seconds since epoch.
 */
export function verifyCompanyChoice(
  token: string | null | undefined,
  opts: { readonly settings: HandbackSettings; readonly state: string | null | undefined; readonly now: number },
): HandbackCompany | null {
  if (typeof token !== "string" || token.length > 4096 || !TOKEN_RE.test(token)) return null;
  if (typeof opts.state !== "string" || !STATE_RE.test(opts.state)) return null;

  const [h, p, s] = token.split(".");
  // Compared as text so that only the one spelling Central produces is accepted.
  const expected = createHmac("sha256", opts.settings.key).update(`${h}.${p}`).digest("base64url");
  if (!equalText(s, expected)) return null;

  const header = decodeJson(h);
  const payload = decodeJson(p);
  if (!header || !payload || header.alg !== "HS256") return null;
  if (payload.iss !== opts.settings.issuer || payload.aud !== SORTED_PRODUCT_ID || payload.purpose !== HANDBACK_PURPOSE) {
    return null;
  }
  const { exp, iat, sub, organisation_id: organisationId, state } = payload;
  if (typeof exp !== "number" || typeof iat !== "number" || !Number.isSafeInteger(exp) || !Number.isSafeInteger(iat)) return null;
  if (exp <= opts.now || iat > opts.now + IAT_SKEW_SECONDS) return null;
  if (typeof sub !== "string" || !SUBJECT_RE.test(sub)) return null;
  if (typeof organisationId !== "string" || !UUID_RE.test(organisationId)) return null;
  if (typeof state !== "string" || !equalText(state, opts.state)) return null;
  return Object.freeze({ sub, organisationId: organisationId.toLowerCase() });
}

/**
 * Reads the hand-back on the start route. Returns the company to keep for this
 * sign-in, or null (no parameter, feature off, or any check failed): sign-in then
 * goes on exactly as without a hand-back. A repeated parameter is refused.
 */
export function acceptCompanyHandback(
  params: URLSearchParams,
  stateCookie: string | undefined,
  settings: HandbackSettings | null,
  now: number,
): { readonly present: boolean; readonly company: HandbackCompany | null } {
  const values = params.getAll(HANDBACK_PARAM);
  if (values.length === 0) return { present: false, company: null };
  if (!settings || values.length !== 1) return { present: true, company: null };
  return { present: true, company: verifyCompanyChoice(values[0], { settings, state: stateCookie, now }) };
}
