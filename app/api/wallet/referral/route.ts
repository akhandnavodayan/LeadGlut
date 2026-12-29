import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { applyReferralCodeForUser, getReferralSummary } from "../../../../lib/referral-store";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const summary = await getReferralSummary(user.uid);
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Referral details could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    await assertFeatureEnabled("referralRewards");
    const rate = enforceRateLimit(`referral-apply:${user.uid}`, 15, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many referral attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const body = (await request.json().catch(() => ({}))) as { code?: unknown };
    const result = await applyReferralCodeForUser({
      uid: user.uid,
      email: user.email,
      emailVerified: user.email_verified === true,
      rawCode: body.code,
    });
    const summary = await getReferralSummary(user.uid);
    return NextResponse.json({ ...result, summary }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, error instanceof Error ? error.message : "Could not apply referral code.", 400);
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
