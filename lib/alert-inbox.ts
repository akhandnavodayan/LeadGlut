export const ALERT_INBOX_CHANNEL = "leadglut-alerts-sync";

export function buildAlertInboxStorageKey(uid: string | null | undefined): string {
  const cleanUid = String(uid || "anon").replace(/[^a-zA-Z0-9._-]/g, "");
  return `leadglut-read-alerts:${cleanUid}`;
}

export function loadReadAlertIds(uid: string | null | undefined): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(buildAlertInboxStorageKey(uid));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

export function saveReadAlertIds(
  uid: string | null | undefined,
  ids: Iterable<string>,
): string[] {
  const list = [...new Set([...ids].map((id) => String(id).trim()).filter(Boolean))].slice(-200);
  if (typeof window === "undefined") return list;
  try {
    window.localStorage.setItem(buildAlertInboxStorageKey(uid), JSON.stringify(list));
    if (typeof window.BroadcastChannel === "function") {
      const ch = new window.BroadcastChannel(ALERT_INBOX_CHANNEL);
      ch.postMessage({ type: "read_sync", uid: uid || "anon", readIds: list });
      ch.close();
    }
  } catch {
    // Ignore storage/broadcast unavailability
  }
  return list;
}
