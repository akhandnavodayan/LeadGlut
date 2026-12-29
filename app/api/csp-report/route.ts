import { NextRequest, NextResponse } from "next/server";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";
import { logger } from "../../../lib/structured-logger";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

async function handlePost(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`csp-report:${ip}`, 60, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many CSP reports." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
    );
  }

  const raw = await request.json().catch(() => null) as Record<string, unknown> | null;
  const report =
    raw && typeof raw === "object" && raw["csp-report"] && typeof raw["csp-report"] === "object"
      ? (raw["csp-report"] as Record<string, unknown>)
      : raw || {};

  logger.warn("security.csp_violation", {
    violatedDirective: String(report["violated-directive"] || report.violatedDirective || "").slice(0, 120),
    effectiveDirective: String(report["effective-directive"] || report.effectiveDirective || "").slice(0, 120),
    blockedUri: String(report["blocked-uri"] || report.blockedUri || "").slice(0, 240),
    documentUri: String(report["document-uri"] || report.documentUri || "").slice(0, 180).split("?")[0],
    disposition: String(report.disposition || "report").slice(0, 32),
  });

  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export const POST = withApiRoute("/api/csp-report", handlePost);
