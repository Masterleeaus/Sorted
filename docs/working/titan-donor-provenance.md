# Titan donor provenance and canonical trees

Status: working note for issue #9. Date: 2026-11-08.
Machine-readable map: `docs/generated/titan-donor-manifest.json`.
Check (errors fail `scripts/gate.sh`): `pnpm check:titan-manifest`.

## Which tree is canonical

| Tree | Role | May edit? |
| --- | --- | --- |
| `packages/titan-platform/src/` (incl. `src/ported/`) | **Build source** for the Titan platform package. Its `package.json` exports, its `tsconfig.json` and `apps/web` imports of `@titan-zero/titan-platform` all resolve here. | Yes. All updates go here. |
| `apps/web/app/titan/`, `apps/web/lib/titan/`, `apps/web/app/api/v1/titan/`, `apps/web/app/app/` | Build source for the web app's Titan surfaces (byte-identical to donor `workforce/apps/web` files, mostly with the `workforce/` prefix dropped). | Yes. |
| `titan-donor/` | **Preserved evidence only.** Nothing in the repo imports, builds or exports from it (checked by search of all tracked files). | No. Do not edit. Do not delete in this pass. |
| `packages/workforce/` | **Retired and deleted** on 2026-11-08 by owner decision. Its copies remain in `titan-donor/` and git history. The 50 manifest declared copies that pointed there are marked `retired-removed`. | No. The directory no longer exists. |

Evidence for the choice:

- `packages/titan-platform/package.json` exports point at `./src/...`, and `./src/ported/...` for the `titan-connect` and `ai-core` subpaths.
- `packages/titan-platform/tsconfig.json` lists `src/ported/...` files.
- No tracked file references the string `titan-donor` outside that folder.
- All 250 donor files under `titan-donor/workforce/packages/titan-platform/src/` are byte-identical to the file at the same relative path under `packages/titan-platform/src/`.

## What the manifest records

One entry per donor file (371 total):

- `donorPath`, `bytes`, `sha256` of the donor file.
- `status`:
  - `imported-identical`: 250. Same relative path under `packages/titan-platform/src/`.
  - `imported-identical-relocated`: 78. Same bytes at another tracked path, mostly under `apps/web`.
  - `not-integrated`: 43. No identical tracked copy. Includes `services/workforce` source (31 files), which is not in this repo, plus a few `ui/` and `postgres-zero-patch-backup/` files.
- `integratedPath`: the copy builds use, or null.
- `otherIdenticalPaths`: other tracked copies. Copies under the retired `packages/workforce/` (50 paths, deleted 2026-11-08) keep their entry and sha256, and are marked in `declaredCopyStatus` as `retired-removed`.

The manifest also lists 7 `knownInternalDuplicateGroups` inside `packages/titan-platform/src/ported/` (locale files and two JSON pairs). These are kept, not deleted.

## Check behaviour

`scripts/check-titan-manifest.mjs` (Node built-ins only):

1. Errors (exit 1): a manifest path is missing, or its sha256 no longer matches. A change to an integrated copy is drift on purpose. Set its `status` to `imported-modified`, re-hash the copy into `integratedSha256` in the manifest in the same change, and say why in the commit. Entries with `imported-identical` or `imported-identical-relocated` must match the donor hash. A declared copy with `declaredCopyStatus` `retired-removed` is exempt from the existence check, but its sha256 is kept as history.
2. Warnings (exit 0): content duplicates under `titan-donor/` and `packages/titan-platform/src/` that include a file the manifest does not declare. `packages/workforce/` is no longer scanned.
3. Warnings (exit 0): a bundle-like file under `packages/titan-platform/src/` (`*.iife.*`, `assets/`, `*.compat.*`, `*.min.*`, `*.bundle.json`, or 1 MB or more) that is not listed in `docs/generated/bundled-assets-provenance.md`. Add its row there in the same change.

Use `--root <dir>` to point it at a copy, for example a fixture in a scratch folder.

## Import and update process

1. Bring new donor material into `titan-donor/` only as evidence, with its source named in the commit message.
2. Copy the file that builds should use into `packages/titan-platform/src/` (or the app tree). Edit only that copy.
3. Add or update the manifest entry: `donorPath`, `sha256`, `bytes`, `status`, `integratedPath`.
4. Run `pnpm check:titan-manifest`. It must report 0 errors. Read any warnings.
5. Do not remove a donor file or an integrated copy in the same change as the import. Duplicate removal is a separate, reviewed change.

## Decisions taken in this pass (no behaviour change)

- No file was deleted or moved. No source code changed.
- The checker was report-only at the time (superseded for errors by issue #97, see below).
- The donor tree stays in git as evidence.

## Decisions for issue #97 (2026-11-22)

- The four interface-runtime copies (`business-context.ts`, `live-context.ts` and their two tests) were changed on purpose (`account_id` to `company_id`, commit 1e20f4d). They are recorded as `imported-modified` with `integratedSha256`. Chosen over regenerating the entries because the donor file stays as evidence.
- `pnpm check:titan-manifest` is now a gate step in `scripts/gate.sh` (Phase 1). Checksum drift fails the gate. Unexpected duplicates and bundle warnings stay non-blocking.
- 2026-12-13: `workforce-organizational-graph.json` was changed on purpose to add the eight phone voice workers (issue #92). It is recorded as `imported-modified` with `integratedSha256`. `statusCounts` were recounted from the entries (one older `imported-modified` entry, `role-secondary-surfaces.tsx`, had not been counted).
- 2026-12-13: the check also runs in the CI lint job, so drift fails pull requests, not only the local gate.

## Open for the owner

- ~~Keep or retire `packages/workforce/`~~ Retired and deleted 2026-11-08 by owner decision.
- Whether `titan-donor/` should move to a release artifact or stay in git (issue #1).
- Whether the 7 known duplicate groups inside `src/ported/` should keep one copy.
