const CHUNK_LOAD_ERROR_PATTERN =
  /ChunkLoadError|Loading chunk [\w-]+ failed|Loading CSS chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed/i;

const CHUNK_RELOAD_STORAGE_KEY = "leadglut:chunk-reload-ts";

export function isChunkLoadError(input: unknown): boolean {
  const message =
    typeof input === "string"
      ? input
      : input instanceof Error
        ? `${input.name || ""} ${input.message || ""}`
        : String(input || "");
  return CHUNK_LOAD_ERROR_PATTERN.test(message);
}

export function extractSameOriginStaticChunkUrl(
  input: unknown,
  currentOrigin?: string,
): string | null {
  const message =
    typeof input === "string"
      ? input
      : input instanceof Error
        ? input.message || ""
        : String(input || "");
  if (!message) return null;

  const origin =
    currentOrigin ||
    (typeof window !== "undefined" ? window.location.origin : "");
  if (!origin) return null;

  const matches = message.match(/https?:\/\/[^\s"'`)<>]+/g) || [];
  for (const candidate of matches) {
    try {
      const parsed = new URL(candidate);
      if (parsed.origin === origin && parsed.pathname.startsWith("/_next/static/")) {
        return parsed.toString();
      }
    } catch {
      // Skip malformed URL substrings
    }
  }
  return null;
}

export function buildCacheBustReloadUrl(href: string, timestamp = Date.now()): string {
  try {
    const url = new URL(href);
    url.searchParams.set("_cr", String(timestamp));
    return url.toString();
  } catch {
    const sep = href.includes("?") ? "&" : "?";
    return `${href}${sep}_cr=${timestamp}`;
  }
}

export async function refreshPoisonedChunkAndReload(
  input: unknown,
  options: { throttleMs?: number; force?: boolean } = {},
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const message =
    typeof input === "string"
      ? input
      : input instanceof Error
        ? `${input.name || ""} ${input.message || ""}`
        : String(input || "");

  const throttleMs = options.throttleMs ?? 15_000;
  const force = Boolean(options.force);

  if (!force) {
    try {
      const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || 0);
      if (Number.isFinite(last) && last > 0 && Date.now() - last <= throttleMs) {
        return false;
      }
      window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
    } catch {
      // Proceed even if sessionStorage is restricted
    }
  } else {
    try {
      window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors
    }
  }

  // Overwrite any poisoned HTTP cache entry (e.g. a cached 502/504 chunk response) before reloading
  const chunkUrl = extractSameOriginStaticChunkUrl(message, window.location.origin);
  if (chunkUrl) {
    await Promise.race([
      fetch(chunkUrl, { cache: "reload", credentials: "same-origin" }).catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1200)),
    ]);
  }

  if ("caches" in window) {
    await Promise.race([
      window.caches
        .keys()
        .then((keys) => Promise.all(keys.map((key) => window.caches.delete(key))))
        .catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 400)),
    ]);
  }

  window.location.replace(buildCacheBustReloadUrl(window.location.href));
  return true;
}
