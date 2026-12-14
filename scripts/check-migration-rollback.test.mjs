import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMigrationRollbacks, hasRollbackNote, BASELINE_PREFIX } from "./check-migration-rollback.mjs";

const after = (n) => `${BASELINE_PREFIX + n}_example.sql`;

test("accepts a rollback note with steps on the same line", () => {
  assert.equal(hasRollbackNote("ALTER TABLE t ADD COLUMN c int;\n-- Rollback: ALTER TABLE t DROP COLUMN c;\n"), true);
});

test("accepts a rollback marker followed by commented steps", () => {
  assert.equal(hasRollbackNote("-- Rollback:\n-- DROP TABLE t;\nCREATE TABLE t ();"), true);
});

test("accepts the older Reversal notes wording", () => {
  assert.equal(hasRollbackNote("-- Reversal notes:\n-- DROP TABLE t;"), true);
});

test("accepts an explicit not-reversible plan", () => {
  assert.equal(hasRollbackNote("-- Rollback: not reversible; restore from the pre-deploy backup."), true);
});

test("rejects an empty marker", () => {
  assert.equal(hasRollbackNote("-- Rollback:\nDROP TABLE t;"), false);
});

test("rejects a file with no note", () => {
  assert.equal(hasRollbackNote("CREATE TABLE t (id int);"), false);
});

test("rejects the word inside SQL rather than a comment", () => {
  assert.equal(hasRollbackNote("CREATE TABLE rollback_log (id int);"), false);
});

test("grandfathers files at or below the baseline", () => {
  const files = [{ name: `${BASELINE_PREFIX}_old.sql`, sql: "CREATE TABLE t ();" }];
  assert.deepEqual(checkMigrationRollbacks(files), { ok: true, errors: [] });
});

test("fails a new migration without a note and names it", () => {
  const files = [
    { name: after(1), sql: "CREATE TABLE t ();" },
    { name: after(2), sql: "CREATE TABLE u ();\n-- Rollback: DROP TABLE u;" },
  ];
  const result = checkMigrationRollbacks(files);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, [`${after(1)} has no "-- Rollback:" note`]);
});

test("skips seed files", () => {
  assert.deepEqual(checkMigrationRollbacks([{ name: after(3).replace("example", "seed_demo"), sql: "" }]).ok, true);
});
