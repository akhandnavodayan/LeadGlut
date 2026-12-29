export interface RouteLatencySummary {
  route: string;
  method: string;
  count: number;
  errorCount: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  avgMs: number;
  thresholdMs: number;
  breachingNow: boolean;
  breachStartedAt: string | null;
  sustainedMs: number;
  alertActive: boolean;
}

export interface LatencyAlertPayload {
  route: string;
  method: string;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  thresholdMs: number;
  sustainedMs: number;
  sampleCount: number;
  triggeredAt: string;
}

export interface LatencySummaryReport {
  windowMs: number;
  thresholdMs: number;
  sustainedThresholdMs: number;
  trackedRoutes: number;
  activeBreachCount: number;
  worstP95Ms: number;
  routes: RouteLatencySummary[];
  recentAlerts: LatencyAlertPayload[];
}

export const DEFAULT_THRESHOLD_MS: number;
export const DEFAULT_SUSTAINED_MS: number;
export const DEFAULT_WINDOW_MS: number;

export function computePercentile(sortedValues: number[], percentile: number): number;
export function recordRouteLatency(
  route: string,
  method: string,
  durationMs: number,
  statusCode?: number,
  nowMs?: number,
  options?: {
    windowMs?: number;
    thresholdMs?: number;
    sustainedMs?: number;
    minSamples?: number;
    cooldownMs?: number;
    onAlert?: (payload: LatencyAlertPayload) => void;
  },
): { alerted: boolean; summary: RouteLatencySummary | null };
export function getLatencySummary(
  nowMs?: number,
  options?: { windowMs?: number; thresholdMs?: number },
): LatencySummaryReport;
export function resetLatencyMonitorForTest(): void;
