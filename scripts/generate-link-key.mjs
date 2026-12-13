#!/usr/bin/env node
/**
 * Generates Sorted's Ed25519 key for Titan Central account-link assertions
 * (Central docs/LINKING.md, "Onboard a product key"; issue #37).
 *
 * Usage: node scripts/generate-link-key.mjs [kid]
 *   kid defaults to sorted-YYYY-MM (today, UTC).
 *
 * Prints JSON with two parts. `sortedSecrets` holds the private key: put those
 * values in Sorted's secret store, never in the repo or a chat. `centralKeyEntry`
 * holds only the public key: send it to the Central operator for the `sorted`
 * key set in TITAN_LINK_KEYS_FILE. Sign with the new kid only after Central has
 * restarted with it.
 */
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";

const KID = /^[A-Za-z0-9._-]{1,64}$/;

export function generateLinkKey({ kid, now = new Date() } = {}) {
  const keyId = kid ?? `sorted-${now.toISOString().slice(0, 7)}`;
  if (!KID.test(keyId)) throw new Error("kid must be 1 to 64 letters, digits, dots, underscores or hyphens");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicJwk = publicKey.export({ format: "jwk" });
  const privateJwk = privateKey.export({ format: "jwk" });
  return {
    sortedSecrets: {
      TITAN_LINK_KEY_ID: keyId,
      TITAN_LINK_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      TITAN_LINK_SIGNING_KID: keyId,
      TITAN_LINK_SIGNING_JWK: JSON.stringify({ kty: "OKP", crv: "Ed25519", x: privateJwk.x, d: privateJwk.d }),
    },
    centralKeyEntry: {
      kid: keyId,
      alg: "EdDSA",
      jwk: { kty: "OKP", crv: "Ed25519", x: publicJwk.x },
      notBefore: now.toISOString(),
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(generateLinkKey({ kid: process.argv[2] }), null, 2)}\n`);
}
