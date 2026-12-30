const writeFenceMap = new Map<string, number>();

export const DEFAULT_READ_YOUR_WRITES_WINDOW_MS = 10_000;

function makeKey(uid: string | null | undefined, scope: string) {
  return `${String(uid || "anon").trim()}:${String(scope || "leads").trim()}`;
}

export function markLocalWrite(
  uid: string | null | undefined,
  scope = "leads",
  ttlMs = DEFAULT_READ_YOUR_WRITES_WINDOW_MS,
  nowMs = Date.now(),
): number {
  const untilMs = nowMs + Math.max(500, Math.min(60_000, Number(ttlMs) || DEFAULT_READ_YOUR_WRITES_WINDOW_MS));
  const key = makeKey(uid, scope);
  writeFenceMap.set(key, untilMs);
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(`leadglut-ryw:${key}`, String(untilMs));
    } catch {
      // Ignore sessionStorage unavailable
    }
  }
  return untilMs;
}

export function shouldReadFromPrimary(
  uid: string | null | undefined,
  scope = "leads",
  nowMs = Date.now(),
): boolean {
  const key = makeKey(uid, scope);
  const memUntil = writeFenceMap.get(key) || 0;
  if (memUntil > nowMs) return true;
  if (typeof window !== "undefined") {
    try {
      const raw = Number(window.sessionStorage.getItem(`leadglut-ryw:${key}`) || 0);
      if (raw > nowMs) {
        writeFenceMap.set(key, raw);
        return true;
      }
    } catch {
      // Ignore storage error
    }
  }
  return false;
}

export function clearReadYourWritesForTest() {
  writeFenceMap.clear();
}
