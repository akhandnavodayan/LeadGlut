export const TWO_FACTOR_COOKIE_NAME: string;
export const TWO_FACTOR_TTL_SECONDS: number;

export function generateTotpSecret(): string;
export function buildOtpAuthUri(params: { secret: string; email?: string | null; issuer?: string }): string;
export function verifyTotpCode(secret: string, code: string, options?: { nowMs?: number; windowSteps?: number }): boolean;
export function generateRecoveryCodes(count?: number): string[];
export function hashRecoveryCode(code: string): string;
export function createTwoFactorCookieValue(uid: string, authTime?: number): string | null;
export function verifyTwoFactorCookieValue(cookieValue: string | undefined, uid: string, authTime?: number): boolean;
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
