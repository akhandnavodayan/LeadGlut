import type { Collection, Document } from "mongodb";

export const DEFAULT_MONGO_MAX_TIME_MS: number;

export class TimeoutError extends Error {
  status: number;
  code: string;
  constructor(message?: string, status?: number, code?: string);
}

export function clampTimeoutMs(rawValue: unknown, fallback: number, min?: number, max?: number): number;
export function isTimeoutError(error: unknown): boolean;
export function runWithTimeout<T>(
  operation: (() => Promise<T>) | Promise<T>,
  timeoutMs?: number,
  message?: string,
): Promise<T>;
export function wrapCollectionWithTimeout<T extends Document = Document>(
  collection: Collection<T>,
  maxTimeMs?: number,
): Collection<T>;
