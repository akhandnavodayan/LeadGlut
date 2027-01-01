import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../../lib/api-auth";
import { resolveApiError } from "../../../../lib/api-errors";
import { withApiRoute } from "../../../../lib/api-route";
import { recordAuditEvent } from "../../../../lib/audit-log";
import { adminServices } from "../../../../lib/firebase-admin";
import { isMongoConfigured, tryMongoCollection } from "../../../../lib/mongo-client";
import {
  buildOpaqueSenderKey,
  getOtpSenderConfig,
  maskOtpSenderId,
  setOtpSenderConfig,
} from "../../../../lib/otp-sender-config";
import { normalizePhoneToE164 } from "../../../../lib/phone-identity";
import { generatePhoneLoginOtp, sendPhoneLoginOtpSms } from "../../../../lib/phone-login-otp";
import { enforceRateLimit, extractClientIp } from "../../../../lib/rate-limit";
import { AdminOtpSenderPostSchema, parseJsonWithSchema } from "../../../../lib/validation-schemas";

export const runtime = "nodejs";

function smsWorkerCredentials() {
  const url = (process.env.WHATSAPP_SERVER_URL || process.env.INSTAGRAM_SERVER_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const apiKey = (process.env.WHATSAPP_SERVER_API_KEY || "").trim();
  return { url, apiKey, configured: Boolean(url && apiKey) };
}

async function fetchWorkerGmStatus(
  targetUid: string,
  options: { start?: boolean; restore?: boolean; retry?: boolean } = {},
) {
  const { url, apiKey, configured } = smsWorkerCredentials();
  if (!configured || !targetUid) {
    return {
      status: "disconnected",
      state: "disconnected",
      linked: false,
      phoneLabel: null,
      qrDataUrl: null,
      authStep: null,
      authPrompt: null,
      hasCodeInput: false,
      workerConfigured: configured,
    };
  }
  const workerUrl = new URL(`${url}/api/google-messages/status`);
  workerUrl.searchParams.set("userId", targetUid);
  if (options.start) workerUrl.searchParams.set("start", "1");
  if (options.restore) workerUrl.searchParams.set("restore", "1");
  if (options.retry) workerUrl.searchParams.set("retry", "1");

  const upstream = await fetch(workerUrl, {
    headers: { "x-api-key": apiKey },
    cache: "no-store",
    signal: AbortSignal.timeout(18_000),
  }).catch(() => null);
  if (!upstream) {
    return {
      status: "disconnected",
      state: "disconnected",
      linked: false,
      phoneLabel: null,
      qrDataUrl: null,
      authStep: null,
      authPrompt: null,
      hasCodeInput: false,
      workerReachable: false,
    };
  }
  const payload = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
  const state = typeof payload.state === "string" ? payload.state : "disconnected";
  const linked = Boolean(payload.linked || state === "ready");
  return {
    status:
      state === "ready" || linked
        ? "connected"
        : state === "qr" || state === "switch_to_qr" || state === "google_auth" || state === "sign_in"
          ? "needs_qr"
          : state === "connecting" || state === "starting"
            ? "connecting"
            : "disconnected",
    state,
    linked,
    phoneLabel: typeof payload.phoneLabel === "string" ? payload.phoneLabel : null,
    qrDataUrl: typeof payload.qrDataUrl === "string" ? payload.qrDataUrl : null,
    authStep: typeof payload.authStep === "string" ? payload.authStep : null,
    authPrompt: typeof payload.authPrompt === "string" ? payload.authPrompt : null,
    hasCodeInput: Boolean(payload.hasCodeInput),
    workerReachable: true,
  };
}

async function listSafeLinkedSenders(activeUid: string, adminUid: string) {
  const candidates = new Map<
    string,
    { uid: string; linked: boolean; phoneLabel: string | null; lastConnectedAt: string | null }
  >();
  if (isMongoConfigured()) {
    const col = await tryMongoCollection<Record<string, unknown>>("google_messages_sessions").catch(() => null);
    if (col) {
      const docs = await col
        .find({ linked: true })
        .sort({ lastConnectedAt: -1 })
        .limit(12)
        .toArray()
        .catch(() => []);
      for (const doc of docs) {
        const uid = String(doc.uid || doc._id || "").trim();
        if (!uid) continue;
        candidates.set(uid, {
          uid,
          linked: Boolean(doc.linked),
          phoneLabel: typeof doc.phoneLabel === "string" ? doc.phoneLabel : null,
          lastConnectedAt: doc.lastConnectedAt ? new Date(doc.lastConnectedAt as string).toISOString() : null,
        });
      }
    }
  }
  const envFallback = (process.env.PHONE_OTP_SMS_SENDER_UID || "").trim();
  for (const uid of [activeUid, adminUid, envFallback]) {
    if (uid && !candidates.has(uid)) {
      candidates.set(uid, {
        uid,
        linked: false,
        phoneLabel: null,
        lastConnectedAt: null,
      });
    }
  }
  return Array.from(candidates.values()).map((entry) => ({
    senderKey: buildOpaqueSenderKey(entry.uid),
    maskedSender: maskOtpSenderId(entry.uid),
    phoneLabel: entry.phoneLabel,
    linked: entry.linked,
    lastConnectedAt: entry.lastConnectedAt,
    isAdminSession: entry.uid === adminUid,
    isActive: Boolean(activeUid && entry.uid === activeUid),
  }));
}

async function buildAdminOtpSenderPayload({
  db,
  adminUid,
  adminEmail = null,
  pollAdmin = false,
}: {
  db: ReturnType<typeof adminServices>["db"];
  adminUid: string;
  adminEmail?: string | null;
  pollAdmin?: boolean;
}) {
  const cfg = await getOtpSenderConfig({ db, skipCache: true });
  const activeUid = cfg.otpSenderUid;
  const activeStatusPromise = activeUid
    ? fetchWorkerGmStatus(activeUid, { restore: true })
    : Promise.resolve({
        status: "disconnected",
        state: "disconnected",
        linked: false,
        phoneLabel: null,
        qrDataUrl: null,
        authStep: null,
        authPrompt: null,
        hasCodeInput: false,
      });

  const adminSessionPromise =
    activeUid === adminUid && !pollAdmin
      ? activeStatusPromise
      : fetchWorkerGmStatus(adminUid, { restore: true });

  const [activeStatus, adminStatus, availableSenders] = await Promise.all([
    activeStatusPromise,
    adminSessionPromise,
    listSafeLinkedSenders(activeUid, adminUid),
  ]);

  let finalCfg = cfg;
  if (pollAdmin && (adminStatus.linked || adminStatus.state === "ready") && activeUid !== adminUid) {
    await setOtpSenderConfig({ db, otpSenderUid: adminUid, updatedBy: adminEmail || adminUid }).catch(() => undefined);
    finalCfg = await getOtpSenderConfig({ db, skipCache: true });
  }

  return {
    configured: Boolean(finalCfg.otpSenderUid),
    source: finalCfg.source,
    maskedSender: maskOtpSenderId(finalCfg.otpSenderUid),
    senderKey: finalCfg.otpSenderUid ? buildOpaqueSenderKey(finalCfg.otpSenderUid) : null,
    isAdminSession: Boolean(finalCfg.otpSenderUid && finalCfg.otpSenderUid === adminUid),
    connectionStatus: activeStatus.status,
    state: activeStatus.state,
    linked: activeStatus.linked,
    phoneLabel: activeStatus.phoneLabel,
    updatedBy: finalCfg.updatedBy,
    updatedAt: finalCfg.updatedAt,
    adminSession: {
      ...adminStatus,
      maskedSender: maskOtpSenderId(adminUid),
      isActive: Boolean(finalCfg.otpSenderUid && finalCfg.otpSenderUid === adminUid),
    },
    availableSenders,
  };
}

async function handleGet(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin-otp-sender-get:${admin.uid}`, 240, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const { db } = adminServices();
    const pollAdmin = request.nextUrl.searchParams.get("poll") === "1";
    const payload = await buildAdminOtpSenderPayload({
      db,
      adminUid: admin.uid,
      adminEmail: admin.email || admin.uid,
      pollAdmin,
    });
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not load OTP sender configuration.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function handlePost(request: NextRequest) {
  try {
    const admin = await requireAdmin(request);
    const rate = enforceRateLimit(`admin-otp-sender-post:${admin.uid}`, 60, 60 * 60 * 1000);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "Admin rate limit reached." },
        { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } },
      );
    }
    const parsedBody = await parseJsonWithSchema(request, AdminOtpSenderPostSchema, {
      fallbackMessage: "Invalid OTP sender action.",
    });
    if (!parsedBody.ok) return parsedBody.response;

    const { db } = adminServices();
    const ip = extractClientIp(request.headers);
    const body = parsedBody.data;
    const action = body.action || (body.otpSenderUid ? "set" : "use_admin_session");

    if (action === "set") {
      if (!body.otpSenderUid) {
        return NextResponse.json({ error: "otpSenderUid is required." }, { status: 400 });
      }
      const saved = await setOtpSenderConfig({
        db,
        otpSenderUid: body.otpSenderUid,
        updatedBy: admin.email || admin.uid,
      });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.otp_sender_updated",
        targetType: "app_config",
        targetId: "sms_otp_sender",
        ip,
        details: { senderKey: saved.senderKey },
      }).catch(() => undefined);
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid });
      return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "use_admin_session") {
      const saved = await setOtpSenderConfig({
        db,
        otpSenderUid: admin.uid,
        updatedBy: admin.email || admin.uid,
      });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.otp_sender_updated",
        targetType: "app_config",
        targetId: "sms_otp_sender",
        ip,
        details: { senderKey: saved.senderKey, mode: "admin_self" },
      }).catch(() => undefined);
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid });
      return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "select_sender") {
      const requestedKey = String(body.senderKey || "").trim();
      if (!requestedKey) {
        return NextResponse.json({ error: "Select a linked sender session first." }, { status: 400 });
      }
      const possibleUids = new Set<string>([admin.uid]);
      const envFallback = (process.env.PHONE_OTP_SMS_SENDER_UID || "").trim();
      if (envFallback) possibleUids.add(envFallback);
      const cfg = await getOtpSenderConfig({ db });
      if (cfg.otpSenderUid) possibleUids.add(cfg.otpSenderUid);
      if (isMongoConfigured()) {
        const col = await tryMongoCollection<Record<string, unknown>>("google_messages_sessions").catch(() => null);
        if (col) {
          const docs = await col.find({ linked: true }).limit(20).toArray().catch(() => []);
          for (const doc of docs) {
            const uid = String(doc.uid || doc._id || "").trim();
            if (uid) possibleUids.add(uid);
          }
        }
      }
      const matchedUid = Array.from(possibleUids).find((uid) => buildOpaqueSenderKey(uid) === requestedKey) || "";
      if (!matchedUid) {
        return NextResponse.json({ error: "Selected sender session was not found." }, { status: 404 });
      }
      const saved = await setOtpSenderConfig({
        db,
        otpSenderUid: matchedUid,
        updatedBy: admin.email || admin.uid,
      });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.otp_sender_updated",
        targetType: "app_config",
        targetId: "sms_otp_sender",
        ip,
        details: { senderKey: saved.senderKey, mode: "selected" },
      }).catch(() => undefined);
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid });
      return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "pair_start") {
      const pairStatus = await fetchWorkerGmStatus(admin.uid, { start: true, retry: Boolean(body.reset) });
      if (pairStatus.linked || pairStatus.state === "ready") {
        await setOtpSenderConfig({ db, otpSenderUid: admin.uid, updatedBy: admin.email || admin.uid });
      }
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid, pollAdmin: true });
      return NextResponse.json({ ok: true, ...summary, adminSession: { ...summary.adminSession, ...pairStatus } }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "pair_step") {
      const { url, apiKey, configured } = smsWorkerCredentials();
      if (!configured) {
        return NextResponse.json({ error: "SMS device worker is unavailable right now." }, { status: 503 });
      }
      const upstream = await fetch(`${url}/api/google-messages/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({
          userId: admin.uid,
          email: typeof body.email === "string" ? body.email.trim() : "",
          password: typeof body.password === "string" ? body.password : "",
          code: typeof body.code === "string" ? body.code.trim() : "",
          reset: Boolean(body.reset),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      }).catch(() => null);
      if (!upstream) {
        return NextResponse.json({ error: "SMS device service timed out. Retry shortly." }, { status: 503 });
      }
      const payload = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
      if (!upstream.ok) {
        return NextResponse.json(
          { error: typeof payload.error === "string" ? payload.error : "Pairing step failed." },
          { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 503 },
        );
      }
      if (payload.linked || payload.state === "ready") {
        await setOtpSenderConfig({ db, otpSenderUid: admin.uid, updatedBy: admin.email || admin.uid });
      }
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid, pollAdmin: true });
      return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "disconnect") {
      const { url, apiKey, configured } = smsWorkerCredentials();
      if (!configured) {
        return NextResponse.json({ error: "SMS device worker is unavailable right now." }, { status: 503 });
      }
      await fetch(`${url}/api/google-messages/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({ userId: admin.uid }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      const summary = await buildAdminOtpSenderPayload({ db, adminUid: admin.uid, adminEmail: admin.email || admin.uid });
      return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "test_send") {
      const phoneE164 = normalizePhoneToE164(String(body.phoneNumber || ""));
      if (!phoneE164) {
        return NextResponse.json({ error: "Enter a valid 10-digit Indian test mobile number." }, { status: 400 });
      }
      const cfg = await getOtpSenderConfig({ db, skipCache: true });
      if (!cfg.otpSenderUid) {
        return NextResponse.json(
          { error: "No active Google Messages OTP sender is linked yet." },
          { status: 400 },
        );
      }
      const testOtp = generatePhoneLoginOtp();
      await sendPhoneLoginOtpSms({
        to: phoneE164,
        otp: testOtp,
        senderUid: cfg.otpSenderUid,
        purpose: "verify",
      });
      await recordAuditEvent({
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.otp_sender_tested",
        targetType: "app_config",
        targetId: "sms_otp_sender",
        ip,
        details: { phoneTail: phoneE164.slice(-4) },
      }).catch(() => undefined);
      return NextResponse.json(
        { ok: true, message: `Test verification OTP dispatched to ••••••${phoneE164.slice(-4)}.` },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json({ error: "Unsupported OTP sender action." }, { status: 400 });
  } catch (error) {
    const resolved = resolveApiError(error, "Could not update OTP sender configuration.");
    return NextResponse.json(
      { error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) },
      { status: resolved.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export const GET = withApiRoute("/api/admin/otp-sender", handleGet);
export const POST = withApiRoute("/api/admin/otp-sender", handlePost);
