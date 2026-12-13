#!/usr/bin/env node
/**
 * Issue #34: refuse archives, environment files, private keys and logs in git.
 *
 * .gitignore keeps new ones out of `git add .`, but `git add -f` or an old
 * ignore file can still commit them. This check runs in CI on the tracked tree.
 * Example env files (*.example, *.sample, *.template) are allowed.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RULES = [
  { label: "archive", test: /\.(zip|tar|tgz|tar\.gz|7z|rar)$/i },
  { label: "environment file", test: /(^|\/)\.env($|\.)/i, allow: /(^|[./])(example|sample|template)$/i },
  { label: "private key", test: /\.(pem|key|p12|pfx)$|(^|\/)id_(rsa|ed25519|ecdsa)$/i },
  { label: "log file", test: /\.log$/i },
];

export function findForbiddenFiles(paths) {
  const found = [];
  for (const file of paths) {
    const rule = RULES.find((r) => r.test.test(file) && !r.allow?.test(file));
    if (rule) found.push({ file, label: rule.label });
  }
  return found;
}

function trackedFiles() {
  return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = findForbiddenFiles(trackedFiles());
  if (found.length > 0) {
    for (const { file, label } of found) console.error(`tracked ${label}: ${file}`);
    console.error("Remove these with `git rm --cached` and keep them out of the repository (issue #34).");
    process.exit(1);
  }
  console.log("tracked files: no archives, environment files, keys or logs");
}
