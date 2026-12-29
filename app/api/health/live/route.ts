import { NextRequest, NextResponse } from "next/server";
import { resolveAppVersion } from "../../../../lib/error-tracker";
import { isShuttingDown } from "../../../../lib/graceful-shutdown";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { withApiRoute } from "../../../../lib/api-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGet(request: NextRequest) {
  if (isShuttingDown()) {
    return NextResponse.json(
      { ok: false, status: "draining", service: "leadglut-web" },
      { status: 503, headers: { "Cache-Control": "no-store", Connection: "close" } },
    );
  }
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`health-live:${ip}`, 1200, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many liveness probes." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(
    {
      ok: true,
      status: "alive",
      service: "leadglut-web",
      version: resolveAppVersion(),
      uptimeSec: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      ts: new Date().toISOString(),
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

export const GET = withApiRoute("/api/health/live", handleGet);
