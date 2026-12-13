import { NextRequest, NextResponse } from "next/server";
import { CentralConfigError, readCentralOutboxSecret } from "@/lib/central/config";
import { endCentralSessions } from "@/lib/central/membership";
import { handleSessionRevoked } from "@/lib/central/session-revoked";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Central's signed `session_revoked` events (Central docs/EVENTS.md). Ends Sorted
 * sessions opened through Central sign-in when Central revokes them.
 *
 * Off unless CENTRAL_OUTBOX_SECRET is set: the route then answers 404 and reads
 * nothing. Authentication is the envelope HMAC with that secret, which is the
 * route secret Central's outbox worker holds for Sorted's session-revoked route.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!process.env.CENTRAL_OUTBOX_SECRET?.trim()) return new NextResponse(null, { status: 404 });
  let secret: string;
  try {
    secret = readCentralOutboxSecret(process.env);
  } catch (error) {
    if (error instanceof CentralConfigError) {
      logger.error("[central session_revoked] misconfigured", undefined, { variable: error.variable });
    }
    return NextResponse.json({ error: { code: "not_configured" } }, { status: 503 });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > 16 * 1024) return NextResponse.json({ error: { code: "envelope_too_large" } }, { status: 413 });

  try {
    const result = await handleSessionRevoked({
      rawBody: await request.text(),
      secret,
      nowMs: Date.now(),
      endSessions: endCentralSessions,
    });
    if (result.status !== 200) logger.warn("[central session_revoked] refused", { status: String(result.status) });
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    logger.error("[central session_revoked] failed", error);
    return NextResponse.json({ error: { code: "unavailable" } }, { status: 503 });
  }
}
