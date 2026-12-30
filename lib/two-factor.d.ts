export const TWO_FACTOR_COOKIE_NAME: string;
export const TWO_FACTOR_REFRESH_COOKIE_NAME: string;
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
export function summarizeUserAgent(userAgent?: string | null): string;
export function issueRotatingSessionToken(params: {
  uid: string;
  sessionsCol: {
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>;
  } | null;
  userAgent?: string;
  now?: Date;
}): Promise<{ familyId: string; deviceLabel: string; cookieValue: string; expiresAt: Date } | null>;
export function listActiveSessionsForUser(params: {
  uid: string;
  currentCookieValue?: string;
  sessionsCol: {
    find: (filter: Record<string, unknown>) => {
      sort: (spec: Record<string, 1 | -1>) => { limit: (n: number) => { toArray: () => Promise<Array<Record<string, unknown>>> } };
      toArray: () => Promise<Array<Record<string, unknown>>>;
    };
  } | null;
  now?: Date;
}): Promise<Array<{
  sessionId: string;
  deviceLabel: string;
  createdAt: string | null;
  lastActiveAt: string | null;
  expiresAt: string | null;
  isCurrent: boolean;
}>>;
export function revokeSessionById(params: {
  uid: string;
  sessionId: string;
  currentCookieValue?: string;
  sessionsCol: {
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<{ matchedCount?: number }>;
  } | null;
  now?: Date;
}): Promise<{ revoked: boolean; isCurrent: boolean }>;
export function revokeAllUserSessions(params: {
  uid: string;
  sessionsCol: {
    updateMany: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<{ modifiedCount?: number; matchedCount?: number }>;
  } | null;
  auth?: { revokeRefreshTokens?: (uid: string) => Promise<void> } | null;
  now?: Date;
}): Promise<{ revokedCount: number; tokensRevoked: boolean }>;
export function rotateRefreshSessionToken(params: {
  cookieValue: string | undefined;
  expectedUid?: string | null;
  sessionsCol: {
    findOne: (filter: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>;
  } | null;
  auth?: { revokeRefreshTokens?: (uid: string) => Promise<void> } | null;
  now?: Date;
}): Promise<{
  ok: boolean;
  uid?: string;
  familyId?: string;
  cookieValue?: string;
  expiresAt?: Date;
  reuseDetected?: boolean;
  status?: number;
  code?: string;
  error?: string;
}>;
export function revokeSessionTokenFamily(params: {
  cookieValue: string | undefined;
  sessionsCol: {
    updateOne: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<unknown>;
  } | null;
  now?: Date;
}): Promise<boolean>;
