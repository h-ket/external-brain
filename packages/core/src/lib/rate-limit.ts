import type { DatabaseSync } from 'node:sqlite';

/**
 * Fixed-window limiter persisted in SQLite so a Core restart cannot clear
 * brute-force or capture-flood protection. Totals survive process restarts;
 * timestamps are per bucket (the single owner only uses login/capture).
 */
export function checkRateLimit(
  db: DatabaseSync,
  key: string,
  limit: number,
  windowMs: number,
  nowMs: number = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const cutoff = nowMs - windowMs;
  db.prepare('DELETE FROM rate_limit_hits WHERE hit_at <= ?').run(cutoff);
  const recent = db
    .prepare('SELECT hit_at FROM rate_limit_hits WHERE bucket_key = ? AND hit_at > ? ORDER BY hit_at ASC')
    .all(key, cutoff) as Array<{ hit_at: number }>;
  if (recent.length >= limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((Number(recent[0].hit_at) + windowMs - nowMs) / 1000)),
    };
  }
  db.prepare('INSERT INTO rate_limit_hits(bucket_key, hit_at) VALUES (?, ?)').run(key, nowMs);
  return { allowed: true, retryAfterSeconds: 0 };
}
