"use strict";

const crypto = require("node:crypto");
const { getPaymentsProvider } = require("./payment-provider");
const { isMongoConfigured, tryMongoCollection } = require("./mongo-client");
const { isTimeoutError } = require("./timeout");

const CASHFREE_SANDBOX_BASE_URL = "https://sandbox.cashfree.com/pg";
const CASHFREE_PRODUCTION_BASE_URL = "https://api.cashfree.com/pg";
const DEFAULT_CASHFREE_API_VERSION = "2023-08-01";
const REDACT_CASHFREE_KEY_RE =
  /\b(?:cfsk_ma_(?:prod|test)_[A-Za-z0-9_]+|cf_(?:live|test)_[A-Za-z0-9_]+|TEST\d{10,}[A-Za-z0-9_]*|[A-Za-z0-9+/=_-]{28,})\b/g;

/**
 * Cashfree PG + Subscriptions (UPI Autopay) Client.
 *
 * Environments & Host Pinning:
 * - `PAYMENTS_PROVIDER=cashfree_test` -> `environment: "sandbox"` -> `https://sandbox.cashfree.com/pg`
 * - `PAYMENTS_PROVIDER=cashfree_prod` -> `environment: "production"` -> `https://api.cashfree.com/pg`
 *
 * Subscriptions (UPI Autopay) Credential Precedence & Activation Guard:
 * - Prefers dedicated credentials (`CASHFREE_PROD_SUBSCRIPTIONS_*` in production or
 *   `CASHFREE_SUBSCRIPTIONS_*` in sandbox), falling back to PG credentials ONLY when
 *   `CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK=true` and neither subscription var is partially set.
 * - Live subscriptions (`cashfree_prod`) remain safely blocked with `CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED`
 *   until `CASHFREE_SUBSCRIPTIONS_LIVE_ACTIVATED=true` is explicitly enabled after Cashfree onboarding.
 */
function resolveCashfreeEnvironment(env = process.env) {
  return getPaymentsProvider(env) === "cashfree_prod" ? "production" : "sandbox";
}

function assertCashfreeBaseUrl(rawUrl, expectedEnvironment = "sandbox") {
  const defaultUrl =
    expectedEnvironment === "production" ? CASHFREE_PRODUCTION_BASE_URL : CASHFREE_SANDBOX_BASE_URL;
  const candidate = String(rawUrl || defaultUrl).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new CashfreeGatewayError(
      `Invalid Cashfree ${expectedEnvironment} base URL.`,
      500,
      expectedEnvironment === "production" ? "CASHFREE_PROD_ONLY" : "CASHFREE_SANDBOX_ONLY",
    );
  }
  const expectedHost = expectedEnvironment === "production" ? "api.cashfree.com" : "sandbox.cashfree.com";
  if (parsed.protocol !== "https:" || parsed.hostname !== expectedHost) {
    throw new CashfreeGatewayError(
      `Cashfree adapter in ${expectedEnvironment} mode only permits https://${expectedHost} hosts.`,
      500,
      expectedEnvironment === "production" ? "CASHFREE_PROD_ONLY" : "CASHFREE_SANDBOX_ONLY",
    );
  }
  return candidate;
}

function assertSandboxBaseUrl(rawUrl, fallback = CASHFREE_SANDBOX_BASE_URL) {
  return assertCashfreeBaseUrl(rawUrl || fallback, "sandbox");
}

function getCashfreeCredentialEpoch(clientId, clientSecret) {
  const cleanId = typeof clientId === "string" ? clientId.trim() : "";
  const cleanSecret = typeof clientSecret === "string" ? clientSecret.trim() : "";
  if (!cleanId || !cleanSecret) return "unconfigured";
  return crypto.createHash("sha256").update(`${cleanId}\0${cleanSecret}`).digest("hex").slice(0, 8);
}

function sanitizeCashfreeText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(REDACT_CASHFREE_KEY_RE, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

class CashfreeGatewayError extends Error {
  constructor(message, status = 502, code = "CASHFREE_GATEWAY_ERROR") {
    super(message);
    this.name = "CashfreeGatewayError";
    this.status = status;
    this.code = code;
  }
}

function parseTruthyFlag(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function parseFalsyFlag(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "false" || normalized === "0";
}

function getCashfreePgConfig(env = process.env) {
  const provider = getPaymentsProvider(env);
  const environment = provider === "cashfree_prod" ? "production" : "sandbox";
  const clientId =
    environment === "production"
      ? String(env.CASHFREE_PROD_CLIENT_ID || env.CASHFREE_CLIENT_ID || "").trim()
      : String(env.CASHFREE_CLIENT_ID || "").trim();
  const clientSecret =
    environment === "production"
      ? String(env.CASHFREE_PROD_CLIENT_SECRET || env.CASHFREE_CLIENT_SECRET || "").trim()
      : String(env.CASHFREE_CLIENT_SECRET || "").trim();
  const webhookSecret =
    environment === "production"
      ? String(env.CASHFREE_PROD_WEBHOOK_SECRET || env.CASHFREE_WEBHOOK_SECRET || "").trim()
      : String(env.CASHFREE_WEBHOOK_SECRET || "").trim();
  const apiVersion =
    String(env.CASHFREE_API_VERSION || DEFAULT_CASHFREE_API_VERSION).trim() ||
    DEFAULT_CASHFREE_API_VERSION;
  const rawBase =
    environment === "production"
      ? env.CASHFREE_PROD_BASE_URL || CASHFREE_PRODUCTION_BASE_URL
      : env.CASHFREE_SANDBOX_BASE_URL || CASHFREE_SANDBOX_BASE_URL;
  const baseUrl = assertCashfreeBaseUrl(rawBase, environment);
  const webhookSecrets = Array.from(new Set([webhookSecret, clientSecret].filter(Boolean)));

  return {
    provider,
    active: provider === "cashfree_test" || provider === "cashfree_prod",
    environment,
    baseUrl,
    apiVersion,
    clientId,
    clientSecret,
    webhookSecrets,
    configured: Boolean(clientId && clientSecret),
    credentialEpoch: getCashfreeCredentialEpoch(clientId, clientSecret),
  };
}

function getCashfreeSubscriptionsConfig(env = process.env, options = {}) {
  const provider = getPaymentsProvider(env);
  const environment = provider === "cashfree_prod" ? "production" : "sandbox";
  const explicitlyDisabled = parseFalsyFlag(env.CASHFREE_SUBSCRIPTIONS_ENABLED);
  const liveActivated = parseTruthyFlag(env.CASHFREE_SUBSCRIPTIONS_LIVE_ACTIVATED);
  const activationGuard =
    explicitlyDisabled
      ? "disabled"
      : environment === "production" && !liveActivated
        ? "live_pending_activation"
        : "ready";

  const subsClientId =
    environment === "production"
      ? String(env.CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_ID || env.CASHFREE_SUBSCRIPTIONS_CLIENT_ID || "").trim()
      : String(env.CASHFREE_SUBSCRIPTIONS_CLIENT_ID || "").trim();
  const subsClientSecret =
    environment === "production"
      ? String(env.CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_SECRET || env.CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET || "").trim()
      : String(env.CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET || "").trim();
  const pgConfig = getCashfreePgConfig(env);
  const pgClientId = pgConfig.clientId;
  const pgClientSecret = pgConfig.clientSecret;

  const allowPgFallback =
    typeof options.allowPgFallback === "boolean"
      ? options.allowPgFallback
      : parseTruthyFlag(env.CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK);
  const apiVersion =
    String(
      env.CASHFREE_SUBSCRIPTIONS_API_VERSION || env.CASHFREE_API_VERSION || DEFAULT_CASHFREE_API_VERSION,
    ).trim() || DEFAULT_CASHFREE_API_VERSION;
  const rawBase =
    environment === "production"
      ? env.CASHFREE_PROD_SUBSCRIPTIONS_BASE_URL || env.CASHFREE_PROD_BASE_URL || CASHFREE_PRODUCTION_BASE_URL
      : env.CASHFREE_SUBSCRIPTIONS_SANDBOX_BASE_URL || env.CASHFREE_SANDBOX_BASE_URL || CASHFREE_SANDBOX_BASE_URL;
  const baseUrl = assertCashfreeBaseUrl(rawBase, environment);

  if (activationGuard !== "ready") {
    return {
      configured: false,
      activated: false,
      activationGuard,
      credentialSource: "unconfigured",
      fallbackAllowed: allowPgFallback,
      environment,
      baseUrl,
      apiVersion,
      clientId: "",
      clientSecret: "",
      credentialEpoch: "unconfigured",
      missingReason:
        activationGuard === "disabled"
          ? "Cashfree Subscriptions / UPI Autopay is disabled by configuration."
          : "Cashfree Subscriptions / UPI Autopay live activation is pending on this merchant account. Set CASHFREE_SUBSCRIPTIONS_LIVE_ACTIVATED=true once approved, or use One-Time checkout.",
    };
  }

  // Prefer dedicated Subscriptions credentials only when both ID and secret are provided.
  if (subsClientId && subsClientSecret) {
    return {
      configured: true,
      activated: true,
      activationGuard,
      credentialSource: "subscriptions_env",
      fallbackAllowed: allowPgFallback,
      environment,
      baseUrl,
      apiVersion,
      clientId: subsClientId,
      clientSecret: subsClientSecret,
      credentialEpoch: getCashfreeCredentialEpoch(subsClientId, subsClientSecret),
      missingReason: null,
    };
  }

  // Never mix a half-configured Subscriptions pair with PG fallback credentials.
  if (subsClientId || subsClientSecret) {
    return {
      configured: false,
      activated: true,
      activationGuard,
      credentialSource: "unconfigured",
      fallbackAllowed: allowPgFallback,
      environment,
      baseUrl,
      apiVersion,
      clientId: "",
      clientSecret: "",
      credentialEpoch: "unconfigured",
      missingReason:
        "Incomplete Cashfree Subscriptions credentials: both CASHFREE_SUBSCRIPTIONS_CLIENT_ID and CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET must be set together.",
    };
  }

  // Documented explicit opt-in fallback to PG credentials.
  if (allowPgFallback && pgClientId && pgClientSecret) {
    return {
      configured: true,
      activated: true,
      activationGuard,
      credentialSource: "pg_fallback",
      fallbackAllowed: true,
      environment,
      baseUrl,
      apiVersion,
      clientId: pgClientId,
      clientSecret: pgClientSecret,
      credentialEpoch: getCashfreeCredentialEpoch(pgClientId, pgClientSecret),
      missingReason: null,
    };
  }

  return {
    configured: false,
    activated: true,
    activationGuard,
    credentialSource: "unconfigured",
    fallbackAllowed: allowPgFallback,
    environment,
    baseUrl,
    apiVersion,
    clientId: "",
    clientSecret: "",
    credentialEpoch: "unconfigured",
    missingReason: allowPgFallback
      ? "Cashfree Subscriptions fallback was requested, but Cashfree PG credentials are not configured."
      : "Cashfree Subscriptions credentials are not configured. Set CASHFREE_SUBSCRIPTIONS_CLIENT_ID and CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET (or explicitly set CASHFREE_SUBSCRIPTIONS_ALLOW_PG_FALLBACK=true).",
  };
}

function mapCashfreeGatewayError(statusCode, payload, err, fallback = "Unable to communicate with Cashfree gateway.") {
  if (err instanceof CashfreeGatewayError) return err;
  if (isTimeoutError(err) || err?.name === "AbortError" || err?.name === "TimeoutError") {
    return new CashfreeGatewayError("Cashfree gateway timed out. Please try again.", 504, "PAYMENT_GATEWAY_TIMEOUT");
  }

  const status = Number(statusCode || err?.statusCode || err?.status || 0);
  const rawMsg =
    (payload && typeof payload === "object" && (payload.message || payload.error_description || payload.code)) ||
    (err instanceof Error ? err.message : "");
  const cleanMsg = sanitizeCashfreeText(String(rawMsg || ""));
  const code =
    payload && typeof payload === "object" && typeof payload.code === "string"
      ? payload.code.trim().toLowerCase()
      : "";

  if (status === 401 || /authentication|client.?id|client.?secret|token is missing/i.test(cleanMsg)) {
    return new CashfreeGatewayError(
      "Cashfree authentication failed: verify Cashfree client credentials match the active environment.",
      502,
      "CASHFREE_AUTH_FAILED",
    );
  }
  if (status === 403 || /not enabled|forbidden|not activated|subscription.*not/i.test(cleanMsg)) {
    const isSub = /subscription|autopay|mandate|plan/i.test(cleanMsg);
    return new CashfreeGatewayError(
      cleanMsg || "Cashfree feature is not enabled on this merchant account.",
      403,
      isSub ? "CASHFREE_AUTOPAY_UNAVAILABLE" : "CASHFREE_FORBIDDEN",
    );
  }
  if (status === 429 || code === "rate_limit_exceeded") {
    return new CashfreeGatewayError(
      "Cashfree gateway is temporarily busy. Please wait a moment and try again.",
      429,
      "CASHFREE_RATE_LIMITED",
    );
  }
  if (status === 400 || status === 409 || status === 422) {
    return new CashfreeGatewayError(
      cleanMsg ? `Cashfree rejected request: ${cleanMsg}` : "Cashfree rejected request parameters.",
      400,
      "CASHFREE_BAD_REQUEST",
    );
  }
  if (status >= 500 || err) {
    return new CashfreeGatewayError(
      "Cashfree gateway could not be reached right now. Please try again.",
      502,
      "CASHFREE_GATEWAY_UNAVAILABLE",
    );
  }

  return new CashfreeGatewayError(cleanMsg || fallback, 502, "CASHFREE_ORDER_FAILED");
}

async function performCashfreeRequest({
  config,
  method = "GET",
  path,
  body = null,
  timeoutMs = 10_000,
  fetchImpl = globalThis.fetch,
}) {
  if (config?.activationGuard === "disabled") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions is disabled.",
      403,
      "CASHFREE_SUBSCRIPTIONS_DISABLED",
    );
  }
  if (config?.activationGuard === "live_pending_activation") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions live activation is pending.",
      403,
      "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED",
    );
  }
  if (!config?.configured || !config.clientId || !config.clientSecret) {
    throw new CashfreeGatewayError(
      config?.missingReason || "Cashfree credentials are not configured.",
      503,
      "CASHFREE_NOT_CONFIGURED",
    );
  }
  if (typeof fetchImpl !== "function") {
    throw new CashfreeGatewayError("HTTP fetch client is unavailable.", 500, "CASHFREE_FETCH_UNAVAILABLE");
  }
  const baseUrl = assertCashfreeBaseUrl(config.baseUrl, config.environment || "sandbox");
  const url = `${baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "x-client-id": config.clientId,
        "x-client-secret": config.clientSecret,
        "x-api-version": config.apiVersion || DEFAULT_CASHFREE_API_VERSION,
      },
      ...(body !== null && body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });

    const rawText = await response.text().catch(() => "");
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { message: rawText };
      }
    }

    if (!response.ok) {
      throw mapCashfreeGatewayError(response.status, parsed, null);
    }
    return parsed;
  } catch (error) {
    throw mapCashfreeGatewayError(error?.status || 0, null, error);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function createCashfreeOrder(
  {
    orderId,
    orderAmountInr,
    customerDetails,
    orderMeta = {},
    orderNote = "",
    orderTags = {},
  },
  options = {},
) {
  const config = options.config || getCashfreePgConfig(options.env);
  const cleanAmount = Number(orderAmountInr);
  if (!Number.isFinite(cleanAmount) || cleanAmount < 1) {
    throw new CashfreeGatewayError("Cashfree order amount must be at least ₹1.", 400, "CASHFREE_INVALID_AMOUNT");
  }

  const sanitizedTags = {};
  for (const [key, val] of Object.entries(orderTags || {})) {
    if (val === undefined || val === null) continue;
    const str = String(val).trim();
    if (str) sanitizedTags[String(key).slice(0, 64)] = str.slice(0, 250);
  }

  const payload = {
    order_id: String(orderId).trim(),
    order_amount: Number(cleanAmount.toFixed(2)),
    order_currency: "INR",
    customer_details: {
      customer_id:
        String(customerDetails?.customerId || "leadglut_user")
          .replace(/[^a-zA-Z0-9_-]/g, "")
          .slice(0, 50) || "leadglut_user",
      customer_email: String(customerDetails?.customerEmail || "noreply@leadglut.in").trim().slice(0, 100),
      customer_phone:
        String(customerDetails?.customerPhone || "9999999999")
          .replace(/\D/g, "")
          .slice(-10) || "9999999999",
      ...(customerDetails?.customerName
        ? { customer_name: String(customerDetails.customerName).trim().slice(0, 100) }
        : {}),
    },
    ...(orderNote ? { order_note: String(orderNote).trim().slice(0, 200) } : {}),
    ...(Object.keys(orderMeta || {}).length > 0 ? { order_meta: orderMeta } : {}),
    ...(Object.keys(sanitizedTags).length > 0 ? { order_tags: sanitizedTags } : {}),
  };

  return performCashfreeRequest({
    config,
    method: "POST",
    path: "/orders",
    body: payload,
    timeoutMs: options.timeoutMs ?? 12_000,
    fetchImpl: options.fetchImpl,
  });
}

async function fetchCashfreeOrder(orderId, options = {}) {
  const config = options.config || getCashfreePgConfig(options.env);
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) {
    throw new CashfreeGatewayError("Order ID is required.", 400, "CASHFREE_INVALID_ORDER");
  }
  return performCashfreeRequest({
    config,
    method: "GET",
    path: `/orders/${encodeURIComponent(cleanOrderId)}`,
    timeoutMs: options.timeoutMs ?? 9_500,
    fetchImpl: options.fetchImpl,
  });
}

async function fetchCashfreeOrderPayments(orderId, options = {}) {
  const config = options.config || getCashfreePgConfig(options.env);
  const cleanOrderId = String(orderId || "").trim();
  if (!cleanOrderId) {
    throw new CashfreeGatewayError("Order ID is required.", 400, "CASHFREE_INVALID_ORDER");
  }
  return performCashfreeRequest({
    config,
    method: "GET",
    path: `/orders/${encodeURIComponent(cleanOrderId)}/payments`,
    timeoutMs: options.timeoutMs ?? 9_500,
    fetchImpl: options.fetchImpl,
  });
}

/**
 * Verifies Cashfree PG / Subscriptions webhooks signed with `x-webhook-timestamp` +
 * base64 HMAC-SHA256(`x-webhook-signature`) over `${timestamp}${rawBody}`.
 */
function verifyCashfreeWebhookSignature({
  rawBody,
  timestamp,
  signature,
  secrets = null,
  env = process.env,
  maxAgeSeconds = null,
  nowMs = Date.now(),
}) {
  const cleanTs = typeof timestamp === "string" ? timestamp.trim() : "";
  const cleanSig = typeof signature === "string" ? signature.trim() : "";
  if (typeof rawBody !== "string" || !cleanTs || cleanTs.length > 64 || !cleanSig) {
    return { ok: false, reason: "missing_headers" };
  }

  if (maxAgeSeconds !== null && maxAgeSeconds !== undefined && Number.isFinite(Number(maxAgeSeconds))) {
    const parsedNum = Number(cleanTs);
    if (!Number.isFinite(parsedNum)) {
      return { ok: false, reason: "invalid_timestamp" };
    }
    const tsMs = parsedNum < 1e12 ? parsedNum * 1000 : parsedNum;
    if (Math.abs(nowMs - tsMs) > Number(maxAgeSeconds) * 1000) {
      return { ok: false, reason: "stale_timestamp" };
    }
  }

  let candidateSecrets = Array.isArray(secrets)
    ? secrets.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  if (candidateSecrets.length === 0) {
    candidateSecrets = Array.from(
      new Set(
        [
          env.CASHFREE_PROD_WEBHOOK_SECRET,
          env.CASHFREE_WEBHOOK_SECRET,
          env.CASHFREE_PROD_CLIENT_SECRET,
          env.CASHFREE_CLIENT_SECRET,
          env.CASHFREE_PROD_SUBSCRIPTIONS_CLIENT_SECRET,
          env.CASHFREE_SUBSCRIPTIONS_CLIENT_SECRET,
        ]
          .map((s) => String(s || "").trim())
          .filter(Boolean),
      ),
    );
  }

  if (candidateSecrets.length === 0) {
    return { ok: false, reason: "missing_secret" };
  }

  let receivedDigest;
  try {
    receivedDigest = Buffer.from(cleanSig, "base64");
  } catch {
    return { ok: false, reason: "malformed_signature" };
  }
  if (receivedDigest.length !== 32 || receivedDigest.toString("base64") !== cleanSig) {
    return { ok: false, reason: "malformed_signature" };
  }

  const signedPayload = `${cleanTs}${rawBody}`;
  for (const secret of candidateSecrets) {
    const expectedDigest = crypto.createHmac("sha256", secret).update(signedPayload).digest();
    if (
      expectedDigest.length === receivedDigest.length &&
      crypto.timingSafeEqual(expectedDigest, receivedDigest)
    ) {
      return { ok: true };
    }
  }

  return { ok: false, reason: "hmac_mismatch" };
}

async function createCashfreeSubscriptionPlan(
  {
    planId,
    planName,
    recurringAmountInr,
    maxAmountInr = null,
    intervalType = "MONTH",
    intervals = 1,
    note = "",
  },
  options = {},
) {
  const config = options.config || getCashfreeSubscriptionsConfig(options.env, options);
  if (config.activationGuard === "disabled") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions is disabled.",
      403,
      "CASHFREE_SUBSCRIPTIONS_DISABLED",
    );
  }
  if (config.activationGuard === "live_pending_activation") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions live activation is pending.",
      403,
      "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED",
    );
  }
  if (!config.configured) {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions credentials are not configured.",
      503,
      "CASHFREE_SUBSCRIPTIONS_NOT_CONFIGURED",
    );
  }
  const cleanAmount = Number(recurringAmountInr);
  const cleanMax = maxAmountInr !== null && maxAmountInr !== undefined ? Number(maxAmountInr) : cleanAmount;
  if (!Number.isFinite(cleanAmount) || cleanAmount < 1) {
    throw new CashfreeGatewayError("Subscription recurring amount must be at least ₹1.", 400, "CASHFREE_INVALID_AMOUNT");
  }

  const sanitizePlanToken = (raw, maxLen = 40, fallback = "LeadGlut_Plan") => {
    const cleaned = String(raw || "")
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, maxLen);
    return cleaned || fallback;
  };
  const sanitizePlanNote = (raw, maxLen = 120) =>
    String(raw || "")
      .trim()
      .replace(/[^A-Za-z0-9 _.-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);

  const safePlanId = sanitizePlanToken(planId, 40, "lg_plan");
  const safePlanName = sanitizePlanToken(planName || safePlanId, 40, safePlanId);
  const safeNote = sanitizePlanNote(note, 120);

  return performCashfreeRequest({
    config,
    method: "POST",
    path: "/plans",
    body: {
      plan_id: safePlanId,
      plan_name: safePlanName,
      plan_type: "PERIODIC",
      plan_currency: "INR",
      plan_recurring_amount: Number(cleanAmount.toFixed(2)),
      plan_max_amount: Number(Math.max(cleanAmount, cleanMax).toFixed(2)),
      plan_max_cycles: 120,
      plan_interval_type: String(intervalType || "MONTH").toUpperCase(),
      plan_intervals: Math.max(1, Math.round(Number(intervals) || 1)),
      ...(safeNote ? { plan_note: safeNote } : {}),
    },
    timeoutMs: options.timeoutMs ?? 12_000,
    fetchImpl: options.fetchImpl,
  });
}

async function ensureCashfreeSubscriptionPlanId({
  plan,
  config = null,
  db = null,
  mongoDb = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  allowPgFallback = undefined,
} = {}) {
  if (!plan || plan.id === "payg" || plan.priceInr <= 0) {
    throw new CashfreeGatewayError("Pay-As-You-Go plan does not require a Cashfree subscription.", 400, "INVALID_PLAN");
  }
  const resolvedConfig =
    config ||
    getCashfreeSubscriptionsConfig(env, {
      ...(typeof allowPgFallback === "boolean" ? { allowPgFallback } : {}),
    });
  if (resolvedConfig.activationGuard === "disabled") {
    throw new CashfreeGatewayError(
      resolvedConfig.missingReason || "Cashfree Subscriptions is disabled.",
      403,
      "CASHFREE_SUBSCRIPTIONS_DISABLED",
    );
  }
  if (resolvedConfig.activationGuard === "live_pending_activation") {
    throw new CashfreeGatewayError(
      resolvedConfig.missingReason || "Cashfree Subscriptions live activation is pending.",
      403,
      "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED",
    );
  }
  if (!resolvedConfig.configured) {
    throw new CashfreeGatewayError(
      resolvedConfig.missingReason || "Cashfree Subscriptions credentials are not configured.",
      503,
      "CASHFREE_SUBSCRIPTIONS_NOT_CONFIGURED",
    );
  }

  const pricePaise = Math.round(Number(plan.priceInr) * 100);
  const envTag = resolvedConfig.environment === "production" ? "prod" : "sandbox";
  const key = `cf_subplan_${envTag}_${plan.id}_${pricePaise}_${resolvedConfig.credentialEpoch}`;
  const cfPlanId = `lg_${envTag}_${plan.id}_${pricePaise}_${resolvedConfig.credentialEpoch}`
    .replace(/[^A-Za-z0-9_]/g, "_")
    .slice(0, 40);

  const plansCol = mongoDb
    ? mongoDb.collection("gateway_plans")
    : isMongoConfigured()
      ? await tryMongoCollection("gateway_plans").catch(() => null)
      : null;

  if (plansCol) {
    const existing = await plansCol.findOne({ _id: key }).catch(() => null);
    if (existing?.cfPlanId) return existing.cfPlanId;
  }
  if (db) {
    const doc = await db.collection("gateway_plans").doc(key).get().catch(() => null);
    const saved = doc?.exists ? doc.data()?.cfPlanId : null;
    if (saved) return saved;
  }

  try {
    const created = await createCashfreeSubscriptionPlan(
      {
        planId: cfPlanId,
        planName: `LeadGlut_${plan.name}_Monthly`,
        recurringAmountInr: plan.priceInr,
        maxAmountInr: plan.priceInr,
        intervalType: "MONTH",
        intervals: 1,
        note: `LeadGlut ${plan.id} UPI Autopay ${resolvedConfig.environment}`,
      },
      { config: resolvedConfig, fetchImpl },
    );
    const finalPlanId = String(created?.plan_id || cfPlanId);
    const now = new Date();
    await Promise.all([
      plansCol
        ? plansCol
            .updateOne(
              { _id: key },
              {
                $set: {
                  cfPlanId: finalPlanId,
                  planId: plan.id,
                  provider: resolvedConfig.environment === "production" ? "cashfree_prod" : "cashfree_test",
                  environment: resolvedConfig.environment,
                  pricePaise,
                  credentialEpoch: resolvedConfig.credentialEpoch,
                  updatedAt: now,
                },
                $setOnInsert: { createdAt: now },
              },
              { upsert: true },
            )
            .catch(() => undefined)
        : Promise.resolve(),
      db
        ? db
            .collection("gateway_plans")
            .doc(key)
            .set(
              {
                cfPlanId: finalPlanId,
                planId: plan.id,
                provider: resolvedConfig.environment === "production" ? "cashfree_prod" : "cashfree_test",
                environment: resolvedConfig.environment,
                pricePaise,
                credentialEpoch: resolvedConfig.credentialEpoch,
                updatedAt: now,
              },
              { merge: true },
            )
            .catch(() => undefined)
        : Promise.resolve(),
    ]);
    return finalPlanId;
  } catch (err) {
    if (err instanceof CashfreeGatewayError && /already exists|duplicate/i.test(err.message)) {
      return cfPlanId;
    }
    throw err;
  }
}

async function createCashfreeUpiAutopaySubscription(
  {
    subscriptionId,
    planId,
    customerDetails,
    authorizationAmountInr = null,
    subscriptionMeta = {},
    subscriptionTags = {},
    expiryTime = null,
  },
  options = {},
) {
  const config = options.config || getCashfreeSubscriptionsConfig(options.env, options);
  if (config.activationGuard === "disabled") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions is disabled.",
      403,
      "CASHFREE_SUBSCRIPTIONS_DISABLED",
    );
  }
  if (config.activationGuard === "live_pending_activation") {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions live activation is pending.",
      403,
      "CASHFREE_SUBSCRIPTIONS_NOT_ACTIVATED",
    );
  }
  if (!config.configured) {
    throw new CashfreeGatewayError(
      config.missingReason || "Cashfree Subscriptions credentials are not configured.",
      503,
      "CASHFREE_SUBSCRIPTIONS_NOT_CONFIGURED",
    );
  }

  const sanitizedTags = {};
  for (const [key, val] of Object.entries(subscriptionTags || {})) {
    if (val === undefined || val === null) continue;
    const str = String(val).trim();
    if (str) sanitizedTags[String(key).slice(0, 64)] = str.slice(0, 250);
  }

  const payload = {
    subscription_id: String(subscriptionId).trim(),
    plan_details: {
      plan_id: String(planId).trim(),
    },
    customer_details: {
      customer_name: String(customerDetails?.customerName || "LeadGlut Owner").trim().slice(0, 100),
      customer_email: String(customerDetails?.customerEmail || "noreply@leadglut.in").trim().slice(0, 100),
      customer_phone:
        String(customerDetails?.customerPhone || "9999999999")
          .replace(/\D/g, "")
          .slice(-10) || "9999999999",
    },
    authorization_details: {
      ...(authorizationAmountInr && Number(authorizationAmountInr) > 0
        ? { authorization_amount: Number(Number(authorizationAmountInr).toFixed(2)) }
        : {}),
      authorization_amount_refund: false,
      payment_methods: ["upi"],
    },
    ...(expiryTime ? { subscription_expiry_time: expiryTime } : {}),
    ...(Object.keys(subscriptionMeta || {}).length > 0 ? { subscription_meta: subscriptionMeta } : {}),
    ...(Object.keys(sanitizedTags).length > 0 ? { subscription_tags: sanitizedTags } : {}),
  };

  return performCashfreeRequest({
    config,
    method: "POST",
    path: "/subscriptions",
    body: payload,
    timeoutMs: options.timeoutMs ?? 12_000,
    fetchImpl: options.fetchImpl,
  });
}

async function fetchCashfreeSubscription(subscriptionId, options = {}) {
  const config = options.config || getCashfreeSubscriptionsConfig(options.env, options);
  const cleanSubId = String(subscriptionId || "").trim();
  if (!cleanSubId) {
    throw new CashfreeGatewayError("Subscription ID is required.", 400, "CASHFREE_INVALID_SUBSCRIPTION");
  }
  return performCashfreeRequest({
    config,
    method: "GET",
    path: `/subscriptions/${encodeURIComponent(cleanSubId)}`,
    timeoutMs: options.timeoutMs ?? 9_500,
    fetchImpl: options.fetchImpl,
  });
}

async function cancelCashfreeSubscription(subscriptionId, options = {}) {
  const config = options.config || getCashfreeSubscriptionsConfig(options.env, options);
  const cleanSubId = String(subscriptionId || "").trim();
  if (!cleanSubId) {
    throw new CashfreeGatewayError("Subscription ID is required.", 400, "CASHFREE_INVALID_SUBSCRIPTION");
  }
  return performCashfreeRequest({
    config,
    method: "POST",
    path: `/subscriptions/${encodeURIComponent(cleanSubId)}/manage`,
    body: {
      subscription_id: cleanSubId,
      action: "CANCEL",
    },
    timeoutMs: options.timeoutMs ?? 10_000,
    fetchImpl: options.fetchImpl,
  });
}

module.exports = {
  CASHFREE_PRODUCTION_BASE_URL,
  CASHFREE_SANDBOX_BASE_URL,
  CashfreeGatewayError,
  DEFAULT_CASHFREE_API_VERSION,
  assertCashfreeBaseUrl,
  assertSandboxBaseUrl,
  cancelCashfreeSubscription,
  createCashfreeOrder,
  createCashfreeSandboxOrder: createCashfreeOrder,
  createCashfreeSubscriptionPlan,
  createCashfreeUpiAutopaySubscription,
  ensureCashfreeSubscriptionPlanId,
  fetchCashfreeOrder,
  fetchCashfreeOrderPayments,
  fetchCashfreeSandboxOrder: fetchCashfreeOrder,
  fetchCashfreeSandboxOrderPayments: fetchCashfreeOrderPayments,
  fetchCashfreeSubscription,
  getCashfreeCredentialEpoch,
  getCashfreePgConfig,
  getCashfreeSubscriptionsConfig,
  mapCashfreeGatewayError,
  resolveCashfreeEnvironment,
  sanitizeCashfreeText,
  verifyCashfreeWebhookSignature,
};
