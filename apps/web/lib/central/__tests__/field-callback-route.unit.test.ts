import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/central/field-callback", () => ({ completeFieldSignIn: vi.fn() }));
vi.mock("@/lib/central/membership", () => ({ listCentralSubjectMemberships: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ createSession: vi.fn(), setSessionCookie: vi.fn() }));

import { GET } from "@/app/auth/titan/field/callback/route";
import { completeFieldSignIn } from "@/lib/central/field-callback";
import { HANDBACK_STATE_COOKIE } from "../company-handback";

const CALLBACK = "https://sorted.test/auth/titan/field/callback?code=c&state=s";

describe("GET /auth/titan/field/callback, trip to Central's company list", () => {
  it("keeps the hand-back nonce in a 10-minute HttpOnly, Secure, SameSite=Lax cookie for the start route only", async () => {
    vi.mocked(completeFieldSignIn).mockResolvedValueOnce({
      kind: "choose_in_central",
      location: "https://central.test/auth/central/start?return_to=x&state=nonce-0123456789abcdef",
      handbackState: "nonce-0123456789abcdef",
    });
    const res = await GET(new NextRequest(CALLBACK));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("https://central.test/auth/central/start");
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${HANDBACK_STATE_COOKIE}=`));
    expect(cookie).toBeDefined();
    expect(cookie).toContain("nonce-0123456789abcdef");
    expect(cookie).toMatch(/Path=\/auth\/titan\/field\/start/);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
  });

  it("sets no nonce cookie while the hand-back is off", async () => {
    vi.mocked(completeFieldSignIn).mockResolvedValueOnce({
      kind: "choose_in_central",
      location: "https://central.test/auth/central/start",
    });
    const res = await GET(new NextRequest(CALLBACK));
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${HANDBACK_STATE_COOKIE}=`))).toBe(false);
  });
});
