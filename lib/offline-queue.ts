export type OfflineCrmMutation = {
  id: string;
  leadId: string;
  payload: Record<string, unknown>;
  createdAtMs: number;
};

export function offlineQueueStorageKey(uid: string | null | undefined): string {
  const cleanUid = String(uid || "anon").replace(/[^a-zA-Z0-9._-]/g, "");
  return `leadglut-offline-queue:${cleanUid}`;
}

export function isBrowserOffline(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.onLine === false;
}

export function loadOfflineQueue(uid: string | null | undefined): OfflineCrmMutation[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(offlineQueueStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineCrmMutation =>
        Boolean(item && typeof item === "object" && typeof item.id === "string" && typeof item.leadId === "string"),
    );
  } catch {
    return [];
  }
}

export function saveOfflineQueue(
  uid: string | null | undefined,
  queue: OfflineCrmMutation[],
): OfflineCrmMutation[] {
  const bounded = queue.slice(-100);
  if (typeof window !== "undefined") {
    try {
      if (bounded.length === 0) {
        window.localStorage.removeItem(offlineQueueStorageKey(uid));
      } else {
        window.localStorage.setItem(offlineQueueStorageKey(uid), JSON.stringify(bounded));
      }
    } catch {
      // Ignore storage failures
    }
  }
  return bounded;
}

export function enqueueOfflineMutation(
  uid: string | null | undefined,
  entry: Omit<OfflineCrmMutation, "id" | "createdAtMs">,
  nowMs = Date.now(),
): OfflineCrmMutation[] {
  const current = loadOfflineQueue(uid);
  // Coalesce pending mutations for the same leadId so reconnect sends the user's newest draft first
  const filtered = current.filter((item) => item.leadId !== entry.leadId);
  const next: OfflineCrmMutation = {
    id: `off_${nowMs}_${Math.random().toString(36).slice(2, 8)}`,
    leadId: entry.leadId,
    payload: entry.payload,
    createdAtMs: nowMs,
  };
  return saveOfflineQueue(uid, [...filtered, next]);
}

export async function flushOfflineQueue({
  uid,
  queueOverride,
  executor,
}: {
  uid: string | null | undefined;
  queueOverride?: OfflineCrmMutation[];
  executor: (item: OfflineCrmMutation) => Promise<{ ok: boolean; status?: number; conflict?: unknown }>;
}): Promise<{
  syncedCount: number;
  remaining: OfflineCrmMutation[];
  conflicts: Array<{ item: OfflineCrmMutation; conflict: unknown }>;
}> {
  const items = queueOverride ? [...queueOverride] : loadOfflineQueue(uid);
  if (items.length === 0) {
    return { syncedCount: 0, remaining: [], conflicts: [] };
  }

  let syncedCount = 0;
  const remaining: OfflineCrmMutation[] = [];
  const conflicts: Array<{ item: OfflineCrmMutation; conflict: unknown }> = [];

  for (const item of items) {
    try {
      const outcome = await executor(item);
      if (outcome.ok) {
        syncedCount += 1;
      } else if (outcome.status === 409) {
        conflicts.push({ item, conflict: outcome.conflict ?? null });
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }

  if (!queueOverride) {
    saveOfflineQueue(uid, remaining);
  }
  return { syncedCount, remaining, conflicts };
}
