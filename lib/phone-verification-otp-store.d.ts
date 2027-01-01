export const PHONE_VERIFY_OTP_COLLECTION: string;
export const PHONE_VERIFY_OTP_COOLDOWN_MS: number;
export const PHONE_VERIFY_OTP_MAX_ATTEMPTS: number;
export const PHONE_VERIFY_OTP_RE: RegExp;
export const PHONE_VERIFY_OTP_TTL_MS: number;

export class PhoneVerifyOtpError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;
  constructor(message: string, status?: number, code?: string, extra?: Record<string, unknown>);
}

export function generatePhoneVerifyOtp(): string;
export function hashPhoneVerifyOtp(params: {
  uid: string;
  phoneE164: string;
  otp: string;
  env?: NodeJS.ProcessEnv;
}): string;
export function issuePhoneVerifyOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  uid: string;
  phoneE164: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{ challengeId: string; otp: string; expiresAt: Date; resendAvailableAt: Date }>;
export function rollbackUnsentPhoneVerifyOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  challengeId: string;
}): Promise<void>;
export function verifyPhoneVerifyOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  auth: ReturnType<typeof import("./firebase-admin").adminServices>["auth"];
  uid: string;
  phoneE164: string;
  code: string;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<{ verified: true; phoneVerified: true; phoneE164: string }>;
