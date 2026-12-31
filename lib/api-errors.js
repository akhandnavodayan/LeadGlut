const { isMongoUnavailableError } = require("./mongo-client");
const { trackErrorEvent } = require("./error-tracker");
const { getRequestContext } = require("./structured-logger");

const QUOTA_EXCEEDED_USER_MESSAGE =
  "Service is temporarily busy due to database limits. Please try again in a moment.";

const MONGO_UNAVAILABLE_USER_MESSAGE =
  "Primary database is temporarily unavailable. Check MONGODB_URI or try again in a moment.";

const QUOTA_REGEX =
  /RESOURCE_EXHAUSTED|Quota exceeded|Database quota|quota[-_\s]?exceeded|daily.*usage limit|exceeded.*quota|exceeded.*usage limit/i;

const FIRESTORE_QUOTA_STATE_KEY = "__leadglutFirestoreQuotaUntil";
const DEFAULT_FIRESTORE_QUOTA_COOLDOWN_MS = 90_000;
const DEFAULT_FIRESTORE_TIMEOUT_MS = 3500;

function isFirestoreQuotaOpen() {
  const until = Number(globalThis[FIRESTORE_QUOTA_STATE_KEY] || 0);
  return Number.isFinite(until) && Date.now() < until;
}

function markFirestoreQuotaExceeded(cooldownMs = DEFAULT_FIRESTORE_QUOTA_COOLDOWN_MS) {
  const current = Number(globalThis[FIRESTORE_QUOTA_STATE_KEY] || 0);
  globalThis[FIRESTORE_QUOTA_STATE_KEY] = Math.max(current, Date.now() + cooldownMs);
}

function resetFirestoreQuotaCircuitForTest() {
  globalThis[FIRESTORE_QUOTA_STATE_KEY] = 0;
}

function createFirestoreQuotaError(message = "RESOURCE_EXHAUSTED: Firestore quota cooldown active.") {
  const err = new Error(message);
  err.code = "RESOURCE_EXHAUSTED";
  return err;
}

function isQuotaExceededError(error) {
  if (!error) return false;
  if (typeof error === "string") {
    return QUOTA_REGEX.test(error);
  }
  if (typeof error !== "object") return false;
  const code = "code" in error ? error.code : undefined;
  const message = "message" in error ? String(error.message) : String(error);
  if (
    code === 8 ||
    code === "resource-exhausted" ||
    code === "RESOURCE_EXHAUSTED" ||
    QUOTA_REGEX.test(message)
  ) {
    return true;
  }
  if ("cause" in error && error.cause && error.cause !== error) {
    return isQuotaExceededError(error.cause);
  }
  return false;
}

async function runFirestoreWithGuard(operation, timeoutMs = DEFAULT_FIRESTORE_TIMEOUT_MS) {
  if (isFirestoreQuotaOpen()) {
    throw createFirestoreQuotaError();
  }
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error("Firestore request timed out.");
          timeoutErr.code = "DEADLINE_EXCEEDED";
          reject(timeoutErr);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED" || error?.code === 4) {
      markFirestoreQuotaExceeded(DEFAULT_FIRESTORE_QUOTA_COOLDOWN_MS);
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isAuthTokenError(error) {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const message = "message" in error ? String(error.message) : "";
  return (
    code.startsWith("auth/") ||
    message === "Missing Firebase authorization token." ||
    message.includes("ID token") ||
    message.includes("authorization token")
  );
}

function isForbiddenAccountError(error) {
  if (!error || typeof error !== "object") return false;
  const message = "message" in error ? String(error.message) : "";
  return (
    message === "This account is currently blocked." ||
    message === "Disposable email addresses are not supported." ||
    message === "Admin access is required."
  );
}

function extractReadableErrorText(error, fallback = "Unexpected error") {
  if (!error) return fallback;
  if (typeof error === "string") {
    return error.trim() || fallback;
  }
  if (error instanceof Error && typeof error.message === "string" && error.message.trim() && error.message !== "[object Object]") {
    return error.message;
  }
  if (typeof error === "object") {
    const record = error;
    const nested = record.error && typeof record.error === "object" ? record.error : null;
    const candidates = [
      record.message,
      nested?.description,
      nested?.reason,
      nested?.message,
      typeof record.error === "string" ? record.error : null,
      record.description,
      record.reason,
    ];
    for (const item of candidates) {
      if (typeof item === "string" && item.trim() && item !== "[object Object]") {
        return item.trim();
      }
    }
    try {
      const serialized = JSON.stringify(record);
      if (serialized && serialized !== "{}") return serialized.slice(0, 300);
    } catch {
      // Fall through to fallback
    }
  }
  return fallback;
}

function sanitizeErrorMessage(error, fallback) {
  if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED" || error?.code === 4) {
    return QUOTA_EXCEEDED_USER_MESSAGE;
  }
  const readable = extractReadableErrorText(error, "");
  if (readable) {
    return QUOTA_REGEX.test(readable) ? QUOTA_EXCEEDED_USER_MESSAGE : readable;
  }
  return fallback;
}

function resolveApiError(error, fallback, fallbackStatus = 500) {
  if (isQuotaExceededError(error) || error?.code === "DEADLINE_EXCEEDED" || error?.code === 4) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExceeded(DEFAULT_FIRESTORE_QUOTA_COOLDOWN_MS);
    }
    return {
      error: QUOTA_EXCEEDED_USER_MESSAGE,
      status: 503,
      code: "QUOTA_EXCEEDED",
      quotaExceeded: true,
    };
  }
  if (isMongoUnavailableError(error)) {
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : "MONGODB_UNAVAILABLE";
    return {
      error: MONGO_UNAVAILABLE_USER_MESSAGE,
      status: 503,
      code,
      quotaExceeded: false,
    };
  }
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
    const details = "details" in error && error.details && typeof error.details === "object"
      ? error.details
      : undefined;
    return {
      error: sanitizeErrorMessage(error, fallback),
      status: error.status,
      ...(code ? { code } : {}),
      ...(details ? { details } : {}),
      quotaExceeded: false,
    };
  }
  if (isAuthTokenError(error)) {
    return {
      error: sanitizeErrorMessage(error, fallback),
      status: 401,
      quotaExceeded: false,
    };
  }
  if (isForbiddenAccountError(error)) {
    return {
      error: sanitizeErrorMessage(error, fallback),
      status: 403,
      quotaExceeded: false,
    };
  }
  const cleanStatus = fallbackStatus;
  if (cleanStatus >= 500) {
    const safeRawMsg = extractReadableErrorText(error, fallback);
    const reqRoute = getRequestContext()?.route;
    void trackErrorEvent({
      source: "api",
      severity: "error",
      message: QUOTA_REGEX.test(safeRawMsg) ? QUOTA_EXCEEDED_USER_MESSAGE : `${fallback}: ${safeRawMsg}`,
      stack: error instanceof Error ? error.stack || "" : "",
      route: reqRoute || fallback,
      statusCode: cleanStatus,
    }).catch(() => undefined);
  }
  return {
    error: sanitizeErrorMessage(error, fallback),
    status: cleanStatus,
    quotaExceeded: false,
  };
}

module.exports = {
  MONGO_UNAVAILABLE_USER_MESSAGE,
  QUOTA_EXCEEDED_USER_MESSAGE,
  isFirestoreQuotaOpen,
  isMongoUnavailableError,
  isQuotaExceededError,
  markFirestoreQuotaExceeded,
  resetFirestoreQuotaCircuitForTest,
  resolveApiError,
  runFirestoreWithGuard,
  sanitizeErrorMessage,
};
