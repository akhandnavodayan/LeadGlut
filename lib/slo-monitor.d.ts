export const TARGET_SLO_AVAILABILITY: number;
export const SLO_WINDOW_DAYS: number;
export const SLO_MONTHLY_DOWNTIME_BUDGET_MIN: number;

export interface SloSnapshot {
  targetAvailabilityPct: number;
  allowedErrorRatePct: number;
  windowDays: number;
  monthlyDowntimeBudgetMin: number;
  totalRequests: number;
  serverErrors: number;
  slowOver2s: number;
  observedAvailabilityPct: number;
  errorBudgetRemainingPct: number;
  budgetExhausted: boolean;
  recommendedAction: "normal" | "freeze_non_essential_deploys";
  rtoMinutesTarget: number;
  rpoHoursTarget: number;
}

export function resetSloMetricsForTest(): void;
export function recordSloSample(statusCode: number, durationMs?: number, nowMs?: number): void;
export function getSloSnapshot(nowMs?: number): SloSnapshot;
