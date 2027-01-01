import { fetchWithTimeout, readApiJson, sanitizeUiError } from "./safe-fetch";

export type CustomAuthEmailType = "reset" | "verify";

export async function sendCustomAuthEmail(
  email: string,
  type: CustomAuthEmailType,
) {
  const response = await fetchWithTimeout("/api/auth/send-mail", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, type }),
  }, 12_000);

  const parsed = await readApiJson<{ message?: string }>(response);
  if (!parsed.ok) {
    throw new Error(
      sanitizeUiError(parsed.data.error, "The email could not be sent. Please try again later."),
    );
  }

  return parsed.data;
}

export async function sendEmailVerificationOtp(token: string) {
  const response = await fetchWithTimeout("/api/auth/email-otp/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  }, 15_000);

  const parsed = await readApiJson<{
    ok?: boolean;
    sent?: boolean;
    alreadyVerified?: boolean;
    email?: string;
    expiresInSec?: number;
    resendCooldownSec?: number;
    resendAvailableAt?: string;
    retryAfterSec?: number;
    code?: string;
    message?: string;
  }>(response);
  if (!parsed.ok) {
    const err = new Error(
      sanitizeUiError(parsed.data.error, "Could not send verification code. Please try again."),
    ) as Error & { code?: string; status?: number; retryAfterSec?: number };
    err.code = parsed.data.code;
    err.status = parsed.status;
    if (typeof parsed.data.retryAfterSec === "number") {
      err.retryAfterSec = parsed.data.retryAfterSec;
    }
    throw err;
  }

  return parsed.data;
}

export async function verifyEmailOtpCode(token: string, code: string) {
  const response = await fetchWithTimeout("/api/auth/email-otp/verify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ code }),
  }, 12_000);

  const parsed = await readApiJson<{
    ok?: boolean;
    emailVerified?: boolean;
    email?: string;
    code?: string;
    message?: string;
  }>(response);
  if (!parsed.ok) {
    const err = new Error(
      sanitizeUiError(parsed.data.error, "Verification code check failed."),
    ) as Error & { code?: string; status?: number };
    err.code = parsed.data.code;
    err.status = parsed.status;
    throw err;
  }

  return parsed.data;
}
