import assert from "node:assert/strict";
import test from "node:test";
import { findForbiddenFiles } from "./check-tracked-files.mjs";

test("flags archives, env files, keys and logs", () => {
  const found = findForbiddenFiles([
    "Desk-Chatbot-Port-COMPLETE-2026-11-09-r3.zip",
    "backup.tar.gz",
    ".env",
    "apps/web/.env.production",
    "certs/server.pem",
    "deploy/id_ed25519",
    "logs/web.log",
  ]);
  assert.deepEqual(
    found.map((f) => f.label),
    ["archive", "archive", "environment file", "environment file", "private key", "private key", "log file"],
  );
});

test("allows example env files and ordinary sources", () => {
  assert.deepEqual(
    findForbiddenFiles([".env.example", "infra/garonhome.env.example", "apps/web/lib/env.ts", "docs/keys.md", "zip-utils.ts"]),
    [],
  );
});
