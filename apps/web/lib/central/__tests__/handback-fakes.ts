/**
 * Test fakes only. A signer that follows Central's reference `signCompanyChoice`
 * (Central apps/control-api/src/company-handback.mjs), with knobs to break one claim.
 * The secret is a fixed test value, not a real key.
 */
import { createHmac } from "node:crypto";
import { SORTED_ENV } from "./fakes";

export const NOW = 1_794_240_000;
export const HANDBACK_SECRET = "0123456789abcdef".repeat(4);
export const HANDBACK_ENV = {
  ...SORTED_ENV,
  TITAN_PRODUCT_ID: "sorted",
  TITAN_CENTRAL_HANDBACK_SECRET: HANDBACK_SECRET,
} as Record<string, string | undefined>;

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signCompanyChoice(opts: {
  state?: string;
  organisationId?: string;
  subject?: string;
  secret?: string;
  /** Seconds since epoch of issue. */
  now?: number;
  header?: Record<string, unknown>;
  claims?: Record<string, unknown>;
}): string {
  const iat = opts.now ?? NOW;
  const payload = {
    iss: SORTED_ENV.TITAN_CENTRAL_ORIGIN,
    aud: "sorted",
    sub: opts.subject ?? "logto_subject_0001",
    organisation_id: (opts.organisationId ?? "0b5e3c1e-1111-4a4a-8a8a-000000000001").toLowerCase(),
    purpose: "company_choice",
    iat,
    exp: iat + 300,
    jti: "test-jti",
    ...(opts.state ? { state: opts.state } : {}),
    ...opts.claims,
  };
  const input = `${b64(opts.header ?? { alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
  const sig = createHmac("sha256", Buffer.from(opts.secret ?? HANDBACK_SECRET, "hex")).update(input).digest("base64url");
  return `${input}.${sig}`;
}
