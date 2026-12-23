type RateGlobal = typeof globalThis & { __ebRateLimits?: Map<string, number[]> };

/** Small in-memory fixed-window limiter for the single-instance deployment. */
export function checkRateLimit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSeconds: number } {
  const globalRate = globalThis as RateGlobal;
  if (!globalRate.__ebRateLimits) globalRate.__ebRateLimits = new Map();
  const now = Date.now();
  const recent = (globalRate.__ebRateLimits.get(key) ?? []).filter((stamp) => now - stamp < windowMs);
  if (recent.length >= limit) {
    globalRate.__ebRateLimits.set(key, recent);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
  }
  recent.push(now);
  globalRate.__ebRateLimits.set(key, recent);
  return { allowed: true, retryAfterSeconds: 0 };
}
