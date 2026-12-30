import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "../../../lib/api-auth";
import { traceFetch } from "../../../lib/telemetry";
import { adminServices } from "../../../lib/firebase-admin";
import { enforceRateLimit } from "../../../lib/rate-limit";
import {
  ClientIntegrationError,
  assertPublicSmtpHost,
  decryptSecret,
  encryptSecret,
  normalizeInstagramCookieInput,
  normalizeInstagramHandle,
  normalizeInstagramLoginInput,
  redactEmailIntegration,
  redactInstagramIntegration,
  sendEmailWithClientIntegration,
  validateEmailIntegrationInput,
} from "../../../lib/client-email";
import { isFirestoreQuotaOpen, isQuotaExceededError, resolveApiError, runFirestoreWithGuard } from "../../../lib/api-errors";
import { isMongoConfigured, tryMongoCollection } from "../../../lib/mongo-client";
import { loadMongoWalletAccount } from "../../../lib/wallet-mongo";
import { assertWorkspaceRole, resolveWorkspaceForUser } from "../../../lib/team-store";
import {
  disconnectUserEmailIntegration,
  disconnectUserSmsIntegration,
  loadUserIntegrations,
  saveUserEmailIntegration,
  saveUserInstagramIntegration,
  saveUserSmsIntegration,
} from "../../../lib/integrations-store";
import {
  normalizeSmsPhone,
  redactSmsIntegration,
  sendSmsWithClientIntegration,
  validateSmsIntegrationInput,
} from "../../../lib/sms-integration";
import { withApiRoute } from "../../../lib/api-route";
import { GenericObjectBodySchema, parseJsonWithSchema } from "../../../lib/validation-schemas";
import { assertNoPrivilegedFieldTampering } from "../../../lib/field-permissions";

export const runtime = "nodejs";

function outreachWorkerService() {
  const url = (process.env.INSTAGRAM_SERVER_URL || process.env.WHATSAPP_SERVER_URL)?.trim().replace(/\/+$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY;
  if (!url || !apiKey) {
    throw new ClientIntegrationError(
      "Instagram automation worker is not configured on the server.",
      503,
      "WORKER_NOT_CONFIGURED",
    );
  }
  return { url, apiKey };
}

async function handleGet(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    const ownerUid = workspace.workspaceOwnerUid;
    const { email, privateEmail, instagram, privateInstagram, sms, privateSms } = await loadUserIntegrations(db, ownerUid);
    const emailSummary = email || (privateEmail ? redactEmailIntegration(privateEmail) : null);
    const instagramSummary =
      instagram || privateInstagram
        ? redactInstagramIntegration({
            ...(instagram || {}),
            hasPassword: Boolean(privateInstagram?.encryptedPassword || instagram?.hasPassword),
          })
        : null;
    const rawSmsSummary = sms || (privateSms ? redactSmsIntegration(privateSms) : null);
    let smsSummary: Record<string, unknown> | null = rawSmsSummary ? { ...rawSmsSummary } : null;
    if (isMongoConfigured()) {
      const [gmCol, mongoAccount] = await Promise.all([
        tryMongoCollection<Record<string, unknown>>("google_messages_sessions"),
        loadMongoWalletAccount(ownerUid).catch(() => null),
      ]);
      const gmSession = gmCol ? await gmCol.findOne({ _id: ownerUid } as never).catch(() => null) : null;
      const day = new Date().toISOString().slice(0, 10);
      const usedToday = mongoAccount?.smsDay === day ? Number(mongoAccount.smsCount ?? 0) : 0;
      const dailyLimit = 100;
      if (gmSession?.linked === true && (!smsSummary || smsSummary.enabled === false || smsSummary.provider === "google_messages")) {
        smsSummary = {
          ...(smsSummary || {}),
          provider: "google_messages",
          enabled: true,
          verified: true,
          dailyLimit,
          usedToday,
          remainingToday: Math.max(0, dailyLimit - usedToday),
          phoneLabel: typeof gmSession.phoneLabel === "string" ? gmSession.phoneLabel : "",
        };
      } else if (smsSummary?.provider === "google_messages") {
        smsSummary = {
          ...smsSummary,
          dailyLimit,
          usedToday,
          remainingToday: Math.max(0, dailyLimit - usedToday),
        };
      }
    }
    if (workspace.isSubAccount && workspace.role === "telecaller") {
      const igSafe = (instagramSummary || null) as Record<string, unknown> | null;
      const emSafe = (emailSummary || null) as Record<string, unknown> | null;
      return NextResponse.json(
        {
          email: {
            configured: Boolean(emSafe?.configured),
          },
          instagram: {
            connected: Boolean(igSafe?.connected),
            authState: typeof igSafe?.authState === "string" ? igSafe.authState : "disconnected",
          },
          sms: {
            configured: Boolean(smsSummary?.configured || smsSummary?.enabled),
            enabled: Boolean(smsSummary?.enabled),
            provider: typeof smsSummary?.provider === "string" ? smsSummary.provider : "google_messages",
            verified: Boolean(smsSummary?.verified),
            dailyLimit: Number(smsSummary?.dailyLimit ?? 100),
            usedToday: Number(smsSummary?.usedToday ?? 0),
            remainingToday: Number(smsSummary?.remainingToday ?? 100),
          },
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      {
        email: redactEmailIntegration(emailSummary),
        instagram: redactInstagramIntegration(instagramSummary),
        sms: redactSmsIntegration(smsSummary),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const resolved = resolveApiError(error, "Integrations could not be loaded.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/integrations", handleGet);

async function handlePost(request: NextRequest) {
  try {
    const user = await requireUser(request, { allowQuotaFallback: true });
    const rate = enforceRateLimit(`integrations-write:${user.uid}`, 60, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Too many integration updates. Try again shortly." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }

    const { db } = adminServices();
    const workspace = await resolveWorkspaceForUser(db, user);
    assertWorkspaceRole(workspace, ["owner"], "modify workspace integrations");
    const parsedBody = await parseJsonWithSchema(request, GenericObjectBodySchema);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data as Record<string, unknown>;
    assertNoPrivilegedFieldTampering(body, null);
    const provider = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : "";
    const now = new Date();

    if (provider === "instagram" || provider === "instagram_login") {
      const { instagram: existingInstagram, privateInstagram } = await loadUserIntegrations(db, user.uid);
      const existingEncrypted = typeof privateInstagram?.encryptedPassword === "string"
        ? privateInstagram.encryptedPassword
        : "";
      const validated = normalizeInstagramLoginInput(body, existingEncrypted);
      const rawPassword = validated.rawPassword || (existingEncrypted ? decryptSecret(existingEncrypted) : "");
      if (!rawPassword && !validated.twoFactorCode) {
        throw new ClientIntegrationError("Enter your Instagram password.", 400, "MISSING_INSTAGRAM_PASSWORD");
      }

      const { url, apiKey } = outreachWorkerService();
      const checkTwoFactorApproval = Boolean(body.checkTwoFactorApproval);
      let workerResponse: Response;
      try {
        workerResponse = await traceFetch(`${url}/api/instagram/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({
            userId: user.uid,
            loginId: validated.loginId,
            password: rawPassword,
            twoFactorCode: validated.twoFactorCode,
            checkTwoFactorApproval,
            fallbackHandle: validated.normalizedHandle?.handle || String(existingInstagram?.handle || ""),
          }),
          signal: AbortSignal.timeout(95_000),
          cache: "no-store",
        });
      } catch {
        throw new ClientIntegrationError(
          "Instagram worker service is offline or timed out. Start whatsapp-server and try again.",
          503,
          "WORKER_UNAVAILABLE",
        );
      }

      const loginResult = (await workerResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        requiresTwoFactor?: boolean;
        twoFactorMethod?: string;
        authState?: string;
        handle?: string;
        displayHandle?: string;
        profileUrl?: string;
        message?: string;
        error?: string;
      };

      const encryptedPassword = validated.rawPassword
        ? encryptSecret(validated.rawPassword)
        : existingEncrypted;

      if (workerResponse.status === 202 && loginResult.requiresTwoFactor) {
        const pendingHandle = validated.normalizedHandle?.handle || String(existingInstagram?.handle || "");
        const publicPending = {
          connected: false,
          handle: pendingHandle,
          displayHandle: pendingHandle ? `@${pendingHandle}` : "",
          profileUrl: pendingHandle ? `https://www.instagram.com/${pendingHandle}/` : "",
          loginVerified: false,
          hasPassword: Boolean(encryptedPassword),
          authState: "requires_2fa",
          error: null,
          updatedAt: now,
        };
        const privatePending = {
          connected: false,
          handle: pendingHandle,
          loginId: validated.loginId,
          encryptedPassword,
          hasPassword: Boolean(encryptedPassword),
          authState: "requires_2fa",
          updatedAt: now,
        };
        await saveUserInstagramIntegration(db, user.uid, publicPending, now, privatePending);
        return NextResponse.json(
          {
            requiresTwoFactor: true,
            twoFactorMethod: loginResult.twoFactorMethod || "code",
            challengeType: "2fa",
            message: loginResult.message || "Enter the 6-digit 2FA verification code from Instagram.",
            instagram: redactInstagramIntegration(publicPending),
          },
          { status: 202, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (!workerResponse.ok || !loginResult.ok || !loginResult.handle) {
        return NextResponse.json(
          {
            error: loginResult.error || "Instagram login could not be completed.",
            code: loginResult.authState === "checkpoint" ? "INSTAGRAM_CHECKPOINT" : "INSTAGRAM_LOGIN_FAILED",
            ...(loginResult.requiresTwoFactor ? { requiresTwoFactor: true } : {}),
            ...(loginResult.twoFactorMethod ? { twoFactorMethod: loginResult.twoFactorMethod } : {}),
          },
          { status: workerResponse.ok ? 400 : workerResponse.status, headers: { "Cache-Control": "no-store" } },
        );
      }

      const resolved = normalizeInstagramHandle(loginResult.handle);
      const publicInstagram = {
        connected: true,
        handle: resolved.handle,
        displayHandle: resolved.displayHandle,
        profileUrl: resolved.profileUrl,
        loginVerified: true,
        hasPassword: true,
        authState: "connected",
        error: null,
        connectedAt: now,
        updatedAt: now,
      };
      const privatePayload = {
        connected: true,
        handle: resolved.handle,
        loginId: validated.loginId,
        encryptedPassword,
        hasPassword: true,
        authState: "connected",
        updatedAt: now,
      };
      await saveUserInstagramIntegration(db, user.uid, publicInstagram, now, privatePayload);
      return NextResponse.json(
        {
          message: `Instagram ${resolved.displayHandle} logged in and connected.`,
          instagram: redactInstagramIntegration(publicInstagram),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "instagram_cookie") {
      const { instagram: existingInstagram, privateInstagram } = await loadUserIntegrations(db, user.uid);
      const existingEncrypted = typeof privateInstagram?.encryptedPassword === "string"
        ? privateInstagram.encryptedPassword
        : "";
      const validated = normalizeInstagramCookieInput(body);
      const { url, apiKey } = outreachWorkerService();
      let workerResponse: Response;
      try {
        workerResponse = await traceFetch(`${url}/api/instagram/session`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({
            userId: user.uid,
            sessionCookie: validated.sessionCookie,
            fallbackHandle: validated.normalizedHandle?.handle || String(existingInstagram?.handle || ""),
          }),
          signal: AbortSignal.timeout(45_000),
          cache: "no-store",
        });
      } catch {
        throw new ClientIntegrationError(
          "Instagram worker service is offline or timed out. Start whatsapp-server and try again.",
          503,
          "WORKER_UNAVAILABLE",
        );
      }

      const sessionResult = (await workerResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        authState?: string;
        handle?: string;
        error?: string;
      };
      if (!workerResponse.ok || !sessionResult.ok || !sessionResult.handle) {
        return NextResponse.json(
          {
            error: sessionResult.error || "Instagram session cookie could not be verified.",
            code: sessionResult.authState === "checkpoint" ? "INSTAGRAM_CHECKPOINT" : "INSTAGRAM_COOKIE_INVALID",
          },
          { status: workerResponse.ok ? 400 : workerResponse.status, headers: { "Cache-Control": "no-store" } },
        );
      }

      const resolved = normalizeInstagramHandle(sessionResult.handle);
      const publicInstagram = {
        connected: true,
        handle: resolved.handle,
        displayHandle: resolved.displayHandle,
        profileUrl: resolved.profileUrl,
        loginVerified: true,
        hasPassword: Boolean(existingEncrypted),
        authState: "connected",
        authMode: "cookie",
        error: null,
        connectedAt: now,
        updatedAt: now,
      };
      const privatePayload = {
        connected: true,
        handle: resolved.handle,
        loginId: resolved.handle,
        ...(existingEncrypted ? { encryptedPassword: existingEncrypted } : {}),
        hasPassword: Boolean(existingEncrypted),
        authState: "connected",
        authMode: "cookie",
        updatedAt: now,
      };
      await saveUserInstagramIntegration(db, user.uid, publicInstagram, now, privatePayload);
      return NextResponse.json(
        {
          message: `Instagram ${resolved.displayHandle} connected via browser session cookie.`,
          instagram: redactInstagramIntegration(publicInstagram),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "instagram_disconnect") {
      try {
        const { url, apiKey } = outreachWorkerService();
        await traceFetch(`${url}/api/instagram/disconnect`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({ userId: user.uid }),
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
        }).catch(() => undefined);
      } catch {
        // Disconnect cleanly in DB even if worker URL isn't active.
      }
      const instagram = {
        connected: false,
        handle: "",
        displayHandle: "",
        profileUrl: "",
        loginVerified: false,
        hasPassword: false,
        authState: "disconnected",
        error: null,
        connectedAt: null,
        updatedAt: now,
      };
      await saveUserInstagramIntegration(db, user.uid, instagram, now, null);
      return NextResponse.json(
        {
          message: "Instagram account unlinked.",
          instagram: redactInstagramIntegration(null),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "email" || provider === "email_test") {
      const { privateEmail } = await loadUserIntegrations(db, user.uid);
      const existingEncrypted = typeof privateEmail?.encryptedPassword === "string"
        ? privateEmail.encryptedPassword
        : "";
      const validated = validateEmailIntegrationInput(body, existingEncrypted);
      await assertPublicSmtpHost(validated.host);

      const encryptedPassword = validated.rawPassword
        ? encryptSecret(validated.rawPassword)
        : existingEncrypted;

      const privatePayload = {
        configured: true,
        fromName: validated.fromName,
        fromEmail: validated.fromEmail,
        replyTo: validated.replyTo,
        host: validated.host,
        port: validated.port,
        secure: validated.secure,
        username: validated.username,
        encryptedPassword,
        hasPassword: true,
        updatedAt: now,
      };
      const publicSummary = {
        configured: true,
        fromName: validated.fromName,
        fromEmail: validated.fromEmail,
        replyTo: validated.replyTo,
        host: validated.host,
        port: validated.port,
        secure: validated.secure,
        username: validated.username,
        hasPassword: true,
        updatedAt: now,
      };

      await saveUserEmailIntegration(db, user.uid, privatePayload, publicSummary, now);

      if (provider === "email_test") {
        const testRecipient = user.email || validated.fromEmail;
        await sendEmailWithClientIntegration({
          config: privatePayload,
          to: testRecipient,
          subject: "LeadGlut client email sender connected",
          text: `Your custom email integration (${validated.fromEmail} via ${validated.host}) is working properly.`,
        });
      }

      return NextResponse.json(
        {
          message:
            provider === "email_test"
              ? `Saved and sent a test email to ${user.email || validated.fromEmail}.`
              : `Email integration saved (${validated.fromEmail}).`,
          email: redactEmailIntegration(publicSummary),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "email_disconnect") {
      await disconnectUserEmailIntegration(db, user.uid, now);
      return NextResponse.json(
        {
          message: "Email integration disconnected.",
          email: redactEmailIntegration(null),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "google_messages") {
      let gmSession: Record<string, unknown> | null = null;
      if (isMongoConfigured()) {
        const gmCol = await tryMongoCollection<Record<string, unknown>>("google_messages_sessions");
        gmSession = gmCol ? await gmCol.findOne({ _id: user.uid } as never).catch(() => null) : null;
      }
      if (!gmSession || gmSession.linked !== true) {
        throw new ClientIntegrationError(
          "Scan the Google Messages QR code first to link your Android mobile.",
          409,
          "GOOGLE_MESSAGES_NOT_CONNECTED",
        );
      }
      const mongoAccount = await loadMongoWalletAccount(user.uid).catch(() => null);
      const day = now.toISOString().slice(0, 10);
      const usedToday = mongoAccount?.smsDay === day ? Number(mongoAccount.smsCount ?? 0) : 0;
      const dailyLimit = 100;
      const publicPayload: Record<string, unknown> = {
        provider: "google_messages",
        accountSid: "",
        fromNumber: "",
        senderId: "",
        route: "",
        templateId: "",
        webhookUrl: "",
        authHeaderName: "",
        hasSecret: false,
        enabled: true,
        verified: true,
        dailyLimit,
        usedToday,
        remainingToday: Math.max(0, dailyLimit - usedToday),
        phoneLabel: typeof gmSession.phoneLabel === "string" ? gmSession.phoneLabel : "",
        lastVerifiedAt: now.toISOString(),
        lastError: "",
        updatedAt: now,
      };
      const privatePayload: Record<string, unknown> = {
        ...publicPayload,
        encryptedSecret: "",
      };
      await saveUserSmsIntegration(db, user.uid, privatePayload, publicPayload, now);
      return NextResponse.json(
        {
          message: `Google Messages connected (${dailyLimit - usedToday}/${dailyLimit} free SIM SMS left today).`,
          sms: redactSmsIntegration(publicPayload),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "sms" || provider === "sms_test") {
      const { sms: existingSms, privateSms } = await loadUserIntegrations(db, user.uid);
      const existingEncrypted = typeof privateSms?.encryptedSecret === "string"
        ? privateSms.encryptedSecret
        : "";
      const existingProvider = typeof privateSms?.provider === "string"
        ? privateSms.provider
        : typeof existingSms?.provider === "string"
          ? existingSms.provider
          : "";
      const { config, encryptedSecret } = await validateSmsIntegrationInput(
        {
          ...body,
          provider:
            typeof body.smsProvider === "string" && body.smsProvider.trim()
              ? body.smsProvider
              : existingProvider || "twilio",
        },
        existingEncrypted,
        existingProvider,
      );

      if (config.provider === "google_messages") {
        let gmLinked = false;
        let phoneLabel = "";
        if (isMongoConfigured()) {
          const gmCol = await tryMongoCollection<Record<string, unknown>>("google_messages_sessions");
          const gmDoc = gmCol ? await gmCol.findOne({ _id: user.uid } as never).catch(() => null) : null;
          gmLinked = gmDoc?.linked === true;
          phoneLabel = typeof gmDoc?.phoneLabel === "string" ? gmDoc.phoneLabel : "";
        }
        if (!gmLinked) {
          throw new ClientIntegrationError(
            "Link Google Messages via QR code first before saving.",
            409,
            "GOOGLE_MESSAGES_NOT_CONNECTED",
          );
        }
        const mongoAccount = await loadMongoWalletAccount(user.uid).catch(() => null);
        const day = now.toISOString().slice(0, 10);
        const usedToday = mongoAccount?.smsDay === day ? Number(mongoAccount.smsCount ?? 0) : 0;
        const publicGm: Record<string, unknown> = {
          ...config,
          verified: true,
          dailyLimit: 100,
          usedToday,
          remainingToday: Math.max(0, 100 - usedToday),
          phoneLabel,
          lastVerifiedAt: now.toISOString(),
          lastError: "",
          updatedAt: now,
        };
        await saveUserSmsIntegration(db, user.uid, { ...publicGm, encryptedSecret: "" }, publicGm, now);
        return NextResponse.json(
          {
            message: `Google Messages connected (${Math.max(0, 100 - usedToday)}/100 SIM SMS available today).`,
            sms: redactSmsIntegration(publicGm),
          },
          { headers: { "Cache-Control": "no-store" } },
        );
      }

      let verified = Boolean(existingSms?.verified && existingProvider === config.provider);
      let lastVerifiedAt = existingProvider === config.provider ? existingSms?.lastVerifiedAt || null : null;

      const privatePayload: Record<string, unknown> = {
        ...config,
        encryptedSecret,
        verified,
        lastVerifiedAt,
        lastError: "",
        updatedAt: now,
      };
      const publicSummary: Record<string, unknown> = {
        ...config,
        verified,
        lastVerifiedAt,
        lastError: "",
        updatedAt: now,
      };

      await saveUserSmsIntegration(db, user.uid, privatePayload, publicSummary, now);

      let testedRecipient = "";
      if (provider === "sms_test") {
        let candidatePhone = typeof body.testPhone === "string" ? body.testPhone.trim() : "";
        if (!candidatePhone) {
          const mongoAccount = await loadMongoWalletAccount(user.uid).catch(() => null);
          if (mongoAccount) {
            candidatePhone = String(mongoAccount.phoneE164 || mongoAccount.phone || "").trim();
          } else if (!isFirestoreQuotaOpen()) {
            const userSnap = await runFirestoreWithGuard(() => db.collection("users").doc(user.uid).get(), 2500).catch((error) => {
              if (isQuotaExceededError(error)) return null;
              return null;
            });
            const userData = userSnap?.data() || {};
            candidatePhone = String(userData.phoneE164 || userData.phone || "").trim();
          }
        }
        if (!candidatePhone) {
          throw new ClientIntegrationError(
            "Enter a test phone number or verify your mobile number to send a test SMS.",
            400,
            "MISSING_TEST_PHONE",
          );
        }
        const normalizedTarget = normalizeSmsPhone(candidatePhone);
        await sendSmsWithClientIntegration({
          config: privatePayload,
          encryptedSecret,
          to: normalizedTarget,
          text: `LeadGlut SMS sender (${config.provider.toUpperCase()}) is connected and ready.`,
        });
        verified = true;
        lastVerifiedAt = now.toISOString();
        testedRecipient = normalizedTarget;
        privatePayload.verified = true;
        privatePayload.lastVerifiedAt = lastVerifiedAt;
        publicSummary.verified = true;
        publicSummary.lastVerifiedAt = lastVerifiedAt;
        await saveUserSmsIntegration(db, user.uid, privatePayload, publicSummary, now);
      }

      return NextResponse.json(
        {
          message:
            provider === "sms_test"
              ? `Saved and sent a test SMS to ${testedRecipient}.`
              : `SMS integration saved (${config.provider.toUpperCase()}).`,
          sms: redactSmsIntegration(publicSummary),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (provider === "sms_disconnect") {
      try {
        const { url, apiKey } = outreachWorkerService();
        await traceFetch(`${url}/api/google-messages/disconnect`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
          },
          body: JSON.stringify({ userId: user.uid }),
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
        }).catch(() => undefined);
      } catch {
        // Disconnect cleanly even when worker isn't active
      }
      await disconnectUserSmsIntegration(db, user.uid, now);
      return NextResponse.json(
        {
          message: "SMS integration disconnected.",
          sms: redactSmsIntegration(null),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json({ error: "Unsupported integration provider action." }, { status: 400 });
  } catch (error) {
    if (error instanceof ClientIntegrationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const resolved = resolveApiError(error, "Integration request failed.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const POST = withApiRoute("/api/integrations", handlePost);
