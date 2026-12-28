"use client";

export const QUOTA_ERROR_PATTERN =
  /RESOURCE_EXHAUSTED|Quota exceeded|Database quota|database limits|quota[-_\s]?exceeded|daily.*usage limit|exceeded.*quota|exceeded.*usage limit/i;

const RAW_JSON_ERROR_PATTERN =
  /Unexpected token|not valid JSON|JSON\.parse|Unexpected end of JSON|non-JSON response|invalid JSON/i;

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
  return message || fallback;
}

export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  const abortFromExternal = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, { once: true });
    }
  }
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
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
