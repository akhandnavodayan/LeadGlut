export type TrackedErrorEvent = {
  id: string;
  fingerprint: string;
  source: string;
  severity: string;
  version: string;
  message: string;
  stackPreview: string;
  route: string;
  count: number;
  resolved: boolean;
  lastStatusCode: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
};

export function resolveAppVersion(): string;
export function resetErrorTrackerForTest(): void;
export function scrubErrorText(value: unknown, maxLength?: number): string;
export function buildErrorFingerprint(params: {
  source?: string;
  message?: string;
  route?: string;
}): string;
export function trackErrorEvent(params: {
  source?: string;
  severity?: "info" | "warn" | "error" | "critical";
  message: string;
  stack?: string;
  route?: string;
  uid?: string | null;
  statusCode?: number;
  version?: string;
  meta?: Record<string, unknown> | null;
}): Promise<string | null>;
export function listErrorEvents(limit?: number): Promise<TrackedErrorEvent[]>;
export function resolveErrorEvent(fingerprint: string, resolved?: boolean): Promise<boolean>;
export function resolveBulkErrorEvents(options?: {
  mode?: "all" | "old_versions";
  currentVersion?: string;
}): Promise<{ matchedCount: number; modifiedCount: number }>;
