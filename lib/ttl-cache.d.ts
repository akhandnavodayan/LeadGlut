export function getCachedValue<T = unknown>(key: string, now?: number): T | undefined;
export function setCachedValue<T = unknown>(key: string, value: T, ttlMs?: number, now?: number): T;
export function getOrLoadCached<T = unknown>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  options?: { staleWhileErrorMs?: number },
): Promise<T>;
export function invalidateCacheKey(key: string): void;
export function invalidateCachePrefix(prefix: string): void;
export function isForbiddenCacheKey(key: string): boolean;
export function pingRedisHealth(): Promise<{
  configured: boolean;
  ok: boolean;
  mode: string;
  latencyMs?: number;
  error?: string;
}>;
export function setRedisClientForTest(client: unknown): void;
export function clearCache(): void;
