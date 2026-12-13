import { describe, it, expect } from "vitest";
import { CentralConfigError } from "../config";
import {
  centralCompanyListUrl,
  decideCompany,
  endSessionUrl,
  readFieldSignInConfig,
  toOidcConfig,
  type CentralAnswer,
  type LinkedMembership,
} from "../field-sign-in";
import { SORTED_ENV } from "./fakes";


function variableOf(fn: () => unknown): string | null {
  try {
    fn();
  } catch (e) {
    if (e instanceof CentralConfigError) return e.variable;
    throw e;
  }
  return null;
}

describe("readFieldSignInConfig (names from Central's sorted.env)", () => {
  it("reads every sign-in value the provisioning tool writes", () => {
    const config = readFieldSignInConfig(SORTED_ENV);
    expect(config).toEqual({
      centralOrigin: "https://central.test",
      issuer: "https://auth.central.test/oidc",
      jwksUri: "https://auth.central.test/oidc/jwks",
      clientId: "sorted-client-id",
      clientSecret: "sorted-client-secret-value",
      redirectUri: "https://sorted.test/auth/titan/field/callback",
      postLogoutRedirectUri: "https://sorted.test/",
      resource: "urn:titan-central:app:sorted",
      scopes: "openid profile email",
    });
    expect(toOidcConfig(config)).toMatchObject({
      origin: "https://auth.central.test",
      audience: "urn:titan-central:app:sorted",
      scope: "openid profile email",
    });
  });

  it("names the missing variable and never echoes a value", () => {
    for (const name of [
      "TITAN_CENTRAL_ORIGIN", "TITAN_OIDC_ISSUER", "TITAN_OIDC_CLIENT_ID", "TITAN_OIDC_CLIENT_SECRET",
      "TITAN_OIDC_REDIRECT_URI", "TITAN_OIDC_POST_LOGOUT_REDIRECT_URI", "TITAN_OIDC_RESOURCE",
    ]) {
      expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, [name]: undefined }))).toBe(name);
    }
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_CLIENT_SECRET: "REPLACE_ME" }))).toBe("TITAN_OIDC_CLIENT_SECRET");
    try {
      readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_ISSUER: "http://value-that-must-not-echo.test/oidc" });
    } catch (e) {
      expect((e as Error).message).not.toContain("value-that-must-not-echo");
    }
  });

  it("accepts only the callback path registered for Sorted in Logto", () => {
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_REDIRECT_URI: "https://sorted.test/auth/titan/callback" })))
      .toBe("TITAN_OIDC_REDIRECT_URI");
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_REDIRECT_URI: "http://sorted.test/auth/titan/field/callback" })))
      .toBe("TITAN_OIDC_REDIRECT_URI");
  });

  it("keeps the post-logout address on Sorted's own origin", () => {
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_POST_LOGOUT_REDIRECT_URI: "https://other.test/" })))
      .toBe("TITAN_OIDC_POST_LOGOUT_REDIRECT_URI");
  });

  it("keeps the key set on the issuer origin, and lets discovery supply it when unset", () => {
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_JWKS_URI: "https://other.test/jwks" }))).toBe("TITAN_OIDC_JWKS_URI");
    expect(readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_JWKS_URI: undefined }).jwksUri).toBeNull();
  });

  it("defaults the scopes and requires openid", () => {
    expect(readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_SCOPES: undefined }).scopes).toBe("openid profile email");
    expect(variableOf(() => readFieldSignInConfig({ ...SORTED_ENV, TITAN_OIDC_SCOPES: "profile email" }))).toBe("TITAN_OIDC_SCOPES");
  });
});

describe("Central addresses", () => {
  const config = readFieldSignInConfig(SORTED_ENV);

  it("sends a person with several companies to Central's sign-in and company list", () => {
    expect(centralCompanyListUrl(config)).toBe("https://central.test/auth/central/start");
  });

  it("signs out at Logto with Sorted's client id and registered post-logout address", () => {
    const url = new URL(endSessionUrl(config));
    expect(url.origin + url.pathname).toBe("https://auth.central.test/oidc/session/end");
    expect(url.searchParams.get("client_id")).toBe("sorted-client-id");
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe("https://sorted.test/");
    expect(url.toString()).not.toContain("secret");
  });
});

const ORG_A = "0b5e3c1e-1111-4a4a-8a8a-000000000001";
const ORG_B = "0b5e3c1e-2222-4a4a-8a8a-000000000002";
const ACCOUNT = "9c1d2e3f-0000-4000-8000-00000000000a";
const USER = "9c1d2e3f-0000-4000-8000-00000000000b";

function link(organisationId: string, extra: Partial<LinkedMembership> = {}): LinkedMembership {
  return { organisationId, accountId: ACCOUNT, userId: USER, role: "owner", revision: 3, centralSessionGeneration: 2, ...extra };
}

function answers(map: Record<string, CentralAnswer>) {
  const asked: string[] = [];
  const check = async (organisationId: string) => {
    asked.push(organisationId);
    return map[organisationId] ?? { allowed: false, reason: "membership_missing" };
  };
  return { asked, check };
}

const ALLOW: CentralAnswer = { allowed: true, reason: "allowed" };
const DENY: CentralAnswer = { allowed: false, reason: "feature_denied" };

describe("decideCompany", () => {
  it("opens the one company Central allows, with the stored revision and generation", async () => {
    const { check, asked } = answers({ [ORG_A]: ALLOW });
    await expect(decideCompany([link(ORG_A)], check)).resolves.toEqual({
      kind: "single",
      company: { organisationId: ORG_A, accountId: ACCOUNT, userId: USER, role: "owner", revision: 3, centralSessionGeneration: 2 },
    });
    expect(asked).toEqual([ORG_A]);
  });

  it("sends the person to Central's list when Central allows more than one company", async () => {
    const { check } = answers({ [ORG_A]: ALLOW, [ORG_B]: ALLOW });
    await expect(decideCompany([link(ORG_A), link(ORG_B)], check)).resolves.toEqual({ kind: "choose_in_central" });
  });

  it("opens the only company Central allows when the person has several links", async () => {
    const { check } = answers({ [ORG_A]: DENY, [ORG_B]: ALLOW });
    await expect(decideCompany([link(ORG_A), link(ORG_B)], check)).resolves.toMatchObject({ kind: "single", company: { organisationId: ORG_B } });
  });

  it("honours Central's plan answer: no allowed company, no session", async () => {
    const { check } = answers({ [ORG_A]: DENY });
    await expect(decideCompany([link(ORG_A)], check)).resolves.toEqual({ kind: "refused", code: "central_access_denied" });
  });

  it("asks for a new sign-in when Central does not accept the token", async () => {
    const { check } = answers({ [ORG_A]: { allowed: false, reason: "unauthenticated" } });
    await expect(decideCompany([link(ORG_A)], check)).resolves.toEqual({ kind: "refused", code: "central_sign_in_again" });
  });

  it("fails closed when Central cannot decide for any company", async () => {
    for (const reason of ["http_503", "http_429", "network_error", "malformed_response", "token_unavailable"]) {
      const { check } = answers({ [ORG_A]: ALLOW, [ORG_B]: { allowed: false, reason } });
      await expect(decideCompany([link(ORG_A), link(ORG_B)], check)).resolves.toEqual({ kind: "refused", code: "central_unavailable" });
    }
    const throwing = async () => { throw new Error("boom"); };
    await expect(decideCompany([link(ORG_A)], throwing)).resolves.toEqual({ kind: "refused", code: "central_unavailable" });
  });

  it("needs a linked account, and ignores links Central could not check", async () => {
    const { check, asked } = answers({});
    await expect(decideCompany([], check)).resolves.toEqual({ kind: "refused", code: "account_link_required" });
    await expect(decideCompany([
      link("not-a-company-uuid"),
      link(ORG_A, { role: "superuser" }),
      link(ORG_A, { revision: 0 }),
      link(ORG_A, { accountId: "x" }),
    ], check)).resolves.toEqual({ kind: "refused", code: "account_link_required" });
    expect(asked).toEqual([]);
  });

  it("checks a company only once", async () => {
    const { check, asked } = answers({ [ORG_A]: ALLOW });
    await decideCompany([link(ORG_A), link(ORG_A.toUpperCase())], check);
    expect(asked).toEqual([ORG_A]);
  });
});
