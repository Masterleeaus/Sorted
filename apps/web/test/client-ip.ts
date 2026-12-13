import { randomBytes } from "node:crypto";

/**
 * A unique, valid client address for HTTP integration tests.
 *
 * The server trusts X-Forwarded-For only when TRUSTED_PROXY_COUNT is set (CI
 * sets 1) and only for a real IP. Any other value falls into the shared
 * "unknown" bucket, so every login in the run would share one rate limit.
 */
export function testClientIp(): string {
  const b = randomBytes(3);
  return `10.${b[0]}.${b[1]}.${b[2]}`;
}
