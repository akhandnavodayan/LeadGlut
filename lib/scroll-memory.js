const SCROLL_STORAGE_PREFIX = "leadglut-scroll:";
const scrollPositions = new Map();

function normalizeKey(key) {
  const raw = String(key || "").trim();
  return raw || "default";
}

function normalizeScrollY(y) {
  const numeric = Number(y);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.round(numeric));
}

function readStorage(storageKey) {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage?.getItem(storageKey);
    if (raw === null || raw === undefined || raw === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? normalizeScrollY(parsed) : null;
  } catch {
    return null;
  }
}

function writeStorage(storageKey, value) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.setItem(storageKey, String(value));
  } catch {
    // Ignore sessionStorage restrictions or quota failures.
  }
}

function removeStorage(storageKey) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage?.removeItem(storageKey);
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

export function saveScrollPosition(key, y) {
  const k = normalizeKey(key);
  const currentY =
    y === undefined && typeof window !== "undefined" ? window.scrollY : y;
  const clamped = normalizeScrollY(currentY);
  scrollPositions.set(k, clamped);
  writeStorage(`${SCROLL_STORAGE_PREFIX}${k}`, clamped);
  return clamped;
}

export function getSavedScrollPosition(key) {
  const k = normalizeKey(key);
  if (scrollPositions.has(k)) {
    return scrollPositions.get(k);
  }
  const stored = readStorage(`${SCROLL_STORAGE_PREFIX}${k}`);
  if (stored !== null) {
    scrollPositions.set(k, stored);
    return stored;
  }
  return null;
}

export function clearScrollPosition(key) {
  const k = normalizeKey(key);
  scrollPositions.delete(k);
  removeStorage(`${SCROLL_STORAGE_PREFIX}${k}`);
}

export function clearAllScrollPositions() {
  scrollPositions.clear();
  if (typeof window === "undefined") return;
  try {
    const storage = window.sessionStorage;
    if (!storage) return;
    const keysToDelete = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(SCROLL_STORAGE_PREFIX)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

export function restoreWindowScroll(key, options = {}) {
  const {
    fallbackY = 0,
    scrollFn,
    raf,
  } = options;
  const saved = getSavedScrollPosition(key);
  const targetY = saved !== null ? saved : normalizeScrollY(fallbackY);
  const doScroll =
    typeof scrollFn === "function"
      ? scrollFn
      : typeof window !== "undefined" && typeof window.scrollTo === "function"
        ? (top) => window.scrollTo({ top, behavior: "auto" })
        : null;

  if (!doScroll) return targetY;

  const scheduleFrame =
    typeof raf === "function"
      ? raf
      : typeof window !== "undefined" &&
          typeof window.requestAnimationFrame === "function"
        ? (cb) => window.requestAnimationFrame(cb)
        : null;

  if (scheduleFrame) {
    scheduleFrame(() => {
      scheduleFrame(() => {
        doScroll(targetY);
      });
    });
  } else {
    doScroll(targetY);
  }
  return targetY;
}

export { SCROLL_STORAGE_PREFIX };
