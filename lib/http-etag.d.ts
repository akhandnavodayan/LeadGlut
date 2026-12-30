export function computeStrongEtag(payload: unknown): string;
export function isEtagMatch(ifNoneMatchHeader: string | null | undefined, etag: string): boolean;
export function jsonWithEtag(
  request: { headers?: Headers | Record<string, string | undefined> } | null | undefined,
  payload: unknown,
  options?: { status?: number; headers?: Record<string, string> | Headers },
): Response;
