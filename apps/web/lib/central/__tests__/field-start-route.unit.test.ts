import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { GET } from "@/app/auth/titan/field/start/route";
import { HANDBACK_STATE_COOKIE } from "../company-handback";
import { LOGIN_STATE_COOKIE, openLoginTransaction } from "../login-state";
import { jsonResponse } from "./fakes";
import { HANDBACK_ENV, signCompanyChoice } from "./handback-fakes";

const START = "https://sorted.test/auth/titan/field/start";
const ISSUER = HANDBACK_ENV.TITAN_OIDC_ISSUER as string;
const STATE = "state-nonce-0123456789abcdef";
const ORG = "0b5e3c1e-2222-4a4a-8a8a-000000000002";

function request(url = START, cookie?: string): NextRequest {
  return new NextRequest(url, cookie ? { headers: { cookie } } : undefined);
}

describe("GET /auth/titan/field/start", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("TITAN_") || key.startsWith("CENTRAL_")) delete process.env[key];
    }
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it("answers 404 while TITAN_SORTED_CENTRAL_ENABLED is not \"true\"", async () => {
    const res = await GET(request());
    expect(res.status).toBe(404);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("answers 503 and names the first missing variable, never a value", async () => {
    process.env.TITAN_SORTED_CENTRAL_ENABLED = "true";
    const res = await GET(request());
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; variable: string } };
    expect(body.error).toEqual({ code: "central_not_configured", variable: "TITAN_CENTRAL_ORIGIN" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  describe("coming back from Central's company list", () => {
    const fetchCalls: string[] = [];
    beforeEach(() => {
      Object.assign(process.env, HANDBACK_ENV, { APP_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
      fetchCalls.length = 0;
      // Discovery only; no real network.
      vi.stubGlobal("fetch", async (url: string) => {
        fetchCalls.push(String(url));
        return jsonResponse({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/auth`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
        });
      });
    });

    const now = () => Math.floor(Date.now() / 1000);
    const withToken = (token: string) => `${START}?central_company=${encodeURIComponent(token)}`;
    const keptCompany = (res: Response & { cookies: NextResponseCookies }) => {
      const sealed = res.cookies.get(LOGIN_STATE_COOKIE)?.value;
      expect(sealed).toBeTruthy();
      return openLoginTransaction(sealed, now()).company;
    };
    type NextResponseCookies = { get(name: string): { value: string } | undefined };

    it("keeps a valid choice for this sign-in and clears the nonce cookie", async () => {
      const token = signCompanyChoice({ state: STATE, organisationId: ORG, now: now() });
      const res = await GET(request(withToken(token), `${HANDBACK_STATE_COOKIE}=${STATE}`));
      expect(res.status).toBe(303);
      expect(new URL(res.headers.get("location")!).origin).toBe("https://auth.central.test");
      expect(keptCompany(res)).toEqual({ sub: "logto_subject_0001", organisationId: ORG });
      expect(res.cookies.get(HANDBACK_STATE_COOKIE)?.value).toBe("");
      expect(fetchCalls).toEqual([`${ISSUER}/.well-known/openid-configuration`]);
    });

    it.each([
      ["a bad signature", () => signCompanyChoice({ state: STATE, now: now(), secret: "f".repeat(64) }), `${HANDBACK_STATE_COOKIE}=${STATE}`],
      ["the wrong audience", () => signCompanyChoice({ state: STATE, now: now(), claims: { aud: "lms" } }), `${HANDBACK_STATE_COOKIE}=${STATE}`],
      ["the wrong issuer", () => signCompanyChoice({ state: STATE, now: now(), claims: { iss: "https://other.test" } }), `${HANDBACK_STATE_COOKIE}=${STATE}`],
      ["the wrong purpose", () => signCompanyChoice({ state: STATE, now: now(), claims: { purpose: "x" } }), `${HANDBACK_STATE_COOKIE}=${STATE}`],
      ["an expired token", () => signCompanyChoice({ state: STATE, now: now() - 400 }), `${HANDBACK_STATE_COOKIE}=${STATE}`],
      ["the wrong state", () => signCompanyChoice({ state: STATE, now: now() }), `${HANDBACK_STATE_COOKIE}=other-state-0123456789abc`],
      ["a missing cookie", () => signCompanyChoice({ state: STATE, now: now() }), undefined],
    ])("ignores %s and starts sign-in as before", async (_name, token, cookie) => {
      const res = await GET(request(withToken(token()), cookie));
      expect(res.status).toBe(303);
      expect(keptCompany(res)).toBeUndefined();
      expect(res.cookies.get(HANDBACK_STATE_COOKIE)?.value).toBe("");
    });

    it("ignores the token while the hand-back is off", async () => {
      process.env.TITAN_CENTRAL_HANDBACK_SECRET = "";
      const token = signCompanyChoice({ state: STATE, now: now() });
      const res = await GET(request(withToken(token), `${HANDBACK_STATE_COOKIE}=${STATE}`));
      expect(res.status).toBe(303);
      expect(keptCompany(res)).toBeUndefined();
    });

    it("starts as before with no token and leaves the nonce cookie alone", async () => {
      const res = await GET(request(START, `${HANDBACK_STATE_COOKIE}=${STATE}`));
      expect(res.status).toBe(303);
      expect(keptCompany(res)).toBeUndefined();
      expect(res.cookies.get(HANDBACK_STATE_COOKIE)).toBeUndefined();
    });
  });
});
