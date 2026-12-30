import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { recordAuditEvent } from "../../../../lib/audit-log";
import { verifySameOriginCsrf } from "../../../../lib/csrf";
import { isDisposableEmail } from "../../../../lib/email-identity";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { paginateItems, parsePaginationParams } from "../../../../lib/pagination";
import { enforceCompositeRateLimit, enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { runWithTimeout } from "../../../../lib/timeout";
import {
  PasskeyActionSchema,
  PasskeyDeleteSchema,
  parseJsonWithSchema,
} from "../../../../lib/validation-schemas";
import {
  consumePasskeyChallengeRecord,
  createPasskeyChallengeRecord,
  resolveRpContext,
  toBase64Url,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from "../../../../lib/webauthn";

export const runtime = "nodejs";

function formatPasskeyDto(doc: Record<string, unknown>) {
  return {
    credentialId: String(doc.credentialId || doc._id || ""),
    label: typeof doc.label === "string" && doc.label ? doc.label : "Saved passkey",
    createdAt: doc.createdAt ? new Date(doc.createdAt as string | Date).toISOString() : null,
    lastUsedAt: doc.lastUsedAt ? new Date(doc.lastUsedAt as string | Date).toISOString() : null,
  };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`passkey-list:${user.uid}`, 60, 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many passkey checks. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const paging = parsePaginationParams(request.nextUrl.searchParams, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    if (!isMongoConfigured()) {
      const empty = paginateItems([], paging);
      return NextResponse.json(
        { passkeys: empty.items, pagination: empty.pagination },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const passkeysCol = await tryMongoCollection<Record<string, unknown>>("user_passkeys");
    const docs = passkeysCol
      ? await passkeysCol.find({ uid: user.uid }).sort({ createdAt: -1 }).limit(100).toArray()
      : [];
    const paged = paginateItems(docs.map(formatPasskeyDto), paging);

    return NextResponse.json(
      { passkeys: paged.items, pagination: paged.pagination },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load registered passkeys.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/auth/passkey", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const csrf = verifySameOriginCsrf({
      method: request.method,
      pathname: "/api/auth/passkey",
      headers: request.headers,
    });
    if (!csrf.allowed) {
      return NextResponse.json(
        { error: csrf.error || "Cross-origin passkey request blocked.", code: csrf.code || "CSRF_BLOCKED" },
        { status: csrf.status || 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, PasskeyActionSchema, {
      fallbackMessage: "Invalid passkey request payload.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const ip = extractClientIp(request.headers);

    if (!isMongoConfigured()) {
      return NextResponse.json(
        { error: "Passkey storage requires database configuration." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const [passkeysCol, challengesCol, walletCol] = await Promise.all([
      tryMongoCollection<Record<string, unknown>>("user_passkeys"),
      tryMongoCollection<Record<string, unknown>>("webauthn_challenges"),
      tryMongoCollection<Record<string, unknown>>("wallet_accounts"),
    ]);
    if (!passkeysCol || !challengesCol) {
      return NextResponse.json(
        { error: "Passkey storage is temporarily unavailable." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { rpId, allowedOrigins } = resolveRpContext(request.headers);
    const now = new Date();

    if (body.action === "register_options" || body.action === "register_verify") {
      const user = await requireUser(request, { allowQuotaFallback: true });
      const regRate = enforceCompositeRateLimit([
        { key: `passkey-reg-uid:${user.uid}`, limit: 15, windowMs: 15 * 60 * 1000 },
        { key: `passkey-reg-ip:${ip}`, limit: 30, windowMs: 15 * 60 * 1000 },
      ]);
      if (!regRate.allowed) {
        return NextResponse.json(
          { error: "Too many passkey setup attempts. Please wait a bit." },
          { status: 429, headers: { "Retry-After": String(regRate.retryAfter), "Cache-Control": "no-store" } },
        );
      }

      if (body.action === "register_options") {
        const existing = await passkeysCol.find({ uid: user.uid }).limit(20).toArray();
        const { challenge } = await createPasskeyChallengeRecord({
          challengesCol,
          purpose: "register",
          uid: user.uid,
          rpId,
          now,
        });
        return NextResponse.json(
          {
            options: {
              challenge,
              rp: { name: "LeadGlut", id: rpId },
              user: {
                id: toBase64Url(user.uid),
                name: user.email || user.uid,
                displayName: user.name || user.email || "LeadGlut User",
              },
              pubKeyCredParams: [
                { type: "public-key", alg: -7 },
                { type: "public-key", alg: -257 },
              ],
              excludeCredentials: existing
                .map((d) => String(d.credentialId || ""))
                .filter(Boolean)
                .map((id) => ({ type: "public-key", id })),
              timeout: 60_000,
              authenticatorSelection: {
                residentKey: "preferred",
                userVerification: "preferred",
              },
              attestation: "none",
            },
          },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }

      // register_verify
      if (!body.challenge || !body.clientDataJSON || !body.attestationObject) {
        return NextResponse.json(
          { error: "Incomplete passkey registration data." },
          { status: 400, headers: { "Cache-Control": "private, no-store" } },
        );
      }
      const consumed = await consumePasskeyChallengeRecord({
        challengesCol: challengesCol as unknown as Record<string, unknown>,
        challenge: body.challenge,
        purpose: "register",
        uid: user.uid,
        now,
      });
      if (!consumed) {
        return NextResponse.json(
          { error: "Passkey registration challenge expired. Please try again." },
          { status: 400, headers: { "Cache-Control": "private, no-store" } },
        );
      }

      const verified = verifyPasskeyRegistration({
        expectedChallenge: String(consumed._id || body.challenge),
        expectedRpId: String(consumed.rpId || rpId),
        allowedOrigins,
        clientDataJSON: body.clientDataJSON,
        attestationObject: body.attestationObject,
      });

      const dup = await passkeysCol.findOne({ credentialId: verified.credentialId });
      if (dup && String(dup.uid || "") !== user.uid) {
        return NextResponse.json(
          { error: "This passkey is already registered to another account." },
          { status: 409, headers: { "Cache-Control": "private, no-store" } },
        );
      }

      const label = (body.label || "").trim() || "Device passkey";
      await passkeysCol.updateOne(
        { credentialId: verified.credentialId } as never,
        {
          $set: {
            uid: user.uid,
            credentialId: verified.credentialId,
            publicKeyPem: verified.publicKeyPem,
            alg: verified.alg,
            signCount: verified.signCount,
            label,
            transports: Array.isArray(body.transports) ? body.transports : [],
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now, lastUsedAt: null },
        },
        { upsert: true },
      );

      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "auth.passkey_registered",
        targetType: "passkey",
        targetId: verified.credentialId.slice(0, 24),
        ip,
        now,
      });

      return NextResponse.json(
        {
          registered: true,
          passkey: {
            credentialId: verified.credentialId,
            label,
            createdAt: now.toISOString(),
            lastUsedAt: null,
          },
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    // Unauthenticated passkey login flow ("login_options" | "login_verify")
    const loginRate = enforceCompositeRateLimit([
      { key: `passkey-login-ip:${ip}`, limit: 25, windowMs: 15 * 60 * 1000 },
      ...(body.credentialId ? [{ key: `passkey-login-cred:${body.credentialId}`, limit: 10, windowMs: 15 * 60 * 1000 }] : []),
    ]);
    if (!loginRate.allowed) {
      return NextResponse.json(
        { error: "Too many passkey sign-in attempts. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(loginRate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    if (body.action === "login_options") {
      const { challenge } = await createPasskeyChallengeRecord({
        challengesCol,
        purpose: "login",
        uid: null,
        rpId,
        now,
      });

      let allowCredentials: Array<{ type: "public-key"; id: string }> = [];
      const rawEmail = (body.email || "").trim().toLowerCase();
      if (rawEmail && rawEmail.includes("@")) {
        const targetUser = await runWithTimeout(
          () => adminServices().auth.getUserByEmail(rawEmail).catch(() => null),
          4_000,
          "Lookup timed out.",
        ).catch(() => null);
        if (targetUser?.uid) {
          const docs = await passkeysCol.find({ uid: targetUser.uid }).limit(10).toArray();
          allowCredentials = docs
            .map((d) => String(d.credentialId || ""))
            .filter(Boolean)
            .map((id) => ({ type: "public-key", id }));
        }
      }

      return NextResponse.json(
        {
          options: {
            challenge,
            rpId,
            allowCredentials,
            timeout: 60_000,
            userVerification: "preferred",
          },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // login_verify
    if (!body.challenge || !body.credentialId || !body.clientDataJSON || !body.authenticatorData || !body.signature) {
      return NextResponse.json(
        { error: "Incomplete passkey sign-in assertion." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const consumedLogin = await consumePasskeyChallengeRecord({
      challengesCol: challengesCol as unknown as Record<string, unknown>,
      challenge: body.challenge,
      purpose: "login",
      now,
    });
    if (!consumedLogin) {
      return NextResponse.json(
        { error: "Passkey sign-in challenge expired. Please try again." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const stored = await passkeysCol.findOne({ credentialId: body.credentialId });
    if (!stored || !stored.uid || !stored.publicKeyPem) {
      return NextResponse.json(
        { error: "Passkey sign-in could not be verified." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const verifiedAssertion = verifyPasskeyAssertion({
      expectedChallenge: String(consumedLogin._id || body.challenge),
      expectedRpId: String(consumedLogin.rpId || rpId),
      allowedOrigins,
      clientDataJSON: body.clientDataJSON,
      authenticatorData: body.authenticatorData,
      signature: body.signature,
      publicKeyPem: String(stored.publicKeyPem),
      prevSignCount: Number(stored.signCount || 0),
    });

    const uid = String(stored.uid);
    const { auth } = adminServices();
    const [fbUser, walletDoc] = await Promise.all([
      runWithTimeout(() => auth.getUser(uid), 5_000, "Account lookup timed out."),
      walletCol ? walletCol.findOne({ _id: uid } as never).catch(() => null) : Promise.resolve(null),
    ]);

    if (fbUser.disabled || (fbUser.email && isDisposableEmail(fbUser.email))) {
      return NextResponse.json(
        { error: "This account is not eligible to sign in." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    const blockedUntil = walletDoc?.blockedUntil ? new Date(String(walletDoc.blockedUntil)) : null;
    if (walletDoc?.permanentlyBlocked || (blockedUntil && blockedUntil.getTime() > now.getTime())) {
      return NextResponse.json(
        { error: "This account is currently blocked." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    await passkeysCol.updateOne(
      { credentialId: body.credentialId } as never,
      { $set: { signCount: verifiedAssertion.newSignCount, lastUsedAt: now, updatedAt: now } },
    );

    const customToken = await runWithTimeout(
      () => auth.createCustomToken(uid, { signInMethod: "passkey" }),
      5_000,
      "Passkey session token generation timed out.",
    );

    await recordAuditEvent({
      actorUid: uid,
      actorRole: "user",
      action: "auth.passkey_login",
      targetType: "passkey",
      targetId: String(body.credentialId).slice(0, 24),
      ip,
      now,
    });

    return NextResponse.json(
      {
        verified: true,
        customToken,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Passkey authentication failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/auth/passkey", handlePost);

async function handleDelete(request: NextRequest) {
  try {
    const csrf = verifySameOriginCsrf({
      method: request.method,
      pathname: "/api/auth/passkey",
      headers: request.headers,
    });
    if (!csrf.allowed) {
      return NextResponse.json(
        { error: csrf.error || "Cross-origin passkey removal blocked.", code: csrf.code || "CSRF_BLOCKED" },
        { status: csrf.status || 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const user = await requireUser(request, { allowQuotaFallback: true });
    const ip = extractClientIp(request.headers);
    const rate = enforceCompositeRateLimit([
      { key: `passkey-del-uid:${user.uid}`, limit: 20, windowMs: 15 * 60 * 1000 },
      { key: `passkey-del-ip:${ip}`, limit: 30, windowMs: 15 * 60 * 1000 },
    ]);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many passkey updates. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, PasskeyDeleteSchema);
    if (!parsedBody.ok) return parsedBody.response;

    const passkeysCol = isMongoConfigured()
      ? await tryMongoCollection<Record<string, unknown>>("user_passkeys")
      : null;
    if (!passkeysCol) {
      return NextResponse.json(
        { error: "Passkey storage unavailable." },
        { status: 503, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const del = await passkeysCol.deleteOne({
      uid: user.uid,
      credentialId: parsedBody.data.credentialId,
    });
    if (!del?.deletedCount) {
      return NextResponse.json(
        { error: "Passkey not found." },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.passkey_deleted",
      targetType: "passkey",
      targetId: parsedBody.data.credentialId.slice(0, 24),
      ip,
    });

    return NextResponse.json(
      { deleted: true },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Could not remove passkey.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export const DELETE = withApiRoute("/api/auth/passkey", handleDelete);
