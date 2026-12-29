type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export function extractClientIp(headers: Headers): string {
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}

export function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number,
) {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfter: 0 };
  }
  if (current.count >= limit) {
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { allowed: true, retryAfter: 0 };
}

export function enforceCompositeRateLimit(
  checks: Array<{ key: string; limit: number; windowMs: number }>,
) {
  const results = checks.map((c) => enforceRateLimit(c.key, c.limit, c.windowMs));
  const blocked = results.filter((r) => !r.allowed);
  if (blocked.length > 0) {
    return {
      allowed: false,
      retryAfter: Math.max(...blocked.map((r) => r.retryAfter), 1),
    };
  }
  return { allowed: true, retryAfter: 0 };
}

export function resetRateLimit(key: string) {
  buckets.delete(key);
}

export function resetUserRateLimits(uid: string) {
  if (!uid) return;
  const suffix = `:${uid}`;
  for (const key of buckets.keys()) {
    if (key.endsWith(suffix)) {
      buckets.delete(key);
    }
  }
}
