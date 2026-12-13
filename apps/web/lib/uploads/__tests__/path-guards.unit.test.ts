import { describe, it, expect } from "vitest";
import path from "path";
import { captureFilePath, CAPTURE_UPLOAD_ROOT } from "@/app/api/v1/captures/files";
import { accountLogoDir, resolveLogoPath } from "@/lib/company/branding";
import { isSafeBaseName } from "../paths";

// Issue #14: every upload path builder rejects names that could leave its directory,
// including legacy rows whose stored filename was poisoned before the guards existed.
const UUID = "3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b";
const HOSTILE = [
  "../../../etc/passwd",
  "..\\..\\..\\etc\\passwd",
  "a/../../b.jpg",
  "..",
  "....//....//x.jpg",
  "shot.jpg/../../escape",
  "shot.jpg\0.png",
];

describe("captureFilePath", () => {
  it("resolves a generated name under the capture directory", () => {
    const p = captureFilePath(UUID, "photo-1a2b.jpg");
    expect(p).toBe(path.resolve(CAPTURE_UPLOAD_ROOT, UUID, "photo-1a2b.jpg"));
  });

  it.each(HOSTILE)("never resolves outside the capture directory for filename %j", (name) => {
    const p = captureFilePath(UUID, name);
    if (p !== null) expect(p.startsWith(path.resolve(CAPTURE_UPLOAD_ROOT, UUID) + path.sep)).toBe(true);
  });

  it.each(["..", "../other", "a/b", "a\\b", "", "x\0"])("rejects capture id %j", (id) => {
    expect(captureFilePath(id, "photo-1a2b.jpg")).toBeNull();
  });
});

describe("resolveLogoPath and isSafeBaseName on stored logo names", () => {
  it.each(HOSTILE)("returns null for poisoned logo filename %j", (name) => {
    expect(resolveLogoPath(UUID, name)).toBeNull();
  });

  it.each(HOSTILE)("the route guard (basename, then isSafeBaseName) keeps %j inside the logo directory", (name) => {
    const dir = accountLogoDir(UUID);
    const storedName = path.basename(name);
    if (isSafeBaseName(storedName)) {
      expect(path.resolve(dir, storedName).startsWith(path.resolve(dir) + path.sep)).toBe(true);
    }
  });

  it.each(["..", ".", ".hidden", ""])("isSafeBaseName rejects %j", (name) => {
    expect(isSafeBaseName(name)).toBe(false);
  });

  it("keeps the logo directory per company", () => {
    expect(accountLogoDir(UUID)).toBe(path.join("/app/uploads/account", UUID));
  });
});
