export type DeadLetterJobRecord = {
  id: string;
  sourceQueue: string;
  sourceJobId: string;
  userId: string | null;
  payload: Record<string, unknown>;
  errorMessage: string;
  attemptCount: number;
  replayCount: number;
  status: string;
  createdAt: string | null;
  updatedAt: string | null;
  replayedAt: string | null;
};

export function dlqDocId(sourceQueue: string, sourceJobId: string): string;
export function enqueueDeadLetterJob(params: {
  mongoDb?: unknown;
  dlqCol?: unknown;
  sourceQueue: string;
  sourceJobId: string;
  userId?: string | null;
  payload?: Record<string, unknown>;
  errorMessage?: string;
  attemptCount?: number;
  now?: Date;
}): Promise<string | null>;
export function listDeadLetterJobs(options?: {
  dlqCol?: unknown;
  status?: string;
  limit?: number;
}): Promise<DeadLetterJobRecord[]>;
export function replayDeadLetterJob(params: {
  dlqId: string;
  dlqCol?: unknown;
  getQueueCol?: (queueName: string) => Promise<unknown>;
  now?: Date;
}): Promise<{
  replayed: boolean;
  id: string;
  sourceQueue: string;
  sourceJobId: string;
  matchedSourceJob: boolean;
}>;
