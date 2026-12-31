import { NextRequest, NextResponse } from "next/server";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";
import { logger } from "../../../lib/structured-logger";
import { withApiRoute } from "../../../lib/api-route";

export const runtime = "nodejs";

const cspDedupeCache = new Map<string, number>();
const CSP_DEDUPE_WINDOW_MS = 60_000;

function isNoisyNextInlineReport(
  effectiveDirective: string,
  blockedUri: string,
  disposition: string,
) {
  return (
    disposition === "report" &&
    blockedUri === "inline" &&
    (effectiveDirective === "script-src-elem" || effectiveDirective === "style-src-attr")
  );
}

async function handlePost(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`csp-report:${ip}`, 300, 60 * 1000);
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

  const violatedDirective = String(report["violated-directive"] || report.violatedDirective || "").slice(0, 120);
  const effectiveDirective = String(report["effective-directive"] || report.effectiveDirective || "").slice(0, 120);
  const blockedUri = String(report["blocked-uri"] || report.blockedUri || "").slice(0, 240);
  const documentUri = String(report["document-uri"] || report.documentUri || "").slice(0, 180).split("?")[0];
  const disposition = String(report.disposition || "report").slice(0, 32);

  if (isNoisyNextInlineReport(effectiveDirective, blockedUri, disposition)) {
    return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }

  const dedupeKey = `${effectiveDirective}|${blockedUri}|${documentUri}`;
  const now = Date.now();
  const lastLoggedAt = cspDedupeCache.get(dedupeKey) || 0;
  if (now - lastLoggedAt >= CSP_DEDUPE_WINDOW_MS) {
    if (cspDedupeCache.size > 200) {
      cspDedupeCache.clear();
    }
    cspDedupeCache.set(dedupeKey, now);
    logger.warn("security.csp_violation", {
      violatedDirective,
      effectiveDirective,
      blockedUri,
      documentUri,
      disposition,
    });
  }

  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export const POST = withApiRoute("/api/csp-report", handlePost);
