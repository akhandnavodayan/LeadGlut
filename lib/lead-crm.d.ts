export type CrmStageId =
  | "new"
  | "contacted"
  | "replied"
  | "interested"
  | "followup"
  | "won"
  | "not_interested";

export type CallOutcomeId =
  | "connected"
  | "callback"
  | "busy"
  | "no_answer"
  | "wrong_number"
  | "won";

export declare const CRM_STAGES: Array<{
  id: CrmStageId;
  label: string;
  tone: string;
}>;

export declare const CALL_OUTCOMES: Array<{
  id: CallOutcomeId;
  label: string;
}>;

export declare function normalizeCrmStage(value: unknown, fallback?: CrmStageId): CrmStageId;
export declare function normalizeCallOutcome(value: unknown): CallOutcomeId | null;
export declare function sanitizeCrmNotes(value: unknown): string | undefined;
export declare function normalizeFollowUpIso(value: unknown): string | null | undefined;
export declare function auditLeadWebsite(
  website?: string | null,
  instagram?: string | null,
): { tag: "no_website" | "social_only" | "has_website"; label: string };
export declare function isFollowUpDue(
  followUpAt?: string | null,
  nowMs?: number,
): "overdue" | "today" | "upcoming" | null;
export declare function buildTelHref(rawPhone?: string | null): string;
export declare function stageLabel(stageId?: string | null): string;
