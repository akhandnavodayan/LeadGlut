import { NextRequest, NextResponse } from "next/server";
import { getFeatureFlags } from "../../../lib/feature-flags";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`flags-ip:${ip}`, 120, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many feature flag requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }
  const flags = await getFeatureFlags();
  return NextResponse.json(
    { flags },
    { headers: { "Cache-Control": "no-store" } },
  );
}
