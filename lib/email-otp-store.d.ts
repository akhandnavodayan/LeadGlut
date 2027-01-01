export const EMAIL_OTP_COLLECTION: "email_otp_verifications";
export const EMAIL_OTP_RE: RegExp;
export const EMAIL_OTP_TTL_MS: number;
export const EMAIL_OTP_COOLDOWN_MS: number;
export const EMAIL_OTP_MAX_ATTEMPTS: number;

export class EmailOtpError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;
  constructor(message: string, status?: number, code?: string, extra?: Record<string, unknown>);
}

export function generateEmailOtp(): string;
export function hashEmailOtp(otp: string, uid: string): string;
export function issueEmailOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  uid: string;
  email: string;
  now?: Date;
}): Promise<{
  challengeId: string;
  otp: string;
  expiresAt: Date;
  resendAvailableAt: Date;
}>;
export function rollbackUnsentEmailOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  challengeId: string;
}): Promise<void>;
export function verifyEmailOtpChallenge(params: {
  db: FirebaseFirestore.Firestore;
  auth: { updateUser: (uid: string, props: { emailVerified: boolean }) => Promise<unknown> };
  uid: string;
  email: string;
  code: string;
  invalidateAccessCache?: ((uid: string) => void) | null;
  now?: Date;
}): Promise<{ verified: true; emailVerified: true; email: string }>;
