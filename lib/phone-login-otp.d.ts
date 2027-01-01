export const PHONE_LOGIN_OTP_COOLDOWN_MS: number;
export const PHONE_LOGIN_OTP_MAX_ATTEMPTS: number;
export const PHONE_LOGIN_OTP_TTL_MS: number;

export function generatePhoneLoginOtp(): string;
export function hashPhoneLoginOtp(params: {
  uid: string;
  phoneE164: string;
  otp: string;
  secret: string;
}): string;
export function comparePhoneLoginOtpHash(expectedHex: string, candidateHex: string): boolean;
export function sendPhoneLoginOtpSms(params: {
  to: string;
  otp: string;
  senderUid?: string;
  purpose?: "login" | "verify";
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, unknown>>;
