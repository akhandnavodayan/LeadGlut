export type UserChannelSlot = {
  acquired: boolean;
  activeCount: number;
  maxConcurrent: number;
  retryAfterSec: number;
  release: () => void;
};

export function acquireUserChannelSlot(
  userId: string,
  channel: string,
  maxConcurrent?: number,
): UserChannelSlot;

export function clearUserChannelSlots(): void;
