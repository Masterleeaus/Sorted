import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/auth/titan/field/start/route";

describe("GET /auth/titan/field/start", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("TITAN_") || key.startsWith("CENTRAL_")) delete process.env[key];
    }
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("answers 404 while TITAN_SORTED_CENTRAL_ENABLED is not \"true\"", async () => {
    const res = await GET();
    expect(res.status).toBe(404);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("answers 503 and names the first missing variable, never a value", async () => {
    process.env.TITAN_SORTED_CENTRAL_ENABLED = "true";
    const res = await GET();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; variable: string } };
    expect(body.error).toEqual({ code: "central_not_configured", variable: "TITAN_CENTRAL_ORIGIN" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
