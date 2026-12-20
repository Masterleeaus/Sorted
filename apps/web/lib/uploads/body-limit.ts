import { NextRequest, NextResponse } from "next/server";

/**
 * Bounded multipart and JSON parsing for upload and import routes.
 *
 * `request.formData()` buffers the whole body before any per-file check runs, so each
 * route first enforces a body cap:
 *   1. A declared Content-Length above the cap is refused before the body is read.
 *   2. Otherwise the body stream is counted as it is read (covers chunked bodies and
 *      a Content-Length that lies). Reading stops as soon as the cap is passed.
 * Per-file MIME and size checks still run after parsing.
 *
 * The matching production proxy limit is documented in docs/working/upload-body-limits.md.
 */

const MIB = 1024 * 1024;

/** Documented body caps per route. Each is the route's per-file limit plus multipart overhead. */
export const UPLOAD_BODY_LIMITS = {
  /** Visit and vault-item photos: 10 MB file. */
  mediaPhoto: 11 * MIB,
  /** Expense receipt photo: 10 MB file. */
  expenseReceipt: 11 * MIB,
  /** Captures: 25 MB audio + 10 MB photo + transcript text. */
  captures: 40 * MIB,
  /** Public intake photo: 10 MB file, one file per request. */
  intakePhoto: 11 * MIB,
  /** Expense CSV import preview: 5 MB file. */
  expenseImportPreview: 6 * MIB,
  /** Account logo: 2 MB file. */
  accountLogo: 3 * MIB,
  /** Expense receipt scan (AI parse): 5 MB file. */
  expenseScanReceipt: 6 * MIB,
  /** Home Depot materials CSV import: 5 MB file. Decision for #16, no prior cap existed. */
  materialsImport: 6 * MIB,
  /** Client import (JSON, up to 1,000 rows). Decision for #16, no prior cap existed. */
  clientImport: 5 * MIB,
} as const;

export type UploadBodyLimit = (typeof UPLOAD_BODY_LIMITS)[keyof typeof UPLOAD_BODY_LIMITS];

export function formatLimit(maxBytes: number): string {
  return `${Math.round(maxBytes / MIB)} MB`;
}

export type MultipartResult =
  | { ok: true; formData: FormData }
  | { ok: false; reason: "too_large" | "invalid" };

class BodyLimitExceeded extends Error {
  constructor() {
    super("request body exceeds upload limit");
  }
}

/**
 * True when the request declares a Content-Length above `maxBytes`. Cheap header check, so
 * routes can run it before any DB lookup, parsing or writes.
 */
export function declaredLengthExceeds(request: NextRequest, maxBytes: number): boolean {
  const declared = request.headers.get("content-length");
  return declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes;
}

export async function readMultipartWithLimit(request: NextRequest, maxBytes: number): Promise<MultipartResult> {
  if (declaredLengthExceeds(request, maxBytes)) {
    return { ok: false, reason: "too_large" };
  }

  if (!request.body) {
    return { ok: false, reason: "invalid" };
  }

  let received = 0;
  let exceeded = false;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        exceeded = true;
        controller.error(new BodyLimitExceeded());
        return;
      }
      controller.enqueue(chunk);
    },
  });

  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.delete("transfer-encoding");

  try {
    const bounded = new Request(request.url, {
      method: "POST",
      headers,
      body: request.body.pipeThrough(counter),
      duplex: "half",
    } as RequestInit);
    const formData = await bounded.formData();
    if (exceeded) return { ok: false, reason: "too_large" };
    return { ok: true, formData };
  } catch {
    return { ok: false, reason: exceeded ? "too_large" : "invalid" };
  }
}

export type JsonResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: "too_large" | "invalid" };

/**
 * Bounded JSON parsing, the JSON counterpart of readMultipartWithLimit. A declared
 * Content-Length above the cap is refused before reading; otherwise the body is counted as it
 * streams and reading stops once the cap is passed.
 */
export async function readJsonWithLimit(request: NextRequest, maxBytes: number): Promise<JsonResult> {
  if (declaredLengthExceeds(request, maxBytes)) {
    return { ok: false, reason: "too_large" };
  }
  if (!request.body) {
    return { ok: false, reason: "invalid" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid" };
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

export function payloadTooLargeResponse(traceId: string, maxBytes: number): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: `Upload is larger than the ${formatLimit(maxBytes)} limit for this request`,
        traceId,
      },
    },
    { status: 413 },
  );
}
