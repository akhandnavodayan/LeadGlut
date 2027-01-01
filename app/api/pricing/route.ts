import { NextRequest, NextResponse } from "next/server";
import { adminServices } from "../../../lib/firebase-admin";
import { withApiRoute } from "../../../lib/api-route";
import { jsonWithEtag } from "../../../lib/http-etag";
import { buildPlanCatalog } from "../../../lib/plans-store";
import { buildQuickRechargePresets, loadAppPricingSettings } from "../../../lib/pricing-config";
import { enforceRateLimit, extractClientIp } from "../../../lib/rate-limit";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  const ip = extractClientIp(request.headers);
  const rate = enforceRateLimit(`public-pricing:${ip}`, 120, 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many pricing requests." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
    );
  }

  let db: unknown = null;
  try {
    db = adminServices().db;
  } catch {
    db = null;
  }

  const settings = await loadAppPricingSettings({ db });
  return jsonWithEtag(
    request,
    {
      settings,
      plans: buildPlanCatalog(settings),
      quickPresets: buildQuickRechargePresets(settings.minRechargeInr),
    },
    { headers: { "Cache-Control": "public, max-age=15, must-revalidate" } },
  );
}

export const GET = withApiRoute("/api/pricing", handleGet);
