/**
 * Durable single-use stores for Titan Central (migration 216, issues #37 and #41).
 *
 * The in-memory stores only hold within one process. These keep the record in
 * PostgreSQL, shared by every web process, through SECURITY DEFINER functions:
 * the web role cannot read or write the tables directly.
 */

import type { LinkNonceStore } from "@ai-fsm/central-client";
import { queryOne } from "@/lib/db";
import type { ProcessedEventStore } from "./events";

type QueryOne = <T extends Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T | null>;

/** Nonce store for link assertions. `reserve` returns false for a nonce already issued. */
export function createDbLinkNonceStore(run: QueryOne = queryOne): LinkNonceStore {
  return {
    async reserve(nonce, expiresAtSeconds) {
      const row = await run<{ reserved: boolean }>(
        `SELECT reserve_central_link_nonce($1, to_timestamp($2)) AS reserved`,
        [nonce, expiresAtSeconds],
      );
      return row?.reserved === true;
    },
  };
}

/** Event store for inbound Central events. `claim` returns false for a duplicate delivery. */
export function createDbProcessedEventStore(run: QueryOne = queryOne): ProcessedEventStore {
  return {
    async claim(consumer, eventId) {
      const row = await run<{ claimed: boolean }>(`SELECT claim_central_event($1, $2) AS claimed`, [consumer, eventId]);
      return row?.claimed === true;
    },
    async release(consumer, eventId) {
      await run(`SELECT release_central_event($1, $2)`, [consumer, eventId]);
    },
  };
}
