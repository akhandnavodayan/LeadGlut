import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { resolveApiError } from "../../../lib/api-errors";
import { adminServices } from "../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../lib/team-store";
import {
  ProfileValidationError,
  loadUserProfile,
  saveUserProfile,
  validateBillingAddress,
  validateBillingCompany,
  validateBillingGstin,
  validateBusinessName,
  validateProfileDisplayName,
  validateProfilePhotoUrl,
} from "../../../lib/profile-store";
import { withApiRoute } from "../../../lib/api-route";
import { parseJsonWithSchema, ProfileUpdateSchema } from "../../../lib/validation-schemas";
import { projectProfileFields } from "../../../lib/field-permissions";

export const runtime = "nodejs";

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const profile = await loadUserProfile(db, user.uid);
    const safeProfile = projectProfileFields(profile as Record<string, unknown>);
    return NextResponse.json(
      {
        displayName: safeProfile.displayName || user.name || null,
        email: user.email || null,
        businessName: safeProfile.businessName ?? null,
        photoUrl: safeProfile.photoUrl ?? null,
        billingCompany: safeProfile.billingCompany ?? null,
        gstin: safeProfile.gstin ?? null,
        billingAddress: safeProfile.billingAddress ?? null,
        ...(profile.quotaDegraded ? { quotaDegraded: true } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Profile could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/profile", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`profile-update:${user.uid}`, 40, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many profile updates. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, ProfileUpdateSchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const displayName = validateProfileDisplayName(body.displayName);
    const businessName = validateBusinessName(body.businessName);
    const photoUrl = validateProfilePhotoUrl(body.photoUrl);
    const billingCompany = validateBillingCompany(body.billingCompany);
    const gstin = validateBillingGstin(body.gstin);
    const billingAddress = validateBillingAddress(body.billingAddress);

    if (
      displayName === undefined &&
      businessName === undefined &&
      photoUrl === undefined &&
      billingCompany === undefined &&
      gstin === undefined &&
      billingAddress === undefined
    ) {
      return NextResponse.json({ error: "Nothing to update." }, { status: 400 });
    }

    const { auth, db } = adminServices();
    if (
      businessName !== undefined ||
      billingCompany !== undefined ||
      gstin !== undefined ||
      billingAddress !== undefined
    ) {
      const workspace = await resolveWorkspaceForUser(db, user);
      assertWorkspaceRole(workspace, ["owner"], "update business or GST billing details");
    }
    const saveResult = await saveUserProfile(db, auth, user.uid, {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(businessName !== undefined ? { businessName } : {}),
      ...(photoUrl !== undefined ? { photoUrl } : {}),
      ...(billingCompany !== undefined ? { billingCompany } : {}),
      ...(gstin !== undefined ? { gstin } : {}),
      ...(billingAddress !== undefined ? { billingAddress } : {}),
    });

    return NextResponse.json(
      {
        displayName: displayName ?? user.name ?? null,
        ...(businessName !== undefined ? { businessName } : {}),
        ...(photoUrl !== undefined ? { photoUrl: saveResult.photoUrl !== undefined ? saveResult.photoUrl : photoUrl } : {}),
        ...(billingCompany !== undefined ? { billingCompany } : {}),
        ...(gstin !== undefined ? { gstin } : {}),
        ...(billingAddress !== undefined ? { billingAddress } : {}),
        ...saveResult,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Profile could not be saved.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/profile", handlePost);
