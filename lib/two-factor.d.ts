export const TWO_FACTOR_COOKIE_NAME: string;
export const TWO_FACTOR_TTL_SECONDS: number;
export const RECENT_AUTH_WINDOW_SECONDS: number;

export function generateTotpSecret(): string;
export function buildOtpAuthUri(params: { secret: string; email?: string | null; issuer?: string }): string;
export function verifyTotpCode(secret: string, code: string, options?: { nowMs?: number; windowSteps?: number }): boolean;
export function generateRecoveryCodes(count?: number): string[];
export function hashRecoveryCode(code: string): string;
export function createTwoFactorCookieValue(uid: string, authTime?: number): string | null;
export function verifyTwoFactorCookieValue(cookieValue: string | undefined, uid: string, authTime?: number): boolean;
export function isRecentAuthTime(authTimeSec: number, nowSec?: number, maxAgeSec?: number): boolean;
export function validateCredentialPassword(rawPassword: unknown): { ok: true; password: string } | { ok: false; error: string };
export function validateCredentialEmail(
  rawEmail: unknown,
  currentEmail?: string | null,
): { ok: true; email: string } | { ok: false; error: string };
export function verifyStepUpTwoFactorChallenge(params: {
  uid: string;
  code: unknown;
  existingRecord?: Record<string, unknown> | null;
  twoFactorCol?: {
    findOne: (filter: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<unknown>;
  } | null;
  challengesCol?: {
    findOne: (filter: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    deleteOne: (filter: Record<string, unknown>) => Promise<unknown>;
  } | null;
  now?: Date;
}): Promise<{
  required: boolean;
  verified: boolean;
  missingCode?: boolean;
  method: "totp" | "email_otp" | "backup_code" | null;
}>;
export function getUserTwoFactorRecord(uid: string): Promise<{
  uid: string;
  enabled: boolean;
  encryptedSecret?: string;
  pendingEncryptedSecret?: string;
  recoveryHashes?: string[];
  updatedAt?: Date;
} | null>;
export function isTwoFactorEnabledForUser(uid: string): Promise<boolean>;
export function encryptTwoFactorSecret(secret: string): string;
export function decryptTwoFactorSecret(payload: string): string;
