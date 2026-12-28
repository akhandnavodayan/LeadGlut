export function normalizePhoneToE164(value: unknown): string | null;
export function formatPhoneForDisplay(value: unknown): string;
export function normalizeOtpCode(value: unknown): string;
export function isValidOtpCode(value: unknown): boolean;
export function extractFirebaseAuthCode(error: unknown): string | null;
export function formatPhoneAuthError(error: unknown, fallback?: string): string;
