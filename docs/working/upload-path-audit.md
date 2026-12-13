# Upload path audit (issue #14)

Date: 2026-12-13. Scope: every route or helper under `apps/web` that joins a stored or client value into a file path and then writes, reads or deletes.

| Path | Write | Read | Delete | Guard |
| --- | --- | --- | --- | --- |
| `visits/[id]/media` and `.../[mediaId]`, `.../image` | yes | yes | yes | `isSafePathSegment` on the visit id, extension from `imageExtensionForMime`, every file path through `resolveStoredUpload` |
| `vault-items/[itemId]/media` and `.../[mediaId]`, `.../image` | yes | yes | yes | same as visits |
| `vault-items/[itemId]` (delete folder) | no | no | yes | `isSafePathSegment` on the id before `rm` |
| `expenses/[id]/receipt` | yes | yes | yes (on failure) | `isSafePathSegment` on the id, extension from the MIME type, read path resolved and checked under `/app/uploads/expenses` |
| `expenses/[id]/parse-line-items` | no | yes | no | resolved path checked under `/app/uploads/expenses` |
| `account/logo` | yes | yes | yes | generated name, `isSafeBaseName` on stored names before read and delete |
| `portal/invoices/[token]/logo` | no | yes | no | `isSafeBaseName` on the stored name |
| `lib/company/branding.ts` `resolveLogoPath` | no | yes | no | basename must equal the stored value and match a safe pattern |
| `captures` and `captures/serve-original` | yes | yes | no | `captureFilePath` checks the capture id with `isSafePathSegment` (added 2026-12-13) and resolves the file under the capture directory |
| `lib/intake/media-storage.ts`, `media-files.ts` | yes | yes | yes | `resolveStoredUpload`, `lstat` refuses symlinked directories, reads open with `O_NOFOLLOW`, writes with `wx` |
| `lib/pdf/photo-recap.ts` | no | yes | no | `resolveStoredUpload` |

Legacy rows: a stored filename that fails the guard is treated as not found (404) or skipped on delete. No file outside the upload root is read, written or removed, and a legitimate generated name (`<uuid>.<ext>`, `logo-<hex>.<ext>`, `audio-<uuid>.<ext>`, `photo-<uuid>.<ext>`) still passes every guard.

Symlinks: only the intake media store refuses symlinked directories. The other stores write generated names into server-created directories, so a symlink would need write access to the upload volume first.

Tests: `apps/web/lib/uploads/__tests__/paths.unit.test.ts` (segments, stored names, base names, containment) and `path-guards.unit.test.ts` (capture paths, logo paths, poisoned legacy names with `../`, `/`, `\`, dot segments and NUL).
