import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { generateLinkKey } from "./generate-link-key.mjs";

test("the public entry for Central carries only kty, crv and x, and matches the private key", () => {
  const { sortedSecrets, centralKeyEntry } = generateLinkKey({ kid: "sorted-test-01", now: new Date("2026-12-13T00:00:00Z") });
  assert.deepEqual(Object.keys(centralKeyEntry.jwk).sort(), ["crv", "kty", "x"]);
  assert.equal(centralKeyEntry.alg, "EdDSA");
  assert.equal(centralKeyEntry.notBefore, "2026-12-13T00:00:00.000Z");
  assert.equal(Buffer.from(centralKeyEntry.jwk.x, "base64url").length, 32);
  const fromPem = createPrivateKey(sortedSecrets.TITAN_LINK_PRIVATE_KEY);
  const fromJwk = createPrivateKey({ key: JSON.parse(sortedSecrets.TITAN_LINK_SIGNING_JWK), format: "jwk" });
  const pub = createPublicKey({ key: centralKeyEntry.jwk, format: "jwk" });
  for (const key of [fromPem, fromJwk]) {
    assert.ok(verify(null, Buffer.from("probe"), pub, sign(null, Buffer.from("probe"), key)));
  }
});

test("defaults the kid to sorted-YYYY-MM and refuses a malformed kid", () => {
  assert.equal(generateLinkKey({ now: new Date("2027-01-05T00:00:00Z") }).centralKeyEntry.kid, "sorted-2027-01");
  assert.throws(() => generateLinkKey({ kid: "bad kid" }));
});
