/**
 * Migration 216 on the restricted web role (issues #37 and #41): link-assertion
 * nonces and inbound Central events are single use across processes, and the
 * web role can reach the tables only through the SECURITY DEFINER functions.
 *
 * Requires TEST_RUNTIME_DATABASE_URL (ai_fsm_web).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { createDbLinkNonceStore, createDbProcessedEventStore } from "../durable-stores";

const RUNTIME_URL = process.env.TEST_RUNTIME_DATABASE_URL;

describe.skipIf(!RUNTIME_URL)("durable Central stores on the runtime role (migration 216)", () => {
  let a: Client;
  let b: Client;
  const asQuery = (client: Client) =>
    async <T extends Record<string, unknown>>(text: string, params?: unknown[]) =>
      ((await client.query(text, params)).rows[0] as T | undefined) ?? null;

  beforeAll(async () => {
    a = new Client({ connectionString: RUNTIME_URL });
    b = new Client({ connectionString: RUNTIME_URL });
    await a.connect();
    await b.connect();
  });

  afterAll(async () => {
    await a?.end();
    await b?.end();
  });

  const inSeconds = (s: number) => Math.floor(Date.now() / 1000) + s;

  it("issues a nonce once, even from a second connection", async () => {
    const nonce = randomBytes(32).toString("base64url");
    expect(await createDbLinkNonceStore(asQuery(a)).reserve(nonce, inSeconds(120))).toBe(true);
    expect(await createDbLinkNonceStore(asQuery(b)).reserve(nonce, inSeconds(120))).toBe(false);
  });

  it("refuses an expiry outside the 300 second assertion lifetime", async () => {
    const store = createDbLinkNonceStore(asQuery(a));
    await expect(store.reserve(randomBytes(32).toString("base64url"), inSeconds(400))).rejects.toThrow();
    await expect(store.reserve(randomBytes(32).toString("base64url"), inSeconds(-1))).rejects.toThrow();
  });

  it("refuses a malformed nonce", async () => {
    await expect(createDbLinkNonceStore(asQuery(a)).reserve("short", inSeconds(60))).rejects.toThrow();
  });

  it("claims an event once per consumer and lets a released claim run again", async () => {
    const eventId = randomUUID();
    const first = createDbProcessedEventStore(asQuery(a));
    const second = createDbProcessedEventStore(asQuery(b));
    expect(await first.claim("sorted.session", eventId)).toBe(true);
    expect(await second.claim("sorted.session", eventId)).toBe(false);
    expect(await second.claim("sorted.other", eventId)).toBe(true);
    await first.release("sorted.session", eventId);
    expect(await second.claim("sorted.session", eventId)).toBe(true);
  });

  it("keeps the tables closed to direct reads and writes", async () => {
    expect((await a.query(`SELECT 1 FROM central_link_nonces`)).rows).toEqual([]);
    expect((await a.query(`SELECT 1 FROM central_inbound_events`)).rows).toEqual([]);
    await expect(
      a.query(`INSERT INTO central_inbound_events (consumer, event_id) VALUES ('sorted.session', 'x')`),
    ).rejects.toThrow(/row-level security/);
  });
});
