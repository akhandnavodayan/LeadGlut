export declare const RETRYABLE_STATUSES: Set<number>;
export declare const RETRYABLE_ERROR_CODES: Set<string>;

export declare function computeBackoffWithJitter(options?: {
  attempt?: number;
  baseMs?: number;
  factor?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  random?: () => number;
}): number;

export declare function canRetryOperation(options?: {
  method?: string;
  isIdempotent?: boolean;
  idempotencyKey?: string;
}): boolean;

export declare function isRetryableTransientFailure(error: unknown): boolean;

export declare function retryIdempotent<T>(options: {
  fn: (attempt: number) => Promise<T>;
  method?: string;
  isIdempotent?: boolean;
  idempotencyKey?: string;
  maxAttempts?: number;
  baseMs?: number;
  factor?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}): Promise<T>;
