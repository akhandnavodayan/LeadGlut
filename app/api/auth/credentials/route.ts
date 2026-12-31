import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { invalidateUserAccessCache, requireUser } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { canonicalEmail } from "../../../../lib/email-identity";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import { enforceCompositeRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { logger } from "../../../../lib/structured-logger";
import { recordAuditEvent } from "../../../../lib/audit-log";
import { runWithTimeout } from "../../../../lib/timeout";
import { escapeHtml, safeHttpUrl } from "../../../../lib/html-escape";
import {
  createTwoFactorCookieValue,
  isRecentAuthTime,
  RECENT_AUTH_WINDOW_SECONDS,
  TWO_FACTOR_COOKIE_NAME,
  TWO_FACTOR_TTL_SECONDS,
  validateCredentialEmail,
  validateCredentialPassword,
  verifyStepUpTwoFactorChallenge,
} from "../../../../lib/two-factor";
import { syncWalletAccountToMongo } from "../../../../lib/wallet-mongo";
import { invalidateCachePrefix } from "../../../../lib/ttl-cache";
import { withApiRoute } from "../../../../lib/api-route";
import { CredentialsActionSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

async function sendVerificationEmailBestEffort(auth: ReturnType<typeof adminServices>["auth"], newEmail: string) {
  const smtpPassword = process.env.ZOHO_APP_PASSWORD?.trim();
  if (!smtpPassword) return false;
  const sender = process.env.AUTH_EMAIL_FROM || process.env.ZOHO_SMTP_USER || "contact@webglut.in";
  try {
    const verifyLink = await runWithTimeout(
      () => auth.generateEmailVerificationLink(newEmail),
      8_000,
      "Verification link generation timed out.",
    );
    const safeLink = escapeHtml(safeHttpUrl(verifyLink, { fallback: (process.env.APP_URL || "https://leadglut.in").replace(/\/+$/, "") }));
    const transporter = nodemailer.createTransport({
      host: "smtp.zoho.in",
      port: 465,
      secure: true,
      auth: { user: process.env.ZOHO_SMTP_USER || sender, pass: smtpPassword },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    try {
      await runWithTimeout(
        () =>
          transporter.sendMail({
            from: `"LeadGlut Security" <${sender}>`,
            to: newEmail,
            subject: "Verify your updated LeadGlut email address",
            text: `Your LeadGlut login email was updated to ${newEmail}. Confirm your new email address: ${verifyLink}`,
            html: `<p>Your LeadGlut login email was updated to <strong>${escapeHtml(newEmail)}</strong>.</p><p><a href="${safeLink}">Confirm new email address</a></p>`,
          }),
        18_000,
        "Verification email delivery timed out.",
      );
    } finally {
      transporter.close?.();
    }
    return true;
  } catch (error) {
    logger.warn("credentials.verify_email_send_failed", { error });
    return false;
  }
}

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const ip = extractClientIp(request.headers);
    const rate = enforceCompositeRateLimit([
      { key: `cred-update-uid:${user.uid}`, limit: 8, windowMs: 15 * 60 * 1000 },
      { key: `cred-update-ip:${ip}`, limit: 15, windowMs: 15 * 60 * 1000 },
    ]);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many security credential attempts. Please try again in a few minutes." },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
        },
      );
    }

    const parsedBody = await parseJsonWithSchema(request, CredentialsActionSchema, {
      fallbackMessage: "Unsupported account security action.",
    });
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const action = body.action;

    // 1. Always enforce fresh login / recent password or Google re-authentication
    const authTime = Number(user.auth_time || 0);
    if (!isRecentAuthTime(authTime)) {
      return NextResponse.json(
        {
          error:
            "For your security, please re-enter your current password (or re-verify with Google) before changing your email or password.",
          code: "REAUTH_REQUIRED",
          maxAuthAgeSeconds: RECENT_AUTH_WINDOW_SECONDS,
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    // 2. Always re-prompt for a fresh 2FA code when 2FA is enabled on this account
    const now = new Date();
    const [twoFactorCol, challengesCol] = isMongoConfigured()
      ? await Promise.all([
          tryMongoCollection<Record<string, unknown>>("user_two_factor").catch(() => null),
          tryMongoCollection<Record<string, unknown>>("two_factor_challenges").catch(() => null),
        ])
      : [null, null];

    const stepUp = await verifyStepUpTwoFactorChallenge({
      uid: user.uid,
      code: body.twoFactorCode,
      twoFactorCol,
      challengesCol,
      now,
    });
    if (stepUp.required && stepUp.missingCode) {
      return NextResponse.json(
        {
          error: "Enter a fresh 6-digit authenticator code or backup code to confirm this change.",
          code: "TWO_FACTOR_CODE_REQUIRED",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (stepUp.required && !stepUp.verified) {
      return NextResponse.json(
        {
          error: "Invalid authenticator or backup recovery code.",
          code: "INVALID_TWO_FACTOR_CODE",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { auth, db } = adminServices();

    if (action === "change_password") {
      const checked = validateCredentialPassword(body.newPassword);
      if (!checked.ok) {
        return NextResponse.json(
          { error: checked.error, field: "newPassword" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }

      await runWithTimeout(
        () => auth.updateUser(user.uid, { password: checked.password }),
        8_000,
        "Password update timed out. Please try again.",
      );
      logger.info("credentials.password_updated", {
        userId: user.uid,
        twoFactorVerified: stepUp.required,
        twoFactorMethod: stepUp.method,
      });
      await recordAuditEvent({
        actorUid: user.uid,
        actorRole: "user",
        action: "auth.password_updated",
        targetType: "user",
        targetId: user.uid,
        ip: extractClientIp(request.headers),
        details: { twoFactorVerified: stepUp.required, twoFactorMethod: stepUp.method },
      });

      const res = NextResponse.json(
        {
          updated: true,
          action: "change_password",
          message: "Password updated securely. Other signed-in sessions will be asked to log in again.",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
      if (stepUp.required) {
        const cookieVal = createTwoFactorCookieValue(user.uid, authTime);
        if (cookieVal) {
          res.cookies.set(TWO_FACTOR_COOKIE_NAME, cookieVal, {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/",
            maxAge: TWO_FACTOR_TTL_SECONDS,
          });
        }
      }
      return res;
    }

    // action === "change_email"
    const emailCheck = validateCredentialEmail(body.newEmail, user.email || "");
    if (!emailCheck.ok) {
      return NextResponse.json(
        { error: emailCheck.error, field: "newEmail" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existingOwner = await runWithTimeout(
      () => auth.getUserByEmail(emailCheck.email).catch(() => null),
      6_000,
      "Email availability check timed out.",
    );
    if (existingOwner && existingOwner.uid !== user.uid) {
      return NextResponse.json(
        { error: "That email address is already linked to another account.", field: "newEmail" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    await runWithTimeout(
      () =>
        auth.updateUser(user.uid, {
          email: emailCheck.email,
          emailVerified: false,
        }),
      8_000,
      "Email update timed out. Please try again.",
    );

    const canonical = canonicalEmail(emailCheck.email);
    await Promise.all([
      syncWalletAccountToMongo(
        user.uid,
        {
          email: emailCheck.email,
          canonicalEmail: canonical,
          emailVerified: false,
        },
        now,
      ).catch(() => false),
      db
        .collection("users")
        .doc(user.uid)
        .set(
          {
            email: emailCheck.email,
            canonicalEmail: canonical,
            emailVerified: false,
            updatedAt: now,
          },
          { merge: true },
        )
        .catch(() => undefined),
    ]);

    invalidateUserAccessCache(user.uid);
    invalidateCachePrefix("admin:");
    const verificationSent = await sendVerificationEmailBestEffort(auth, emailCheck.email);
    logger.info("credentials.email_updated", {
      userId: user.uid,
      twoFactorVerified: stepUp.required,
      twoFactorMethod: stepUp.method,
      verificationSent,
    });
    await recordAuditEvent({
      actorUid: user.uid,
      actorRole: "user",
      action: "auth.email_updated",
      targetType: "user",
      targetId: user.uid,
      ip: extractClientIp(request.headers),
      details: { twoFactorVerified: stepUp.required, verificationSent },
    });

    const res = NextResponse.json(
      {
        updated: true,
        action: "change_email",
        email: emailCheck.email,
        emailVerified: false,
        verificationSent,
        message: verificationSent
          ? `Login email updated to ${emailCheck.email}. Verify the link sent to your new inbox.`
          : `Login email updated to ${emailCheck.email}. Please verify your new email before next sign-in.`,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
    if (stepUp.required) {
      const cookieVal = createTwoFactorCookieValue(user.uid, authTime);
      if (cookieVal) {
        res.cookies.set(TWO_FACTOR_COOKIE_NAME, cookieVal, {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: TWO_FACTOR_TTL_SECONDS,
        });
      }
    }
    return res;
  } catch (error) {
    const resolved = resolveApiError(error, "Account security update failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/auth/credentials", handlePost);
