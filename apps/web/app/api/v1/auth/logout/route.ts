import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookie, readSessionCookieClaims } from "@/lib/auth/session";
import { endSessionUrl, isCentralSignInEnabled, readFieldSignInConfig } from "@/lib/central/field-sign-in";
import { randomUUID } from "crypto";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Logto's sign-out page for a session opened through Titan Central, or undefined.
 * Missing settings never block the local sign-out.
 */
async function centralSignOutUrl(): Promise<string | undefined> {
  if (!isCentralSignInEnabled(process.env)) return undefined;
  try {
    const claims = await readSessionCookieClaims();
    if (claims?.centralSessionGeneration === undefined) return undefined;
    return endSessionUrl(readFieldSignInConfig(process.env));
  } catch {
    return undefined;
  }
}

/**
 * Ends the Sorted session. A session opened through Titan Central also answers with
 * `redirect`: Logto's sign-out for Sorted, which returns to the registered
 * post-logout address. The browser follows it so the shared login ends too.
 */
export async function POST(_request: NextRequest) {
  const traceId = randomUUID();

  try {
    const redirect = await centralSignOutUrl();
    await clearSessionCookie();

    return NextResponse.json(redirect ? { message: "ok", redirect } : { message: "ok" });
  } catch (error) {
    logger.error("Logout error", error, { traceId });
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
          traceId,
        },
      },
      { status: 500 }
    );
  }
}
