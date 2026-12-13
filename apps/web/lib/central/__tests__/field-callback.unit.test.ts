import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { completeFieldSignIn } from "../field-callback";
import { sealLoginTransaction } from "../login-state";
import type { LinkedMembership } from "../field-sign-in";
import { SORTED_ENV, fakeFetch, jsonResponse } from "./fakes";
import { HANDBACK_ENV } from "./handback-fakes";

const NOW = 1_794_240_000;
const ISSUER = SORTED_ENV.TITAN_OIDC_ISSUER;
const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/auth`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
  end_session_endpoint: `${ISSUER}/session/end`,
};
const ORG_A = "0b5e3c1e-1111-4a4a-8a8a-000000000001";
const ORG_B = "0b5e3c1e-2222-4a4a-8a8a-000000000002";
const ORG_C = "0b5e3c1e-3333-4a4a-8a8a-000000000003";
const SUBJECT = "logto_subject_0001";
const ACCESS_TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ1cm46dGl0YW4tY2VudHJhbDphcHA6c29ydGVkIn0.c2ln";

function link(organisationId: string): LinkedMembership {
  return {
    organisationId,
    accountId: "9c1d2e3f-0000-4000-8000-00000000000a",
    userId: "9c1d2e3f-0000-4000-8000-00000000000b",
    role: "admin",
    revision: 1,
    centralSessionGeneration: 0,
  };
}

async function setup(opts: { access?: Record<string, { status: number; body: unknown }> } = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const idToken = await new SignJWT({ nonce: "nonce-1" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(SORTED_ENV.TITAN_OIDC_CLIENT_ID)
    .setSubject(SUBJECT)
    .setIssuedAt(NOW)
    .setExpirationTime(NOW + 300)
    .sign(privateKey);
  const { fn, calls } = fakeFetch((url) => {
    if (url === `${ISSUER}/.well-known/openid-configuration`) return jsonResponse(DISCOVERY);
    if (url === DISCOVERY.token_endpoint) {
      return jsonResponse({ id_token: idToken, access_token: ACCESS_TOKEN, token_type: "Bearer" });
    }
    const u = new URL(url);
    if (u.origin === SORTED_ENV.TITAN_CENTRAL_ORIGIN && u.pathname === "/v1/access/check") {
      const answer = opts.access?.[u.searchParams.get("organisation_id") ?? ""] ?? { status: 403, body: { allowed: false, role: null, reason: "membership_missing" } };
      return jsonResponse(answer.body, answer.status);
    }
    return new Response("unexpected", { status: 599 });
  });
  const cookie = sealLoginTransaction({ state: "state-1", nonce: "nonce-1", verifier: "verifier-1", iat: NOW });
  return { fetch: fn, calls, jwks, cookie };
}

const ALLOW = { status: 200, body: { allowed: true, role: "owner", reason: "allowed" } };
const DENY = { status: 403, body: { allowed: false, role: null, reason: "feature_denied" } };

describe("completeFieldSignIn", () => {
  const prevKey = process.env.APP_ENCRYPTION_KEY;
  beforeEach(() => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  });
  afterEach(() => {
    process.env.APP_ENCRYPTION_KEY = prevKey;
  });

  async function run(
    s: Awaited<ReturnType<typeof setup>>,
    memberships: LinkedMembership[],
    input: Partial<{ code: string | null; state: string | null; error: string | null; loginCookie: string | undefined }> = {},
    env: Record<string, string | undefined> = SORTED_ENV,
  ) {
    const listed: string[] = [];
    const result = await completeFieldSignIn(
      { code: "code-1", state: "state-1", error: null, loginCookie: s.cookie, ...input },
      {
        env,
        fetch: s.fetch,
        now: () => NOW + 5,
        jwks: () => s.jwks,
        listMemberships: async (subject) => {
          listed.push(subject);
          return memberships;
        },
      },
    );
    return { result, listed };
  }

  it("signs in to the one company Central allows, after checking session:open with the person's token", async () => {
    const s = await setup({ access: { [ORG_A]: ALLOW } });
    const { result, listed } = await run(s, [link(ORG_A)]);
    expect(result).toEqual({
      kind: "signed_in",
      subject: SUBJECT,
      company: { organisationId: ORG_A, accountId: link(ORG_A).accountId, userId: link(ORG_A).userId, role: "admin", revision: 1, centralSessionGeneration: 0 },
    });
    expect(listed).toEqual([SUBJECT]);

    const token = s.calls.find((c) => c.url === DISCOVERY.token_endpoint);
    const body = new URLSearchParams(String(token?.init?.body));
    expect(body.get("resource")).toBe("urn:titan-central:app:sorted");
    expect(body.get("redirect_uri")).toBe("https://sorted.test/auth/titan/field/callback");
    expect(body.get("code_verifier")).toBe("verifier-1");
    expect(body.has("client_secret")).toBe(false);
    expect(String((token?.init?.headers as Record<string, string>).authorization)).toMatch(/^Basic /);

    const check = s.calls.find((c) => c.url.includes("/v1/access/check"));
    const url = new URL(check!.url);
    expect(url.searchParams.get("application")).toBe("field");
    expect(url.searchParams.get("action")).toBe("session:open");
    expect(url.searchParams.get("organisation_id")).toBe(ORG_A);
    expect((check?.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
  });

  it("sends a person Central allows in several companies to Central's company list", async () => {
    const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_B]: ALLOW } });
    const { result } = await run(s, [link(ORG_A), link(ORG_B)]);
    expect(result).toEqual({ kind: "choose_in_central", location: "https://central.test/auth/central/start" });
  });

  it("refuses when Central's plan or membership answer is no", async () => {
    const s = await setup({ access: { [ORG_A]: DENY } });
    const { result } = await run(s, [link(ORG_A)]);
    expect(result).toEqual({ kind: "refused", code: "central_access_denied" });
  });

  it("refuses a sign-in with no linked Sorted account", async () => {
    const s = await setup();
    const { result } = await run(s, []);
    expect(result).toEqual({ kind: "refused", code: "account_link_required" });
  });

  it("refuses without an access token for Sorted's resource", async () => {
    const s = await setup({ access: { [ORG_A]: ALLOW } });
    // A token answer with an ID token but no access token: Central could not be asked.
    const idOnly = await setup({ access: { [ORG_A]: ALLOW } });
    const tokenCall = async (url: string, init?: RequestInit) => {
      if (url === DISCOVERY.token_endpoint) {
        const full = (await (await idOnly.fetch(url, init)).json()) as { id_token: string };
        return jsonResponse({ id_token: full.id_token });
      }
      return idOnly.fetch(url, init);
    };
    const { result } = await run({ ...idOnly, fetch: tokenCall }, [link(ORG_A)]);
    expect(result).toEqual({ kind: "refused", code: "central_unavailable" });
    expect(idOnly.calls.some((c) => c.url.includes("/v1/access/check"))).toBe(false);
    expect(s.calls).toHaveLength(0);
  });

  it("refuses a returned state that does not match, before any network call", async () => {
    const s = await setup({ access: { [ORG_A]: ALLOW } });
    const { result, listed } = await run(s, [link(ORG_A)], { state: "state-2" });
    expect(result).toEqual({ kind: "refused", code: "central_sign_in" });
    expect(s.calls).toHaveLength(0);
    expect(listed).toEqual([]);
  });

  it("refuses an error answer from Logto and a missing login transaction", async () => {
    const s = await setup({ access: { [ORG_A]: ALLOW } });
    expect((await run(s, [link(ORG_A)], { error: "access_denied" })).result).toEqual({ kind: "refused", code: "central_sign_in" });
    expect((await run(s, [link(ORG_A)], { loginCookie: undefined })).result).toEqual({ kind: "refused", code: "central_sign_in" });
  });

  it("does nothing while switched off, and names a missing setting", async () => {
    const s = await setup();
    expect((await run(s, [], {}, { ...SORTED_ENV, TITAN_SORTED_CENTRAL_ENABLED: "false" })).result).toEqual({ kind: "disabled" });
    expect((await run(s, [], {}, { ...SORTED_ENV, TITAN_OIDC_CLIENT_ID: undefined })).result)
      .toEqual({ kind: "refused", code: "central_unavailable", variable: "TITAN_OIDC_CLIENT_ID" });
    expect(s.calls).toHaveLength(0);
  });

  describe("company chosen on Central's list", () => {
    const chosenCookie = (company: { sub: string; organisationId: string }) =>
      sealLoginTransaction({ state: "state-1", nonce: "nonce-1", verifier: "verifier-1", iat: NOW, company });
    const checked = (s: Awaited<ReturnType<typeof setup>>) =>
      s.calls.filter((c) => c.url.includes("/v1/access/check")).map((c) => new URL(c.url).searchParams.get("organisation_id"));

    it("opens the chosen linked company after Central's access check for it alone", async () => {
      // The link is stored in capitals; Central's token carries lower case.
      const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_B.toUpperCase()]: ALLOW } });
      const { result } = await run(s, [link(ORG_A), link(ORG_B.toUpperCase())],
        { loginCookie: chosenCookie({ sub: SUBJECT, organisationId: ORG_B }) }, HANDBACK_ENV);
      expect(result).toMatchObject({ kind: "signed_in", subject: SUBJECT, company: { organisationId: ORG_B.toUpperCase() } });
      expect(checked(s)).toEqual([ORG_B.toUpperCase()]);
    });

    it("still refuses the chosen company when Central's access check says no", async () => {
      const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_B]: DENY } });
      const { result } = await run(s, [link(ORG_A), link(ORG_B)],
        { loginCookie: chosenCookie({ sub: SUBJECT, organisationId: ORG_B }) }, HANDBACK_ENV);
      expect(result).toEqual({ kind: "refused", code: "central_access_denied" });
      expect(checked(s)).toEqual([ORG_B]);
    });

    it("ignores a choice made for another person and goes on as before, to the plain list", async () => {
      const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_B]: ALLOW } });
      const logged: string[] = [];
      const result = await completeFieldSignIn(
        { code: "code-1", state: "state-1", error: null, loginCookie: chosenCookie({ sub: "someone_else", organisationId: ORG_B }) },
        { env: HANDBACK_ENV, fetch: s.fetch, now: () => NOW + 5, jwks: () => s.jwks,
          listMemberships: async () => [link(ORG_A), link(ORG_B)],
          log: (event, fields) => logged.push(`${event}:${fields?.reason ?? ""}`) },
      );
      expect(result).toEqual({ kind: "choose_in_central", location: "https://central.test/auth/central/start" });
      expect(logged).toContain("central company choice ignored:subject_mismatch");
    });

    it("ignores a company the person is not linked to in Sorted", async () => {
      const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_C]: ALLOW } });
      const one = await run(s, [link(ORG_A)], { loginCookie: chosenCookie({ sub: SUBJECT, organisationId: ORG_C }) }, HANDBACK_ENV);
      expect(one.result).toMatchObject({ kind: "signed_in", company: { organisationId: ORG_A } });
      expect(checked(s)).toEqual([ORG_A]);
    });

    it("with the hand-back on, sends a person with several companies to the list with Sorted's return address and a fresh state", async () => {
      const s = await setup({ access: { [ORG_A]: ALLOW, [ORG_B]: ALLOW } });
      const { result } = await run(s, [link(ORG_A), link(ORG_B)], {}, HANDBACK_ENV);
      expect(result.kind).toBe("choose_in_central");
      if (result.kind !== "choose_in_central") return;
      const url = new URL(result.location);
      expect(url.origin + url.pathname).toBe("https://central.test/auth/central/start");
      expect([...url.searchParams.keys()]).toEqual(["return_to", "state"]);
      expect(url.searchParams.get("return_to")).toBe("https://sorted.test/auth/titan/field/start");
      expect(url.searchParams.get("state")).toBe(result.handbackState);
      expect(result.handbackState).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    });

    it("refuses sign-in when the hand-back secret is malformed, naming the variable", async () => {
      const s = await setup();
      const { result } = await run(s, [], {}, { ...HANDBACK_ENV, TITAN_CENTRAL_HANDBACK_SECRET: "nope" });
      expect(result).toEqual({ kind: "refused", code: "central_unavailable", variable: "TITAN_CENTRAL_HANDBACK_SECRET" });
      expect(s.calls).toHaveLength(0);
    });
  });
});
