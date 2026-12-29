export const USER_IDLE_TIMEOUT_MS: number;
export const ADMIN_IDLE_TIMEOUT_MS: number;
export const IDLE_WARNING_WINDOW_MS: number;
export const DRAFT_TTL_MS: number;

export function buildDraftStorageKey(scope: string, uid: string): string;
export function stripSensitiveDraftFields<T>(value: T): T;
export function serializeDraftRecord(payload: unknown, nowMs?: number): string;
export function parseDraftRecord<T = Record<string, unknown>>(
  rawJson: string | null | undefined,
  nowMs?: number,
): { savedAtMs: number; data: T } | null;
export function computeIdlePhase(params: {
  lastActivityMs: number;
  nowMs?: number;
  timeoutMs?: number;
  warningWindowMs?: number;
}): {
  phase: "active" | "warning" | "expired";
  remainingMs: number;
  remainingSec: number;
};
