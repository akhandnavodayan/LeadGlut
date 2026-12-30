import { NextRequest, NextResponse } from "next/server";
import { getFeatureFlags } from "../../../lib/feature-flags";
import { jsonWithEtag } from "../../../lib/http-etag";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`flags-ip:${ip}`, 120, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many feature flag requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }
  const flags = await getFeatureFlags();
  return jsonWithEtag(
    request,
    { flags },
    { headers: { "Cache-Control": "public, max-age=30, must-revalidate" } },
  );
}

export const GET = withApiRoute("/api/flags", handleGet);
