export const AUDIT_COLLECTION: "audit_logs";

export interface AuditLogEntryDto {
  id: string;
  seq: number;
  ts: string;
  actorUid: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  ip: string;
  status: string;
  details: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
}

export interface AuditChainVerification {
  valid: boolean;
  count: number;
  brokenIndex: number | null;
  reason: string | null;
}

export function computeAuditEntryHash(
  entry: Record<string, unknown>,
  options?: { hmacSecret?: string },
): string;

export function maskIpForAudit(rawIp: unknown): string;

export function sanitizeAuditMetadata(details: unknown): Record<string, unknown>;

export function recordAuditEvent(params: {
  col?: unknown;
  actorUid: string;
  actorRole?: "admin" | "user" | "system" | string;
  action: string;
  targetType: string;
  targetId?: string;
  ip?: string;
  status?: "success" | "denied" | string;
  details?: Record<string, unknown>;
  now?: Date;
  hmacSecret?: string;
  strict?: boolean;
}): Promise<{ recorded: boolean; id?: string; seq?: number; prevHash?: string; entryHash?: string; reason?: string; error?: string }>;

export function verifyAuditChain(
  entries: Array<Record<string, unknown>>,
  options?: { allowWindowStart?: boolean; hmacSecret?: string },
): AuditChainVerification;

export function listAuditLogs(options?: {
  col?: unknown;
  limit?: number;
  hmacSecret?: string;
}): Promise<{ entries: AuditLogEntryDto[]; integrity: AuditChainVerification }>;
