/** Test fakes only. Hosts use the reserved .test TLD and nothing here touches the network. */
import type { CentralOidcConfig } from "../config";
import type { OidcDiscovery } from "../oidc";

export const ORIGIN = "https://central.test";

export const DISCOVERY: OidcDiscovery = {
  issuer: `${ORIGIN}/oidc`,
  authorization_endpoint: `${ORIGIN}/oidc/auth`,
  token_endpoint: `${ORIGIN}/oidc/token`,
  jwks_uri: `${ORIGIN}/oidc/jwks`,
};

export const OIDC_CONFIG: CentralOidcConfig = {
  origin: ORIGIN,
  audience: "urn:test:sorted-app",
  clientId: "test-client-id",
  clientSecret: "test-client-secret-value",
  redirectUri: "https://sorted.test/auth/titan/callback",
};

interface RecordedCall {
  readonly url: string;
  readonly init?: RequestInit;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fn = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { fn, calls };
}

/** The names and shapes Central's tools/logto-provision writes into sorted.env (values are fakes). */
export const SORTED_ENV = {
  TITAN_SORTED_CENTRAL_ENABLED: "true",
  TITAN_CENTRAL_ORIGIN: "https://central.test",
  TITAN_OIDC_ISSUER: "https://auth.central.test/oidc",
  TITAN_OIDC_JWKS_URI: "https://auth.central.test/oidc/jwks",
  TITAN_OIDC_CLIENT_ID: "sorted-client-id",
  TITAN_OIDC_CLIENT_SECRET: "sorted-client-secret-value",
  TITAN_OIDC_REDIRECT_URI: "https://sorted.test/auth/titan/field/callback",
  TITAN_OIDC_POST_LOGOUT_REDIRECT_URI: "https://sorted.test/",
  TITAN_OIDC_RESOURCE: "urn:titan-central:app:sorted",
  TITAN_OIDC_SCOPES: "openid profile email",
  TITAN_SERVICE_TOKEN_URL: "https://auth.central.test/oidc/token",
  TITAN_SERVICE_CLIENT_ID: "sorted-service-id",
  TITAN_SERVICE_CLIENT_SECRET: "sorted-service-secret",
  TITAN_SERVICE_RESOURCE: "urn:titan-central:product:sorted",
} as const;
