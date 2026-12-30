export const DEFAULT_BULK_BATCH_SIZE: number;

export interface BulkWriteSummary {
  batches: number;
  totalOps: number;
  succeededCount: number;
  failedCount: number;
  errors: Array<{
    batchIndex: number;
    opIndex: number;
    code: unknown;
    message: string;
  }>;
}

export function executeMongoBulkWrites(
  collection: {
    collectionName?: string;
    bulkWrite: (ops: Array<Record<string, unknown>>, opts?: { ordered?: boolean }) => Promise<Record<string, unknown>>;
  } | null | undefined,
  operations: Array<Record<string, unknown>>,
  options?: { batchSize?: number; throwOnBatchFailure?: boolean },
): Promise<BulkWriteSummary>;
