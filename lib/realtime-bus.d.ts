export type WorkspaceBusMessage = {
  event: string;
  data: unknown;
  publishedAt: string;
  crossProcess: boolean;
};

export function createRealtimeBus(options?: {
  originId?: string;
  channel?: string;
  redisUrl?: string;
  createRedisClient?: (url: string) => unknown;
}): {
  originId: string;
  channel: string;
  publishWorkspaceEvent: (ownerUid: string, event: string, data?: unknown) => Promise<boolean>;
  subscribeWorkspaceEvents: (ownerUid: string, handler: (msg: WorkspaceBusMessage) => void) => () => void;
  ensureSubscriberConnected: () => Promise<boolean>;
  listenerCountForOwner: (ownerUid: string) => number;
  close: () => Promise<void>;
};

export function publishWorkspaceEvent(
  ownerUid: string,
  event: string,
  data?: unknown,
): Promise<boolean>;

export function subscribeWorkspaceEvents(
  ownerUid: string,
  handler: (msg: WorkspaceBusMessage) => void,
): () => void;

export function closeRealtimeBus(): Promise<void>;
