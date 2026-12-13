/**
 * Central integration configuration.
 *
 * Two Central integrations share this module. Their variables and error types
 * are kept separate on purpose:
 *
 *   1. Identity and config service (Logto-backed OIDC, service tokens, flags,
 *      signed outbox events). Throws CentralConfigError.
 *   2. Titan Central account linking and service calls (link assertions,
 *      client-credentials service client). Throws CentralNotConfiguredError.
 *
 * Sign-in through Central at /auth/titan/field/* reads its own settings, with the
 * names Central's provisioning tool writes into sorted.env, in field-sign-in.ts.
 * readCentralOidcConfig below (CENTRAL_OIDC_*) is no longer used by a route.
 *
 * Every value comes from the environment. Nothing here has a default that
 * points at a real Central deployment, and nothing is committed. A missing or
 * malformed value throws an error that names the variable, never its value.
 *
 * Identity and config variables (names only; see .env.example for placeholders):
 *   CENTRAL_ORIGIN                  https origin of Central, no path
 *   CENTRAL_OIDC_AUDIENCE           Sorted's own resource/audience in Central, sent as `resource`
 *   CENTRAL_OIDC_CLIENT_ID          OIDC client id issued by the Central operator
 *   CENTRAL_OIDC_CLIENT_SECRET      OIDC client secret issued by the Central operator
 *   APP_URL                         Sorted's public origin; the callback is derived from it
 *   CENTRAL_SERVICE_AUDIENCE        Product audience for server-to-server tokens
 *   CENTRAL_SERVICE_CLIENT_ID       Client-credentials client id
 *   CENTRAL_SERVICE_CLIENT_SECRET   Client-credentials client secret
 *   CENTRAL_OUTBOX_SECRET           Route secret for signed outbox events (>= 32 chars)
 *   CENTRAL_FLAGS_READ_ENABLED      "1" to read flags from Central; unset uses declared defaults
 *
 * Titan Central account linking and service calls (see .env.example):
 *   Account-link assertions (issue #37)
 *     TITAN_LINK_ISSUER          product id Central expects as `iss`   (contract: sorted)
 *     TITAN_LINK_AUDIENCE        Central audience for link assertions   (contract: titan-central)
 *     TITAN_LINK_KEY_ID          `kid` of the signing key registered with Central
 *     TITAN_LINK_PRIVATE_KEY     PKCS#8 PEM Ed25519 private key (server secret only)
 *   Service calls (issue #39)
 *     TITAN_CENTRAL_ORIGIN               Central API origin, e.g. https://central.example
 *     TITAN_CENTRAL_TOKEN_ENDPOINT       Logto token endpoint for the client-credentials grant
 *     TITAN_CENTRAL_SERVICE_CLIENT_ID    Logto client id for Sorted (secret store, not repo)
 *     TITAN_CENTRAL_SERVICE_CLIENT_SECRET Logto client secret for Sorted (secret store)
 *     TITAN_CENTRAL_PRODUCT_AUDIENCE     token audience, contract: urn:titan-central:product:sorted
 *
 * When a Titan Central value is missing, the reader throws
 * CentralNotConfiguredError naming the variable, so callers fail closed with a
 * clear message instead of sending requests with partial configuration.
 */

export class CentralConfigError extends Error {
  readonly variable: string;

  constructor(variable: string, message: string) {
    super(message);
    this.name = "CentralConfigError";
    this.variable = variable;
  }
}

export class CentralNotConfiguredError extends Error {
  readonly variable: string;

  constructor(variable: string) {
    super(`Titan Central is not configured: ${variable} is not set`);
    this.name = "CentralNotConfiguredError";
    this.variable = variable;
  }
}

export interface CentralOidcConfig {
  readonly origin: string;
  readonly audience: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  /** Space-separated scopes for the authorization request. Defaults to "openid". */
  readonly scope?: string;
}

export interface CentralServiceConfig {
  readonly origin: string;
  readonly audience: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

function requireValue(env: EnvSource, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new CentralConfigError(name, `${name} is not set. Set it in the environment (see .env.example).`);
  }
  return value;
}

function requireHttpsOrigin(env: EnvSource, name: string): string {
  const raw = requireValue(env, name);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CentralConfigError(name, `${name} must be an absolute URL.`);
  }
  if (url.protocol !== "https:") {
    throw new CentralConfigError(name, `${name} must use https.`);
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new CentralConfigError(name, `${name} must be an origin only (no path, query, fragment or credentials).`);
  }
  return url.origin;
}

export function readCentralOidcConfig(env: EnvSource = process.env): CentralOidcConfig {
  const origin = requireHttpsOrigin(env, "CENTRAL_ORIGIN");
  const audience = requireValue(env, "CENTRAL_OIDC_AUDIENCE");
  const clientId = requireValue(env, "CENTRAL_OIDC_CLIENT_ID");
  const clientSecret = requireValue(env, "CENTRAL_OIDC_CLIENT_SECRET");
  const appUrl = requireValue(env, "APP_URL");
  let redirectUri: string;
  try {
    redirectUri = new URL("/auth/titan/callback", appUrl).toString();
  } catch {
    throw new CentralConfigError("APP_URL", "APP_URL must be an absolute URL.");
  }
  return { origin, audience, clientId, clientSecret, redirectUri };
}

/** First set value among `names`, or a CentralConfigError naming the first (provisioning) name. */
function requireOneOf(env: EnvSource, names: readonly string[]): string {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  const [first, ...rest] = names;
  const also = rest.length ? ` (or ${rest.join(", ")})` : "";
  throw new CentralConfigError(first, `${first}${also} is not set. Set it in the environment (see .env.example).`);
}

/**
 * Server-to-server settings. Each value accepts the name Central's provisioning tool writes into
 * sorted.env first (TITAN_*), then the older CENTRAL_* name.
 */
export function readCentralServiceConfig(env: EnvSource = process.env): CentralServiceConfig {
  const originName = env.TITAN_CENTRAL_ORIGIN?.trim() ? "TITAN_CENTRAL_ORIGIN" : "CENTRAL_ORIGIN";
  return {
    origin: requireHttpsOrigin(env, originName),
    audience: requireOneOf(env, ["TITAN_SERVICE_RESOURCE", "CENTRAL_SERVICE_AUDIENCE"]),
    clientId: requireOneOf(env, ["TITAN_SERVICE_CLIENT_ID", "CENTRAL_SERVICE_CLIENT_ID"]),
    clientSecret: requireOneOf(env, ["TITAN_SERVICE_CLIENT_SECRET", "CENTRAL_SERVICE_CLIENT_SECRET"]),
  };
}

export function readCentralOutboxSecret(env: EnvSource = process.env): string {
  const secret = requireValue(env, "CENTRAL_OUTBOX_SECRET");
  if (secret.length < 32) {
    throw new CentralConfigError("CENTRAL_OUTBOX_SECRET", "CENTRAL_OUTBOX_SECRET must be at least 32 characters.");
  }
  return secret;
}

export function isCentralFlagReadEnabled(env: EnvSource = process.env): boolean {
  return env.CENTRAL_FLAGS_READ_ENABLED === "1";
}

function requireEnv(name: string, env: EnvSource = process.env): string {
  const value = env[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CentralNotConfiguredError(name);
  }
  return value.trim();
}

export function readLinkConfig(env: EnvSource = process.env) {
  return {
    issuer: requireEnv("TITAN_LINK_ISSUER", env),
    audience: requireEnv("TITAN_LINK_AUDIENCE", env),
    keyId: requireEnv("TITAN_LINK_KEY_ID", env),
    // Literal "\n" sequences are accepted so the PEM can live on one env line.
    privateKeyPem: requireEnv("TITAN_LINK_PRIVATE_KEY", env).replace(/\\n/g, "\n"),
  };
}

function requireEnvOneOf(names: readonly string[], env: EnvSource): string {
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  throw new CentralNotConfiguredError(names[0]);
}

/** Service-call settings. The provisioning tool's names come first; the older TITAN_CENTRAL_* names still work. */
export function readServiceConfig(env: EnvSource = process.env) {
  return {
    origin: requireEnv("TITAN_CENTRAL_ORIGIN", env),
    tokenEndpoint: requireEnvOneOf(["TITAN_SERVICE_TOKEN_URL", "TITAN_CENTRAL_TOKEN_ENDPOINT"], env),
    clientId: requireEnvOneOf(["TITAN_SERVICE_CLIENT_ID", "TITAN_CENTRAL_SERVICE_CLIENT_ID"], env),
    clientSecret: requireEnvOneOf(["TITAN_SERVICE_CLIENT_SECRET", "TITAN_CENTRAL_SERVICE_CLIENT_SECRET"], env),
    audience: requireEnvOneOf(["TITAN_SERVICE_RESOURCE", "TITAN_CENTRAL_PRODUCT_AUDIENCE"], env),
  };
}
