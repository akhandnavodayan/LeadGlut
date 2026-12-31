export type LeadAuditCheck = {
  label: string;
  passed: boolean;
  detail: string;
};

export type PublicLeadAuditReport = {
  token: string;
  businessName: string;
  category: string | null;
  location: string | null;
  website: string | null;
  score: number;
  grade: string;
  checks: LeadAuditCheck[];
  issues: string[];
  recommendations: string[];
  agencyName: string;
  agencyPhone: string | null;
  auditedAt: string | null;
};

export declare function normalizeAuditUrlInput(rawUrl?: unknown): string;
export declare function probeWebsiteSignals(
  rawUrl?: unknown,
  options?: { fetchImpl?: typeof fetch; lookup?: unknown },
): Promise<Record<string, unknown>>;
export declare function runAndSaveLeadAudit(params: {
  db?: unknown;
  mongoDb?: unknown;
  userId: string;
  leadId: string;
  lead: Record<string, unknown>;
  overrideUrl?: string;
  agency?: { businessName?: string | null; displayName?: string | null; phone?: string | null };
  fetchImpl?: typeof fetch;
  lookup?: unknown;
  now?: Date;
}): Promise<PublicLeadAuditReport & { userId: string; leadId: string }>;
export declare function getLeadAuditByToken(params: {
  db?: unknown;
  mongoDb?: unknown;
  token: string;
}): Promise<PublicLeadAuditReport | null>;
export declare function sanitizePublicAuditReport(audit: unknown): PublicLeadAuditReport | null;
