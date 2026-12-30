export interface RequestContext {
  requestId: string;
  route?: string;
  method?: string;
  traceId?: string;
  spanId?: string;
  traceparent?: string;
  deadlineAtMs?: number;
  abortSignal?: AbortSignal;
}

export interface StructuredLogger {
  log: (level: string, event: string, fields?: Record<string, unknown>) => Record<string, unknown>;
  debug: (event: string, fields?: Record<string, unknown>) => Record<string, unknown>;
  info: (event: string, fields?: Record<string, unknown>) => Record<string, unknown>;
  warn: (event: string, fields?: Record<string, unknown>) => Record<string, unknown>;
  error: (event: string, fields?: Record<string, unknown>) => Record<string, unknown>;
}

export function normalizeRequestId(rawValue: unknown): string;
export function resolveRequestId(headersOrRequest: unknown): string;
export function getRequestContext(): RequestContext | null;
export function getRequestId(): string | null;
export function runWithRequestContext<T>(context: Partial<RequestContext>, fn: () => T): T;
export function propagateRequestHeaders(headers?: Record<string, string>): Record<string, string>;
export function scrubString(value: unknown): string;
export function scrubLogData(value: unknown): unknown;
export function createLogger(
  service?: string,
  writer?: ((level: string, line: string) => void) | null,
): StructuredLogger;

export const logger: StructuredLogger;
