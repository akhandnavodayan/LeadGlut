export type ArchiveRunResult = {
  dryRun: boolean;
  cutoffIso: string;
  candidateCount: number;
  archivedCount: number;
  batchesProcessed: number;
};

export type RestoreRunResult = {
  dryRun: boolean;
  userId: string;
  matchedCount: number;
  restoredCount: number;
};

export function archiveColdOutreachHistory(params: {
  liveCol: unknown;
  archiveCol: unknown;
  cutoffDays?: number;
  batchSize?: number;
  maxBatches?: number;
  dryRun?: boolean;
  now?: Date;
}): Promise<ArchiveRunResult>;

export function restoreArchivedOutreach(params: {
  archiveCol: unknown;
  liveCol: unknown;
  userId: string;
  leadId?: string | null;
  limit?: number;
  dryRun?: boolean;
  now?: Date;
}): Promise<RestoreRunResult>;
