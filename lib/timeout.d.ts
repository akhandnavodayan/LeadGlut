import type { Collection, Document } from "mongodb";

export const DEFAULT_MONGO_MAX_TIME_MS: number;
export const DEFAULT_REQUEST_DEADLINE_MS: number;

export class TimeoutError extends Error {
  status: number;
  code: string;
  constructor(message?: string, status?: number, code?: string);
}

export function clampTimeoutMs(rawValue: unknown, fallback: number, min?: number, max?: number): number;
export function getRequestDeadlineSignal(): AbortSignal | null;
export function getRemainingRequestBudgetMs(requestedMs?: number, nowMs?: number): number;
export function throwIfRequestAborted(message?: string): void;
export function isTimeoutError(error: unknown): boolean;
export function runWithTimeout<T>(
  operation: ((signal?: AbortSignal | null) => Promise<T>) | Promise<T>,
  timeoutMs?: number,
  message?: string,
): Promise<T>;
export function wrapCollectionWithTimeout<T extends Document = Document>(
  collection: Collection<T>,
  maxTimeMs?: number,
): Collection<T>;
