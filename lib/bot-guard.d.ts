export interface BotAssessment {
  allowed: boolean;
  status: number;
  retryAfter: number;
  reason: string | null;
  message: string;
}

export function resetBotStrikesForTest(): void;

export function recordBotStrike(
  ip: string,
  routeKey?: string,
  nowMs?: number,
): { count: number; blockedUntilMs: number };

export function assessBotRequest(params: {
  ip?: string;
  routeKey?: string;
  honeypot?: string;
  formLoadedAt?: number;
  minHumanElapsedMs?: number;
  nowMs?: number;
}): BotAssessment;
