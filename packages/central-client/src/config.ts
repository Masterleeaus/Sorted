import { CentralClientError } from "./errors";
import { parseStrictUrl } from "./endpoint";
import { parseStateKey } from "./state";

/** Environment variable names. Mirrors central/deploy/env.example. */
export const CENTRAL_CLIENT_ENV = {
  issuer: "TITAN_OIDC_ISSUER",
  jwksUri: "TITAN_OIDC_JWKS_URI",
  audience: "TITAN_FIELD_AUDIENCE",
  stateKey: "TITAN_OIDC_STATE_KEY",
  clientId: "TITAN_FIELD_CLIENT_ID",
  redirectUri: "TITAN_FIELD_REDIRECT_URI",
  insecureLocalhost: "TITAN_ALLOW_INSECURE_LOCALHOST",
  clientSecret: "TITAN_OIDC_CLIENT_SECRET",
  resource: "TITAN_OIDC_RESOURCE",
} as const;

/**
 * Names used by Central's per-app settings file (Central docs/CONNECT_YOUR_APPS.md,
 * `sorted.env`). Read when the TITAN_FIELD_* name is not set, so the file can be copied as is.
 */
export const CENTRAL_SETTINGS_FILE_ALIASES = {
  clientId: "TITAN_OIDC_CLIENT_ID",
  redirectUri: "TITAN_OIDC_REDIRECT_URI",
} as const;

export const DEFAULT_SCOPE = "openid profile email";

export interface CentralOidcConfig {
  readonly issuer: string;
  readonly jwksUri: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly audience: string;
  readonly scope: string;
  readonly stateKey: Buffer;
  readonly allowInsecureLocalhost: boolean;
  /** Logto client secret for the code exchange. Server secret only; null for a public client. */
  readonly clientSecret: string | null;
  /** API resource sent at sign-in and code exchange, so the access token is a JWT for Sorted's audience. */
  readonly resource: string | null;
}

type EnvLike = Readonly<Record<string, string | undefined>>;

function optionalEnv(env: EnvLike, name: string): string | null {
  const value = env[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function requireEnv(env: EnvLike, name: string, alias?: string): string {
  const value = optionalEnv(env, name) ?? (alias ? optionalEnv(env, alias) : null);
  if (value === null) {
    throw new CentralClientError("config_invalid", alias ? `${name} (or ${alias}) must be set` : `${name} must be set`);
  }
  return value;
}

/**
 * Reads and validates OIDC settings. Pure: no network, no globals beyond the env argument.
 * Error messages name variables, never their values.
 */
export function parseCentralOidcConfig(env: EnvLike): CentralOidcConfig {
  const allowInsecureLocalhost = env[CENTRAL_CLIENT_ENV.insecureLocalhost] === "1";

  const issuerRaw = requireEnv(env, CENTRAL_CLIENT_ENV.issuer);
  const issuerUrl = parseStrictUrl(issuerRaw, allowInsecureLocalhost, CENTRAL_CLIENT_ENV.issuer);
  // Logto publishes its keys at <issuer>/jwks; the variable is only needed to override that.
  const jwksRaw = optionalEnv(env, CENTRAL_CLIENT_ENV.jwksUri) ?? `${issuerRaw.replace(/\/+$/, "")}/jwks`;
  const jwksUrl = parseStrictUrl(jwksRaw, allowInsecureLocalhost, CENTRAL_CLIENT_ENV.jwksUri);
  if (jwksUrl.origin !== issuerUrl.origin) {
    throw new CentralClientError("config_invalid", `${CENTRAL_CLIENT_ENV.jwksUri} must share the issuer origin`);
  }

  const clientId = requireEnv(env, CENTRAL_CLIENT_ENV.clientId, CENTRAL_SETTINGS_FILE_ALIASES.clientId);
  if (clientId.length > 256 || /\s/.test(clientId)) {
    throw new CentralClientError("config_invalid", `${CENTRAL_CLIENT_ENV.clientId} is malformed`);
  }

  const redirectUrl = parseStrictUrl(
    requireEnv(env, CENTRAL_CLIENT_ENV.redirectUri, CENTRAL_SETTINGS_FILE_ALIASES.redirectUri),
    allowInsecureLocalhost,
    CENTRAL_CLIENT_ENV.redirectUri,
  );

  // In Logto the ID token `aud` is the application's client ID (Central CONNECT_YOUR_APPS.md),
  // so that is the default. TITAN_FIELD_AUDIENCE overrides it for other issuers.
  const audience = optionalEnv(env, CENTRAL_CLIENT_ENV.audience) ?? clientId;
  if (audience.length > 256 || /\s/.test(audience)) {
    throw new CentralClientError("config_invalid", `${CENTRAL_CLIENT_ENV.audience} is malformed`);
  }

  let stateKey: Buffer;
  try {
    stateKey = parseStateKey(requireEnv(env, CENTRAL_CLIENT_ENV.stateKey));
  } catch {
    throw new CentralClientError("config_invalid", `${CENTRAL_CLIENT_ENV.stateKey} must be base64 for 32 bytes`);
  }

  const clientSecret = optionalEnv(env, CENTRAL_CLIENT_ENV.clientSecret);
  const resource = optionalEnv(env, CENTRAL_CLIENT_ENV.resource);
  if (resource !== null && (resource.length > 256 || /\s/.test(resource))) {
    throw new CentralClientError("config_invalid", `${CENTRAL_CLIENT_ENV.resource} is malformed`);
  }

  return Object.freeze({
    // Kept exactly as configured: the ID token iss claim must match it byte for byte.
    issuer: issuerRaw,
    jwksUri: jwksUrl.href,
    clientId,
    redirectUri: redirectUrl.href,
    audience,
    scope: DEFAULT_SCOPE,
    stateKey,
    allowInsecureLocalhost,
    clientSecret,
    resource,
  });
}
