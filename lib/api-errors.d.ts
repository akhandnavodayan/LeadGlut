export const MONGO_UNAVAILABLE_USER_MESSAGE: string;
export const QUOTA_EXCEEDED_USER_MESSAGE: string;

export function isFirestoreQuotaOpen(): boolean;
export function markFirestoreQuotaExceeded(cooldownMs?: number): void;
export function resetFirestoreQuotaCircuitForTest(): void;
export function runFirestoreWithGuard<T>(operation: () => Promise<T>, timeoutMs?: number): Promise<T>;
export function isMongoUnavailableError(error: unknown): boolean;
export function isQuotaExceededError(error: unknown): boolean;

export function sanitizeErrorMessage(error: unknown, fallback: string): string;

export function resolveApiError(
  error: unknown,
  fallback: string,
  fallbackStatus?: number,
): {
  error: string;
  status: number;
  code?: string;
  details?: Record<string, unknown>;
  quotaExceeded: boolean;
};
