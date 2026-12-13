/**
 * Link assertion signer for Sorted (Central account linking, issue #37).
 *
 * Contract: central/docs/LINKING.md ("The assertion", "Keys and rotation", "Operator configuration").
 * Sorted proves control of one local user and one local account for one Central identity and organisation
 * by signing a short-lived compact JWS with its Ed25519 private key. Central verifies it against the public
 * key it holds for product `sorted`. This module only signs. It never verifies, stores or transmits keys.
 *
 * Keys come from the environment only:
 *   TITAN_LINK_SIGNING_KID   the key ID placed in the JWS header (kid)
 *   TITAN_LINK_SIGNING_JWK   the private Ed25519 key as an OKP JWK (kty OKP, crv Ed25519, x, d)
 * Neither value is logged, and error messages never echo a key, a claim value or the environment.
 */
import { createPrivateKey, randomBytes, sign as signBytes, type KeyObject } from 'node:crypto';
import type { LinkNonceStore } from './link-nonce-store';

export const SORTED_PRODUCT_ID = 'sorted' as const;
export const LINK_ASSERTION_AUDIENCE = 'titan-central' as const;
export const LINK_ASSERTION_TYPE = 'titan-link+jwt' as const;
/** Central rejects exp - iat above this (LINKING.md, claim table). */
export const LINK_ASSERTION_MAX_LIFETIME_SECONDS = 300;
/** Default lifetime when the caller does not pick one. Well inside the 300 second ceiling. */
export const LINK_ASSERTION_DEFAULT_LIFETIME_SECONDS = 120;
/** 32 random bytes is 256 bits, above the 128 bit minimum. Encodes to 43 base64url characters. */
const NONCE_BYTES = 32;

const KID = /^[A-Za-z0-9._-]{1,64}$/;
/** Opaque identifier: starts alphanumeric, no '@' (email), no whitespace (display names). LINKING.md "The assertion". */
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const NONCE = /^[A-Za-z0-9_-]{22,128}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

export const LINK_SIGNING_KID_ENV = 'TITAN_LINK_SIGNING_KID';
export const LINK_SIGNING_JWK_ENV = 'TITAN_LINK_SIGNING_JWK';

/** The identifiers Central needs. All are immutable, opaque IDs issued by Sorted, never names or emails. */
export interface LinkAssertionInput {
  /** Central identity subject (Logto subject, usr_...) that Sorted received for this session. */
  sub: string;
  /** Logto organisation ID. */
  org: string;
  /** Sorted local user ID the link is for. Must equal the command's localUserId. */
  lu: string;
  /** Sorted local account ID the link is for. Must equal the command's localAccountId. */
  la: string;
}

export interface SignLinkAssertionOptions {
  /** Lifetime in seconds, integer 1 to 300. Default 120. */
  ttlSeconds?: number;
  /** Clock in milliseconds since epoch. Injected for tests. */
  nowMs?: number;
  /** Nonce source. Must be unpredictable and single use. Defaults to 32 random bytes. Injected for tests only. */
  nonce?: string;
}

export interface LinkSigningKey {
  /** Key ID written to the JWS header. */
  kid: string;
  /** Ed25519 private key. */
  privateKey: KeyObject;
}

export class LinkSigningError extends Error {
  constructor(readonly code: 'config_missing' | 'config_invalid' | 'input_invalid' | 'forbidden_claim' | 'nonce_reused') {
    super(`link assertion signing failed: ${code}`);
    this.name = 'LinkSigningError';
  }
}

export interface SignedLinkAssertion {
  token: string;
  kid: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}

const b64urlJson = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

function checkIdentifier(value: unknown): string {
  if (typeof value !== 'string' || !OPAQUE_ID.test(value)) throw new LinkSigningError('input_invalid');
  return value;
}

/**
 * Builds the signing key from environment values. Pure with respect to its argument: pass `process.env`
 * in production, a plain object in tests. Rejects anything that is not an Ed25519 private OKP JWK.
 */
export function loadLinkSigningKey(env: Readonly<Record<string, string | undefined>>): LinkSigningKey {
  const kid = env[LINK_SIGNING_KID_ENV];
  const jwkText = env[LINK_SIGNING_JWK_ENV];
  if (!kid || !jwkText) throw new LinkSigningError('config_missing');
  if (!KID.test(kid)) throw new LinkSigningError('config_invalid');

  let jwk: unknown;
  try { jwk = JSON.parse(jwkText); } catch { throw new LinkSigningError('config_invalid'); }
  if (jwk === null || typeof jwk !== 'object' || Array.isArray(jwk)) throw new LinkSigningError('config_invalid');
  const candidate = jwk as Record<string, unknown>;
  if (candidate.kty !== 'OKP' || candidate.crv !== 'Ed25519') throw new LinkSigningError('config_invalid');
  if (typeof candidate.x !== 'string' || !B64URL.test(candidate.x) || Buffer.from(candidate.x, 'base64url').length !== 32) throw new LinkSigningError('config_invalid');
  if (typeof candidate.d !== 'string' || !B64URL.test(candidate.d) || Buffer.from(candidate.d, 'base64url').length !== 32) throw new LinkSigningError('config_invalid');

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: candidate.x, d: candidate.d }, format: 'jwk' });
  } catch {
    throw new LinkSigningError('config_invalid');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new LinkSigningError('config_invalid');
  return { kid, privateKey };
}

/**
 * Signs one link assertion. Header is exactly {alg, typ, kid}. Claims are exactly the nine LINKING.md claims,
 * so no display name or email can be carried. Throws LinkSigningError on bad input; never returns a partial token.
 */
export function signLinkAssertion(
  key: LinkSigningKey,
  input: LinkAssertionInput,
  options: SignLinkAssertionOptions = {},
): SignedLinkAssertion {
  if (!KID.test(key.kid) || key.privateKey.asymmetricKeyType !== 'ed25519') throw new LinkSigningError('config_invalid');

  const sub = checkIdentifier(input.sub);
  const org = checkIdentifier(input.org);
  const lu = checkIdentifier(input.lu);
  const la = checkIdentifier(input.la);

  const ttl = options.ttlSeconds ?? LINK_ASSERTION_DEFAULT_LIFETIME_SECONDS;
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > LINK_ASSERTION_MAX_LIFETIME_SECONDS) throw new LinkSigningError('input_invalid');

  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) throw new LinkSigningError('input_invalid');
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttl;

  const nonce = options.nonce ?? randomBytes(NONCE_BYTES).toString('base64url');
  if (!NONCE.test(nonce)) throw new LinkSigningError('input_invalid');

  const header = { alg: 'EdDSA', typ: LINK_ASSERTION_TYPE, kid: key.kid };
  const claims = {
    iss: SORTED_PRODUCT_ID,
    aud: LINK_ASSERTION_AUDIENCE,
    sub,
    org,
    lu,
    la,
    nonce,
    iat,
    exp,
  };

  const signingInput = `${b64urlJson(header)}.${b64urlJson(claims)}`;
  const signature = signBytes(null, Buffer.from(signingInput, 'ascii'), key.privateKey).toString('base64url');
  return { token: `${signingInput}.${signature}`, kid: key.kid, nonce, issuedAt: iat, expiresAt: exp };
}

/** Claim names Central refuses (LINKING.md). Sorted never places these in an assertion. */
export const FORBIDDEN_LINK_CLAIMS = [
  'email',
  'email_verified',
  'name',
  'given_name',
  'family_name',
  'display_name',
  'displayName',
  'preferred_username',
  'username',
  'nickname',
  'phone_number',
] as const;

const LINK_INPUT_KEYS = ['sub', 'org', 'lu', 'la'] as const;

/** Options for the signer that also reserves each nonce, so Sorted never issues one twice. */
export interface LinkSigningWithNonceStoreOptions {
  /** Must be `sorted`. */
  issuer: string;
  /** Must be `titan-central`. */
  audience: string;
  keyId: string;
  privateKey: KeyObject;
  nonceStore: LinkNonceStore;
  /** Integer 1 to 300. Default 120. */
  lifetimeSeconds?: number;
  /** Clock in whole seconds. Injected for tests. */
  now?: () => number;
  /** Nonce source. Injected for tests only. */
  nonceFactory?: () => string;
}

/**
 * Signs a link assertion and reserves its nonce first (LINKING.md, issue #37). Refuses any claim
 * outside sub, org, lu and la, naming forbidden identity claims with code `forbidden_claim`, and
 * refuses a nonce the store has already seen with code `nonce_reused`. The store must be durable
 * and shared by every process in production.
 */
export async function signLinkAssertionWithNonceStore(
  input: Readonly<Record<string, unknown>>,
  options: LinkSigningWithNonceStoreOptions,
): Promise<{ token: string; nonce: string; iat: number; exp: number }> {
  for (const key of Object.keys(input)) {
    if ((FORBIDDEN_LINK_CLAIMS as readonly string[]).includes(key)) throw new LinkSigningError('forbidden_claim');
    if (!(LINK_INPUT_KEYS as readonly string[]).includes(key)) throw new LinkSigningError('input_invalid');
  }
  if (options.issuer !== SORTED_PRODUCT_ID || options.audience !== LINK_ASSERTION_AUDIENCE) {
    throw new LinkSigningError('config_invalid');
  }
  const identity: LinkAssertionInput = {
    sub: checkIdentifier(input.sub),
    org: checkIdentifier(input.org),
    lu: checkIdentifier(input.lu),
    la: checkIdentifier(input.la),
  };
  const ttl = options.lifetimeSeconds ?? LINK_ASSERTION_DEFAULT_LIFETIME_SECONDS;
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > LINK_ASSERTION_MAX_LIFETIME_SECONDS) throw new LinkSigningError('input_invalid');
  const iat = options.now ? options.now() : Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(iat)) throw new LinkSigningError('input_invalid');
  const nonce = options.nonceFactory ? options.nonceFactory() : randomBytes(NONCE_BYTES).toString('base64url');
  if (!NONCE.test(nonce)) throw new LinkSigningError('input_invalid');
  if (!(await options.nonceStore.reserve(nonce, iat + ttl))) throw new LinkSigningError('nonce_reused');

  const signed = signLinkAssertion(
    { kid: options.keyId, privateKey: options.privateKey },
    identity,
    { ttlSeconds: ttl, nowMs: iat * 1000, nonce },
  );
  return { token: signed.token, nonce: signed.nonce, iat: signed.issuedAt, exp: signed.expiresAt };
}
