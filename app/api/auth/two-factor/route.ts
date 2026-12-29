import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import QRCode from "qrcode";
import { hasValidTwoFactorSession, requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { enforceCompositeRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { runWithTimeout } from "../../../../lib/timeout";
import {
  buildOtpAuthUri,
  createTwoFactorCookieValue,
  decryptTwoFactorSecret,
  encryptTwoFactorSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  getUserTwoFactorRecord,
  hashRecoveryCode,
  TWO_FACTOR_COOKIE_NAME,
  TWO_FACTOR_TTL_SECONDS,
  verifyTotpCode,
} from "../../../../lib/two-factor";
import { withApiRoute } from "../../../../lib/api-route";

export const runtime = "nodejs";

function attachVerifiedCookie(response: NextResponse, uid: string, authTime?: number) {
  const value = createTwoFactorCookieValue(uid, authTime || 0);
  if (!value) return response;
  response.cookies.set(TWO_FACTOR_COOKIE_NAME, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TWO_FACTOR_TTL_SECONDS,
  });
  return response;
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true, skipTwoFactorCheck: true });
    const doc = await getUserTwoFactorRecord(user.uid);
    const enabled = Boolean(doc?.enabled === true && doc?.encryptedSecret);
    return NextResponse.json(
      {
        enabled,
        verified: !enabled || hasValidTwoFactorSession(request, user),
        backupCodesRemaining: Array.isArray(doc?.recoveryHashes) ? doc.recoveryHashes.length : 0,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Two-factor status could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const GET = withApiRoute("/api/auth/two-factor", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true, skipTwoFactorCheck: true });
    const ip = extractClientIp(request.headers);
    const rate = enforceCompositeRateLimit([
      { key: `2fa-uid:${user.uid}`, limit: 15, windowMs: 15 * 60 * 1000 },
      { key: `2fa-ip:${ip}`, limit: 30, windowMs: 15 * 60 * 1000 },
    ]);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many two-factor attempts. Please wait a few minutes." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    if (!isMongoConfigured()) {
      return NextResponse.json(
        { error: "Database connection required for two-factor authentication." },
        { status: 503 },
      );
    }
    const twoFactorCol = await tryMongoCollection<Record<string, unknown>>("user_two_factor");
    const challengesCol = await tryMongoCollection<Record<string, unknown>>("two_factor_challenges");
    if (!twoFactorCol || !challengesCol) {
      return NextResponse.json(
        { error: "Two-factor storage is temporarily unavailable." },
        { status: 503 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: string;
      code?: string;
    };
    const action = String(body.action || "").trim();
    const now = new Date();
    const existing = await twoFactorCol.findOne({ uid: user.uid }).catch(() => null);

    if (action === "setup") {
      const secret = generateTotpSecret();
      const otpauthUri = buildOtpAuthUri({
        secret,
        email: user.email || user.uid,
        issuer: "LeadGlut",
      });
      const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 210, margin: 1 });
      const encryptedPending = encryptTwoFactorSecret(secret);
      await twoFactorCol.updateOne(
        { uid: user.uid },
        {
          $set: {
            uid: user.uid,
            pendingEncryptedSecret: encryptedPending,
            updatedAt: now,
          },
          $setOnInsert: { enabled: false, createdAt: now },
        },
        { upsert: true },
      );
      return NextResponse.json(
        { secret, otpauthUri, qrDataUrl },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "confirm_setup") {
      const code = String(body.code || "").trim();
      const pendingEncrypted = typeof existing?.pendingEncryptedSecret === "string"
        ? existing.pendingEncryptedSecret
        : "";
      if (!pendingEncrypted) {
        return NextResponse.json(
          { error: "Generate a QR setup key first." },
          { status: 400 },
        );
      }
      const secret = decryptTwoFactorSecret(pendingEncrypted);
      if (!verifyTotpCode(secret, code)) {
        return NextResponse.json(
          { error: "Invalid 6-digit authenticator code. Try the current code in your app." },
          { status: 400 },
        );
      }
      const recoveryCodes = generateRecoveryCodes(8);
      const recoveryHashes = recoveryCodes.map((item) => hashRecoveryCode(item));
      await twoFactorCol.updateOne(
        { uid: user.uid },
        {
          $set: {
            uid: user.uid,
            enabled: true,
            encryptedSecret: pendingEncrypted,
            recoveryHashes,
            updatedAt: now,
            enabledAt: now,
          },
          $unset: { pendingEncryptedSecret: "" },
        },
        { upsert: true },
      );
      const response = NextResponse.json(
        {
          enabled: true,
          verified: true,
          recoveryCodes,
          message: "Two-factor authentication is now enabled.",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
      return attachVerifiedCookie(response, user.uid, Number(user.auth_time || 0));
    }

    if (action === "send_email_otp") {
      if (!existing?.enabled) {
        return NextResponse.json({ error: "2FA is not enabled on this account." }, { status: 400 });
      }
      const email = user.email?.trim();
      const password = process.env.ZOHO_APP_PASSWORD;
      const sender =
        process.env.AUTH_EMAIL_FROM || process.env.ZOHO_SMTP_USER || "contact@webglut.in";
      if (!email || !password) {
        return NextResponse.json(
          { error: "Email OTP delivery is not configured. Use your authenticator app or recovery code." },
          { status: 503 },
        );
      }
      const otp = String(crypto.randomInt(100000, 999999));
      const otpHash = hashRecoveryCode(otp);
      await challengesCol.updateOne(
        { _id: user.uid } as never,
        {
          $set: {
            uid: user.uid,
            otpHash,
            createdAt: now,
            expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
          },
        },
        { upsert: true },
      );
      const transporter = nodemailer.createTransport({
        host: process.env.ZOHO_SMTP_HOST || "smtp.zoho.in",
        port: Number(process.env.ZOHO_SMTP_PORT || 465),
        secure: true,
        auth: { user: process.env.ZOHO_SMTP_USER || sender, pass: password },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      try {
        await runWithTimeout(
          () =>
            transporter.sendMail({
              from: `"LeadGlut Security" <${sender}>`,
              to: email,
              subject: `Your LeadGlut 2FA verification code: ${otp}`,
              text: `Your one-time LeadGlut verification code is ${otp}. It expires in 10 minutes. If you did not attempt to sign in, reset your password immediately.`,
            }),
          18_000,
          "Email delivery timed out while sending the 2FA verification code.",
        );
      } finally {
        transporter.close?.();
      }
      return NextResponse.json(
        { sent: true, message: `6-digit backup code sent to ${email}.` },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "verify") {
      if (!existing?.enabled || typeof existing.encryptedSecret !== "string") {
        const res = NextResponse.json({ verified: true });
        return attachVerifiedCookie(res, user.uid, Number(user.auth_time || 0));
      }
      const rawCode = String(body.code || "").trim();
      if (!rawCode) {
        return NextResponse.json({ error: "Enter your 6-digit code or backup code." }, { status: 400 });
      }
      const secret = decryptTwoFactorSecret(existing.encryptedSecret);
      let ok = verifyTotpCode(secret, rawCode);

      if (!ok && /^\d{6}$/.test(rawCode)) {
        const challenge = await challengesCol.findOne({ _id: user.uid } as never).catch(() => null);
        if (
          challenge &&
          typeof challenge.otpHash === "string" &&
          challenge.expiresAt &&
          new Date(challenge.expiresAt as string | number | Date).getTime() > Date.now()
        ) {
          const candidateHash = hashRecoveryCode(rawCode);
          if (candidateHash === challenge.otpHash) {
            ok = true;
            await challengesCol.deleteOne({ _id: user.uid } as never).catch(() => undefined);
          }
        }
      }

      if (!ok && Array.isArray(existing.recoveryHashes)) {
        const candidateHash = hashRecoveryCode(rawCode);
        const matchIndex = existing.recoveryHashes.indexOf(candidateHash);
        if (matchIndex >= 0) {
          ok = true;
          const remaining = existing.recoveryHashes.filter((_, idx) => idx !== matchIndex);
          await twoFactorCol.updateOne(
            { uid: user.uid },
            { $set: { recoveryHashes: remaining, updatedAt: now } },
          );
        }
      }

      if (!ok) {
        return NextResponse.json(
          { error: "Invalid two-factor or recovery code." },
          { status: 400 },
        );
      }

      const response = NextResponse.json(
        { verified: true, message: "Two-factor verification complete." },
        { headers: { "Cache-Control": "no-store" } },
      );
      return attachVerifiedCookie(response, user.uid, Number(user.auth_time || 0));
    }

    if (action === "disable") {
      if (!existing?.enabled || typeof existing.encryptedSecret !== "string") {
        const res = NextResponse.json({ enabled: false, message: "Two-factor authentication is off." });
        res.cookies.delete(TWO_FACTOR_COOKIE_NAME);
        return res;
      }
      const rawCode = String(body.code || "").trim();
      const secret = decryptTwoFactorSecret(existing.encryptedSecret);
      const codeMatches =
        verifyTotpCode(secret, rawCode) ||
        (Array.isArray(existing.recoveryHashes) && existing.recoveryHashes.includes(hashRecoveryCode(rawCode)));
      if (!codeMatches) {
        return NextResponse.json(
          { error: "Enter a valid 6-digit authenticator code or recovery code to disable 2FA." },
          { status: 400 },
        );
      }
      await twoFactorCol.updateOne(
        { uid: user.uid },
        {
          $set: { enabled: false, recoveryHashes: [], updatedAt: now },
          $unset: { encryptedSecret: "", pendingEncryptedSecret: "" },
        },
      );
      const res = NextResponse.json(
        { enabled: false, verified: true, message: "Two-factor authentication disabled." },
        { headers: { "Cache-Control": "no-store" } },
      );
      res.cookies.set(TWO_FACTOR_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
      return res;
    }

    return NextResponse.json({ error: "Unsupported 2FA action." }, { status: 400 });
  } catch (error) {
    const resolved = resolveApiError(error, "Two-factor action failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status },
    );
  }
}

export const POST = withApiRoute("/api/auth/two-factor", handlePost);
