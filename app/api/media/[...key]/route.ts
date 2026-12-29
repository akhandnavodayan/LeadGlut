import { NextRequest, NextResponse } from "next/server";
import { withApiRoute } from "../../../../lib/api-route";
import {
  getShortLivedObjectUrl,
  readLocalStoredObject,
  resolveS3UploadConfig,
  verifySignedMediaParams,
} from "../../../../lib/object-storage";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";

export const runtime = "nodejs";

async function handleGet(
  request: NextRequest,
  context: { params: Promise<{ key?: string[] }> },
) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`media-read:${ip}`, 180, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many media requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }

  const resolvedParams = await context.params;
  const rawSegments = Array.isArray(resolvedParams?.key) ? resolvedParams.key : [];
  const storageKey = rawSegments.map((s) => decodeURIComponent(s)).join("/");
  const exp = request.nextUrl.searchParams.get("exp");
  const sig = request.nextUrl.searchParams.get("sig");

  if (!verifySignedMediaParams(storageKey, exp, sig)) {
    return NextResponse.json(
      { error: "Media link expired or invalid." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const obj = readLocalStoredObject(storageKey);
  if (!obj) {
    if (resolveS3UploadConfig()) {
      const presignedUrl = await getShortLivedObjectUrl(storageKey, { expiresInSec: 300 }).catch(
        () => "",
      );
      if (presignedUrl) {
        return NextResponse.redirect(presignedUrl, {
          status: 307,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    }
    return NextResponse.json(
      { error: "Media file not found." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  return new NextResponse(new Uint8Array(obj.buffer), {
    status: 200,
    headers: {
      "Content-Type": obj.mime,
      "Content-Length": String(obj.buffer.length),
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}

export const GET = withApiRoute("/api/media/[...key]", handleGet);
