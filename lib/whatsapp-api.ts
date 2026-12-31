import { auth } from "./firebase";
import { fetchWithTimeout, readApiJson, sanitizeUiError } from "./safe-fetch";
import { isRetryableTransientFailure, retryIdempotent } from "./retry";
import { dedupeRequest } from "./request-dedupe";

let whatsappStatusRateLimitUntilMs = 0;

export type WhatsAppStatus = {
  status?: "disconnected" | "connecting" | "connected";
  state?: "disconnected" | "starting" | "queued" | "reconnecting" | "qr" | "ready";
  sessionExists?: boolean;
  linked?: boolean;
  queued?: boolean;
  queuePosition?: number;
  queueLength?: number;
  estimatedWaitSec?: number;
  message?: string | null;
  phoneNumber?: string | null;
  qrDataUrl?: string | null;
  error?: string | null;
};

type StatusOptions = {
  restore?: boolean;
  start?: boolean;
  retry?: boolean;
};

async function readStatusResponse(response: Response): Promise<WhatsAppStatus> {
  const parsed = await readApiJson<WhatsAppStatus>(response);
  if (parsed.nonJson) {
    throw new Error(
      "WhatsApp service is temporarily busy or restarting. Please try again in a moment.",
    );
  }
  if (!parsed.ok) {
    if (parsed.status === 401) {
      throw new Error(
        "WhatsApp service rejected the sign-in token. Please sign out and sign in again.",
      );
    }
    throw new Error(sanitizeUiError(parsed.data.error, "WhatsApp status could not be loaded."));
  }
  return parsed.data as WhatsAppStatus;
}

export async function fetchWhatsAppStatus(
  options: StatusOptions = {},
): Promise<WhatsAppStatus> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before connecting WhatsApp.");
  const now = Date.now();
  if (now < whatsappStatusRateLimitUntilMs) {
    const waitSec = Math.max(1, Math.ceil((whatsappStatusRateLimitUntilMs - now) / 1000));
    const err = new Error(`Too many WhatsApp status checks. Please wait ${waitSec}s.`) as Error & {
      status?: number;
      retryAfterSec?: number;
    };
    err.status = 429;
    err.retryAfterSec = waitSec;
    throw err;
  }

  const params = new URLSearchParams();
  if (options.restore) params.set("restore", "1");
  if (options.start) params.set("start", "1");
  if (options.retry) params.set("retry", "1");
  const query = params.toString();
  const target = query ? `/api/whatsapp/status?${query}` : "/api/whatsapp/status";

  return dedupeRequest(
    `wa-status:${user.uid}:${query || "poll"}`,
    async () => {
      const response = await retryIdempotent({
        method: "GET",
        maxAttempts: 3,
        baseMs: 300,
        maxDelayMs: 2500,
        shouldRetry: (error) =>
          (error as { status?: number })?.status !== 429 &&
          isRetryableTransientFailure(error),
        fn: async (attempt) => {
          let res = await fetchWithTimeout(target, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          }, 18_000);
          if (res.status === 401) {
            res = await fetchWithTimeout(target, {
              cache: "no-store",
              headers: { Authorization: `Bearer ${await user.getIdToken(true)}` },
            }, 18_000);
          }
          if (res.status === 429) {
            const retryAfterRaw = Number(res.headers.get("retry-after") || 30);
            const retryAfterSec = Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
              ? Math.min(90, Math.ceil(retryAfterRaw))
              : 30;
            whatsappStatusRateLimitUntilMs = Date.now() + retryAfterSec * 1000;
            const rateErr = new Error(
              `Too many WhatsApp status checks. Retrying in ${retryAfterSec}s.`,
            ) as Error & { status?: number; retryAfterSec?: number };
            rateErr.status = 429;
            rateErr.retryAfterSec = retryAfterSec;
            throw rateErr;
          }
          if (attempt < 3 && (res.status === 502 || res.status === 503 || res.status === 504)) {
            const err = new Error(`Transient worker HTTP ${res.status}`) as Error & { status?: number };
            err.status = res.status;
            throw err;
          }
          return res;
        },
      });
      return readStatusResponse(response);
    },
    { ttlMs: 1500, bypass: Boolean(options.start || options.retry) },
  );
}

export async function disconnectWhatsAppSession() {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before disconnecting WhatsApp.");
  const response = await fetchWithTimeout("/api/whatsapp/disconnect", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    cache: "no-store",
  }, 10_000);
  const parsed = await readApiJson<{ disconnected?: boolean }>(response);
  if (!parsed.ok) {
    throw new Error(sanitizeUiError(parsed.data.error, "WhatsApp could not be unlinked."));
  }
  return parsed.data;
}

export type GoogleMessagesStatus = {
  status?: "disconnected" | "connecting" | "connected";
  state?: "disconnected" | "starting" | "qr" | "google_auth" | "ready";
  sessionExists?: boolean;
  linked?: boolean;
  phoneLabel?: string | null;
  qrDataUrl?: string | null;
  authStep?: "email" | "password" | "challenge" | "emoji" | "blocked" | null;
  authPrompt?: string | null;
  hasCodeInput?: boolean;
  dailyLimit?: number;
  usedToday?: number;
  remainingToday?: number;
  queuedCount?: number;
  nextSmsAt?: string | null;
  error?: string | null;
};

export async function fetchGoogleMessagesStatus(
  options: StatusOptions = {},
): Promise<GoogleMessagesStatus> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before connecting Google Messages.");
  const params = new URLSearchParams();
  if (options.restore) params.set("restore", "1");
  if (options.start) params.set("start", "1");
  if (options.retry) params.set("retry", "1");
  const query = params.toString();
  const target = query ? `/api/sms/google-messages/status?${query}` : "/api/sms/google-messages/status";

  const response = await retryIdempotent({
    method: "GET",
    maxAttempts: 3,
    baseMs: 300,
    maxDelayMs: 2500,
    fn: async (attempt) => {
      let res = await fetchWithTimeout(target, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
      }, 20_000);
      if (res.status === 401) {
        res = await fetchWithTimeout(target, {
          cache: "no-store",
          headers: { Authorization: `Bearer ${await user.getIdToken(true)}` },
        }, 20_000);
      }
      if (attempt < 3 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        const err = new Error(`Transient SMS worker HTTP ${res.status}`) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      return res;
    },
  });
  const parsed = await readApiJson<GoogleMessagesStatus>(response);
  if (parsed.nonJson) {
    throw new Error("SMS device service is temporarily busy or restarting. Please try again in a moment.");
  }
  if (!parsed.ok) {
    throw new Error(sanitizeUiError(parsed.data.error, "Google Messages status could not be loaded."));
  }
  return parsed.data as GoogleMessagesStatus;
}

export async function submitGoogleMessagesAuth(payload: {
  email?: string;
  password?: string;
  code?: string;
  reset?: boolean;
}): Promise<GoogleMessagesStatus> {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before connecting Google Messages.");
  const response = await fetchWithTimeout("/api/sms/google-messages/auth", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  }, 26_000);
  const parsed = await readApiJson<GoogleMessagesStatus>(response);
  if (parsed.nonJson) {
    throw new Error("SMS device service is temporarily busy. Please try again shortly.");
  }
  if (!parsed.ok) {
    throw new Error(sanitizeUiError(parsed.data.error, "Google Messages sign-in step failed."));
  }
  return parsed.data as GoogleMessagesStatus;
}

export async function disconnectGoogleMessagesSession() {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before disconnecting Google Messages.");
  const response = await fetchWithTimeout("/api/sms/google-messages/disconnect", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    cache: "no-store",
  }, 10_000);
  const parsed = await readApiJson<{ disconnected?: boolean; sms?: Record<string, unknown> }>(response);
  if (!parsed.ok) {
    throw new Error(sanitizeUiError(parsed.data.error, "Google Messages could not be disconnected."));
  }
  return parsed.data;
}

export async function sendWhatsAppMessage(leadId: string, message: string) {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in again before contacting a lead.");
  const response = await fetchWithTimeout("/api/whatsapp/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await user.getIdToken()}`,
    },
    body: JSON.stringify({ message, leadId }),
  }, 12_000);
  const parsed = await readApiJson<{ sent?: boolean }>(response);
  if (!parsed.ok) {
    const error = new Error(sanitizeUiError(parsed.data.error, "WhatsApp message could not be sent."));
    if (parsed.status === 409) error.name = "ConflictError";
    throw error;
  }
  return parsed.data;
}
