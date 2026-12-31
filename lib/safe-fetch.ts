"use client";

export const QUOTA_ERROR_PATTERN =
  /RESOURCE_EXHAUSTED|Quota exceeded|Database quota|database limits|quota[-_\s]?exceeded|daily.*usage limit|exceeded.*quota|exceeded.*usage limit/i;

const RAW_JSON_ERROR_PATTERN =
  /Unexpected token|not valid JSON|JSON\.parse|Unexpected end of JSON|non-JSON response|invalid JSON/i;

const ABORT_ERROR_PATTERN =
  /AbortError|signal is aborted without reason|the user aborted a request|operation was aborted|CLIENT_ABORT/i;

const TIMEOUT_ERROR_PATTERN =
  /TimeoutError|timed out|request took too long/i;

export function isAbortLikeError(raw: unknown): boolean {
  if (!raw) return false;
  if (typeof raw === "object" && "name" in raw) {
    const name = String((raw as { name?: unknown }).name || "");
    if (name === "AbortError" || name === "TimeoutError") return true;
  }
  const message =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "";
  return ABORT_ERROR_PATTERN.test(message) || TIMEOUT_ERROR_PATTERN.test(message);
}

export function isQuotaErrorText(raw: unknown): boolean {
  const message =
    raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  return QUOTA_ERROR_PATTERN.test(message);
}

export function sanitizeUiError(
  raw: unknown,
  fallback: string,
  suppressQuota = false,
): string {
  const message =
    raw instanceof Error ? raw.message : typeof raw === "string" ? raw : "";
  if (QUOTA_ERROR_PATTERN.test(message)) {
    return suppressQuota
      ? ""
      : "Service is temporarily busy due to database limits. Please try again in a moment.";
  }
  if (RAW_JSON_ERROR_PATTERN.test(message)) {
    return "Server response was interrupted or timed out. Please try again in a moment.";
  }
  if (TIMEOUT_ERROR_PATTERN.test(message) || (raw && typeof raw === "object" && "name" in raw && (raw as { name?: unknown }).name === "TimeoutError")) {
    return "Server took too long to respond. Please tap Retry in a moment.";
  }
  if (ABORT_ERROR_PATTERN.test(message) || (raw && typeof raw === "object" && "name" in raw && (raw as { name?: unknown }).name === "AbortError")) {
    return suppressQuota ? "" : (fallback || "Request was interrupted. Please try again.");
  }
  if (message === "[object Object]") {
    return fallback;
  }
  return message || fallback;
}

function makeAbortReason(message: string, name: "TimeoutError" | "AbortError") {
  if (typeof DOMException === "function") {
    return new DOMException(message, name);
  }
  const err = new Error(message);
  err.name = name;
  return err;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  const abortFromExternal = () => {
    controller.abort(
      externalSignal?.reason ?? makeAbortReason("Request was cancelled", "AbortError"),
    );
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortFromExternal();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, { once: true });
    }
  }
  const timer = window.setTimeout(
    () => controller.abort(makeAbortReason("Request timed out", "TimeoutError")),
    timeoutMs,
  );
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", abortFromExternal);
    }
  }
}

export async function readApiJson<T = Record<string, unknown>>(
  response: Response,
): Promise<{
  ok: boolean;
  status: number;
  data: Partial<T> & { error?: string; code?: string };
  nonJson?: boolean;
}> {
  let raw = "";
  try {
    raw = await response.text();
  } catch {
    return {
      ok: false,
      status: response.status || 502,
      nonJson: true,
      data: {
        error: "Could not read server response. Check your connection and try again.",
      } as Partial<T> & { error?: string; code?: string },
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: response.ok,
      status: response.status,
      data: (response.ok
        ? {}
        : {
            error:
              response.status >= 500
                ? "Server is temporarily busy. Please try again in a moment."
                : `Request failed (HTTP ${response.status}).`,
          }) as Partial<T> & { error?: string; code?: string },
    };
  }
  try {
    const parsed = JSON.parse(trimmed) as Partial<T> & { error?: string; code?: string };
    if (!parsed || typeof parsed !== "object") {
      return {
        ok: false,
        status: response.status || 502,
        nonJson: true,
        data: {
          error:
            response.status >= 500
              ? "Server is temporarily busy. Please try again in a moment."
              : "Unexpected server response. Please retry.",
        } as Partial<T> & { error?: string; code?: string },
      };
    }
    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
    };
  } catch {
    return {
      ok: false,
      status: response.status || 502,
      nonJson: true,
      data: {
        error:
          response.status === 401
            ? "Your session expired. Please sign in again."
            : response.status === 429
              ? "Too many requests right now. Please wait a few seconds and retry."
              : "Server is temporarily busy or restarting. Please try again in a moment.",
      } as Partial<T> & { error?: string; code?: string },
    };
  }
}
