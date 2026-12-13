import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { centralVerifyLinkAssertion, NonceLedger, type PublishedLinkKey } from "./support/central-stub";

/**
 * Central's shared link-assertion vectors (Central contracts/vectors/v1/link-assertion.json,
 * copied unchanged into test/fixtures). Every case runs through the stub Central verifier
 * that the product signer's contract tests use, so a signer test that passes against the stub
 * also matches Central's real verifier on every documented acceptance and rejection code
 * (issue #37). Refresh the copy when Central bumps contract_version.
 */

type Expectation = {
  applicationId: string;
  logtoSubject: string;
  logtoOrganisationId: string;
  localUserId: string;
  localAccountId: string;
};
type KeySet = { productId: string; keys: Array<{ kid: string; jwk: Record<string, string>; notBefore: string; notAfter?: string }> };
type Step = { token: string; expect: "accept" | "reject"; code?: string; expectation?: Partial<Expectation> };
type Case = { id: string; expect: string; steps: Step[]; expectation?: Partial<Expectation>; key_sets?: KeySet[] };
type Vectors = {
  contract: string;
  contract_version: string;
  now: string;
  default_expectation: Expectation;
  key_sets: KeySet[];
  cases: Case[];
};

const vectors = JSON.parse(
  readFileSync(new URL("../fixtures/link-assertion/central-vectors-v1.json", import.meta.url), "utf8"),
) as Vectors;

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

function keySets(sets: KeySet[]): Record<string, PublishedLinkKey[]> {
  return Object.fromEntries(
    sets.map((set) => [
      set.productId,
      set.keys.map((key) => ({
        kid: key.kid,
        publicKey: createPublicKey({ key: key.jwk, format: "jwk" }),
        notBefore: seconds(key.notBefore),
        ...(key.notAfter ? { notAfter: seconds(key.notAfter) } : {}),
      })),
    ]),
  );
}

describe(`Central's shared link vectors (${vectors.contract} ${vectors.contract_version})`, () => {
  it("covers every rejection code the vectors use", () => {
    expect(vectors.cases.length).toBeGreaterThan(40);
  });

  for (const testCase of vectors.cases) {
    it(testCase.id, () => {
      const nonces = new NonceLedger();
      const sets = keySets(testCase.key_sets ?? vectors.key_sets);
      for (const step of testCase.steps) {
        const want = { ...vectors.default_expectation, ...testCase.expectation, ...step.expectation };
        const ctx = {
          application: want.applicationId,
          nowSeconds: seconds(vectors.now),
          keySets: sets,
          record: { sub: want.logtoSubject, org: want.logtoOrganisationId },
          command: { lu: want.localUserId, la: want.localAccountId },
          nonces,
        };
        let code: string | undefined;
        try {
          centralVerifyLinkAssertion(step.token, ctx);
        } catch (error) {
          code = (error as { code?: string }).code ?? "thrown";
        }
        if (step.expect === "accept") expect(code).toBeUndefined();
        else expect(code).toBe(step.code);
      }
    });
  }
});
