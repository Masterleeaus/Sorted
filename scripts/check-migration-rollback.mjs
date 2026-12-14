#!/usr/bin/env node
/**
 * Issue #98: every NEW migration must say how to undo it.
 *
 * The convention (docs/working/migration-rollbacks.md) is an in-file comment
 * block, because db-migrate.sh applies every *.sql file in db/migrations, so a
 * separate .down.sql file would be run as a forward migration.
 *
 * A migration passes when it has a comment line that starts with
 * "-- Rollback:" (or the older "-- Reversal") followed by real text: either
 * the undo steps, or "not reversible" with the plan for getting back.
 *
 * Files at or below BASELINE_PREFIX were written before this rule and are
 * grandfathered; plans for the risky ones are in the doc above.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_PREFIX = 216;

const MARKER = /^--\s*(rollback|reversal)\b[^:\n]*:?(.*)$/i;

/**
 * @param {string} sql
 * @returns {boolean} true when the file carries a rollback note with content.
 */
export function hasRollbackNote(sql) {
  const lines = sql.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].trim().match(MARKER);
    if (!match) continue;
    if (match[2].trim().length > 0) return true;
    // Marker alone on its line: the next comment line must carry the steps.
    const next = (lines[i + 1] ?? "").trim();
    if (/^--\s*\S/.test(next)) return true;
  }
  return false;
}

/**
 * @param {{ name: string, sql: string }[]} files
 * @param {number} baseline
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkMigrationRollbacks(files, baseline = BASELINE_PREFIX) {
  const errors = [];
  for (const { name, sql } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!name.endsWith(".sql") || name.includes("seed")) continue;
    const match = name.match(/^(\d+)_/);
    if (!match) continue;
    if (Number(match[1]) <= baseline) continue;
    if (!hasRollbackNote(sql)) {
      errors.push(`${name} has no "-- Rollback:" note`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function isMain() {
  const self = fileURLToPath(import.meta.url);
  const invoked = process.argv[1] ? path.resolve(process.argv[1]) : "";
  return path.resolve(self) === invoked;
}

if (isMain()) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.join(repoRoot, "db", "migrations");
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), "utf8") }));
  const result = checkMigrationRollbacks(files);
  if (!result.ok) {
    console.error("Migrations without a rollback note (issue #98):");
    for (const err of result.errors) console.error(`  - ${err}`);
    console.error('Add a "-- Rollback:" comment with the undo steps, or "-- Rollback: not reversible" and the plan.');
    console.error("See docs/working/migration-rollbacks.md.");
    process.exit(1);
  }
  console.log("migration rollback notes: ok");
}
