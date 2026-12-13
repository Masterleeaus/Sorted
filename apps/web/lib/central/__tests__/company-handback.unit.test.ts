import { describe, it, expect } from "vitest";
import { CentralConfigError } from "../config";
import {
  HANDBACK_PARAM,
  acceptCompanyHandback,
  newHandbackState,
  readHandbackSettings,
  verifyCompanyChoice,
  type HandbackSettings,
} from "../company-handback";
import { readFieldSignInConfig } from "../field-sign-in";
import { HANDBACK_ENV, HANDBACK_SECRET, NOW, signCompanyChoice } from "./handback-fakes";

const CONFIG = readFieldSignInConfig(HANDBACK_ENV);
const SETTINGS = readHandbackSettings(HANDBACK_ENV, CONFIG) as HandbackSettings;
const STATE = "state-nonce-0123456789abcdef";
const ORG = "0B5E3C1E-1111-4A4A-8A8A-000000000001";

function verify(token: string, ...state: [string | undefined] | []) {
  return verifyCompanyChoice(token, { settings: SETTINGS, state: state.length ? state[0] : STATE, now: NOW });
}

function variableOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof CentralConfigError) return error.variable;
    throw error;
  }
  return undefined;
}

describe("hand-back settings", () => {
  it("is off while TITAN_CENTRAL_HANDBACK_SECRET is empty", () => {
    expect(readHandbackSettings({ ...HANDBACK_ENV, TITAN_CENTRAL_HANDBACK_SECRET: "" }, CONFIG)).toBeNull();
    expect(readHandbackSettings({ ...HANDBACK_ENV, TITAN_CENTRAL_HANDBACK_SECRET: undefined }, CONFIG)).toBeNull();
  });

  it("returns to Sorted's start route on the callback's origin and expects Central's origin as issuer", () => {
    expect(SETTINGS.returnTo).toBe("https://sorted.test/auth/titan/field/start");
    expect(SETTINGS.issuer).toBe("https://central.test");
    expect(SETTINGS.key).toEqual(Buffer.from(HANDBACK_SECRET, "hex"));
  });

  it("names a malformed secret or a wrong product id, never the value", () => {
    expect(variableOf(() => readHandbackSettings({ ...HANDBACK_ENV, TITAN_CENTRAL_HANDBACK_SECRET: "abc" }, CONFIG)))
      .toBe("TITAN_CENTRAL_HANDBACK_SECRET");
    expect(variableOf(() => readHandbackSettings({ ...HANDBACK_ENV, TITAN_CENTRAL_HANDBACK_SECRET: HANDBACK_SECRET.toUpperCase() }, CONFIG)))
      .toBe("TITAN_CENTRAL_HANDBACK_SECRET");
    expect(variableOf(() => readHandbackSettings({ ...HANDBACK_ENV, TITAN_PRODUCT_ID: "field" }, CONFIG))).toBe("TITAN_PRODUCT_ID");
    expect(readHandbackSettings({ ...HANDBACK_ENV, TITAN_PRODUCT_ID: undefined }, CONFIG)).not.toBeNull();
  });

  it("makes states Central accepts", () => {
    const a = newHandbackState();
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(newHandbackState()).not.toBe(a);
  });
});

describe("verifyCompanyChoice", () => {
  const good = () => signCompanyChoice({ state: STATE, organisationId: ORG });

  it("accepts Central's token and keeps only the subject and the company (lower case)", () => {
    expect(verify(good())).toEqual({ sub: "logto_subject_0001", organisationId: ORG.toLowerCase() });
  });

  it("refuses a bad signature, including another spelling of the same bytes", () => {
    const token = good();
    const [h, p, s] = token.split(".");
    const flipped = s.slice(0, 10) + (s[10] === "A" ? "B" : "A") + s.slice(11);
    expect(verify(`${h}.${p}.${flipped}`)).toBeNull();
    // The last character of a 32-byte signature carries two unused bits; only Central's spelling is accepted.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const sameBytes = s.slice(0, -1) + alphabet[alphabet.indexOf(s.at(-1)!) ^ 1];
    expect(Buffer.from(sameBytes, "base64url")).toEqual(Buffer.from(s, "base64url"));
    expect(verify(`${h}.${p}.${sameBytes}`)).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, secret: "f".repeat(64) }))).toBeNull();
    const forged = Buffer.from(JSON.stringify({ iss: "https://central.test", aud: "sorted", purpose: "company_choice" })).toString("base64url");
    expect(verify(`${h}.${forged}.${s}`)).toBeNull();
  });

  it("refuses alg other than HS256 even with a valid HMAC", () => {
    expect(verify(signCompanyChoice({ state: STATE, header: { alg: "none", typ: "JWT" } }))).toBeNull();
  });

  it("refuses the wrong audience, issuer or purpose", () => {
    expect(verify(signCompanyChoice({ state: STATE, claims: { aud: "scheduled" } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { aud: ["sorted"] } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { iss: "https://other.test" } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { iss: "https://central.test/" } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { purpose: "sign_in" } }))).toBeNull();
  });

  it("refuses an expired token and one issued too far ahead", () => {
    expect(verify(signCompanyChoice({ state: STATE, now: NOW - 300 }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, now: NOW - 299 }))).not.toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, now: NOW + 61 }))).toBeNull();
  });

  it("refuses the wrong state, a token without state, and a missing or malformed cookie", () => {
    expect(verify(good(), "another-state-0123456789")).toBeNull();
    expect(verify(signCompanyChoice({}))).toBeNull();
    expect(verify(signCompanyChoice({}), undefined)).toBeNull();
    expect(verify(good(), undefined)).toBeNull();
    expect(verify(good(), "short")).toBeNull();
  });

  it("refuses a malformed subject or company", () => {
    expect(verify(signCompanyChoice({ state: STATE, claims: { organisation_id: "not-a-uuid" } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { sub: "" } }))).toBeNull();
    expect(verify(signCompanyChoice({ state: STATE, claims: { sub: 42 } }))).toBeNull();
  });

  it("refuses something that is not a compact token", () => {
    expect(verify("")).toBeNull();
    expect(verify("a.b")).toBeNull();
    expect(verify(`${good()}.x`)).toBeNull();
    expect(verify("x".repeat(5000))).toBeNull();
  });
});

describe("acceptCompanyHandback", () => {
  const params = (...tokens: string[]) => {
    const p = new URLSearchParams();
    for (const t of tokens) p.append(HANDBACK_PARAM, t);
    return p;
  };

  it("reports nothing when no token arrived", () => {
    expect(acceptCompanyHandback(new URLSearchParams(), STATE, SETTINGS, NOW)).toEqual({ present: false, company: null });
  });

  it("accepts one valid token", () => {
    const result = acceptCompanyHandback(params(signCompanyChoice({ state: STATE })), STATE, SETTINGS, NOW);
    expect(result.present).toBe(true);
    expect(result.company?.sub).toBe("logto_subject_0001");
  });

  it("ignores a token while the hand-back is off, and a repeated parameter", () => {
    const token = signCompanyChoice({ state: STATE });
    expect(acceptCompanyHandback(params(token), STATE, null, NOW)).toEqual({ present: true, company: null });
    expect(acceptCompanyHandback(params(token, token), STATE, SETTINGS, NOW)).toEqual({ present: true, company: null });
  });
});
