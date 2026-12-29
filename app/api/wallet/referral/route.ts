import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { assertFeatureEnabled } from "../../../../lib/feature-flags";
import { adminServices } from "../../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../../lib/rate-limit";
import { applyReferralCodeForUser, getReferralSummary } from "../../../../lib/referral-store";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../../lib/team-store";
import { withApiRoute } from "../../../../lib/api-route";
import { parseJsonWithSchema, ReferralApplySchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const workspace = await resolveWorkspaceForUser(adminServices().db, user);
    assertWorkspaceRole(workspace, ["owner"], "view workspace referral details");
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

export const GET = withApiRoute("/api/wallet/referral", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const workspace = await resolveWorkspaceForUser(adminServices().db, user);
    assertWorkspaceRole(workspace, ["owner"], "apply referral codes");
    await assertFeatureEnabled("referralRewards");
    const rate = enforceRateLimit(`referral-apply:${user.uid}`, 15, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many referral attempts. Please try again later." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter) } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, ReferralApplySchema, {
      fallbackMessage: "Enter a valid referral code.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const result = await applyReferralCodeForUser({
      uid: user.uid,
      email: user.email,
      emailVerified: user.email_verified === true,
      rawCode: parsedBody.data.code,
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

export const POST = withApiRoute("/api/wallet/referral", handlePost);
