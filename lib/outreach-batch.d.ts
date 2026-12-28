export const MAX_WHATSAPP_BATCH_SIZE: number;
export const MAX_SMS_BATCH_SIZE: number;
export const MAX_EMAIL_BATCH_SIZE: number;
export const MAX_DELETE_BATCH_SIZE: number;
export const IDEMPOTENCY_KEY_PATTERN: RegExp;

export function isLikelyMobilePhone(rawPhone: unknown): boolean;

export function selectPriorityWhatsAppLeads<
  T extends {
    phone?: string | null;
    contactStatus?: string | null;
    email?: string | null;
    instagram?: string | null;
    category?: string | null;
    location?: string | null;
  },
>(leads: T[], limit?: number): T[];

export type BatchExecutionItemResult = {
  leadId: string;
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  skipped?: boolean;
};

export type ParsedBatchItemsResult<TNormalized> = {
  validItems: Array<{ index: number; leadId: string; value: TNormalized }>;
  invalidResults: Array<{ index: number; result: BatchExecutionItemResult }>;
  totalRequested: number;
};

export function isValidLeadId(value: unknown): value is string;

export function resolveBatchIdempotencyKey(
  value: unknown,
  prefix: string,
  leadId: string,
): string;

export function parseBatchRequestItems<
  TRaw extends Record<string, unknown>,
  TNormalized,
>(params: {
  rawItems: unknown[];
  maxItems: number;
  channelLabel: string;
  normalizeItem: (
    raw: TRaw,
    index: number,
  ) =>
    | { ok: true; leadId: string; value: TNormalized }
    | { ok: false; leadId?: string; status?: number; code?: string; error: string };
}):
  | { ok: true; data: ParsedBatchItemsResult<TNormalized> }
  | { ok: false; status: number; error: string };

export function executeBatchItems<
  TItem,
  TResult extends BatchExecutionItemResult,
>(params: {
  parsed: ParsedBatchItemsResult<TItem>;
  concurrency?: number;
  isFatalStop?: (result: TResult) => boolean;
  execute: (entry: { index: number; leadId: string; value: TItem }) => Promise<TResult>;
  createSkippedResult: (
    entry: { index: number; leadId: string; value: TItem },
    blocker: TResult,
  ) => TResult;
  createFallbackResult: (
    entry: { index: number; leadId: string; value: TItem },
  ) => TResult;
}): Promise<TResult[]>;
