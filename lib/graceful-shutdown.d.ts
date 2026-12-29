export function isShuttingDown(): boolean;
export function getInFlightRequestCount(): number;
export function beginTrackedRequest(): () => void;
export function waitForInFlightDrain(
  maxWaitMs?: number,
  pollIntervalMs?: number,
): Promise<{ drained: boolean; remaining: number }>;
export function performGracefulShutdown(options?: {
  signal?: string;
  closeConnections?: () => Promise<void>;
  maxWaitMs?: number;
  exitOnComplete?: boolean;
}): Promise<{ drained?: boolean; remaining?: number; alreadyDraining?: boolean }>;
export function resetShutdownStateForTests(): void;
