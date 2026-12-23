import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'eb_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type LoginLimit = { failures: number[] };
type AuthGlobal = typeof globalThis & { __ebLoginLimits?: Map<string, LoginLimit> };

function sessionSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET is required in production');
  }
  return 'external-brain-development-session-secret';
}

export function hasProductionPasscodeConfig(): boolean {
  return Boolean(process.env.BRAIN_PASSCODE_HASH || process.env.BRAIN_PASSCODE);
}

/** Creates the hash stored in BRAIN_PASSCODE_HASH. Used by scripts/set-passcode.mjs too. */
export function hashPasscode(passcode: string, saltHex?: string): string {
  const salt = saltHex ?? Buffer.from(Array.from({ length: 16 }, () => Math.floor(Math.random() * 256))).toString('hex');
  const derived = scryptSync(passcode, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function safeEqualText(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function verifyPasscode(input: string): boolean {
  if (typeof input !== 'string' || !input) return false;
  const hash = process.env.BRAIN_PASSCODE_HASH;
  if (hash) {
    const parts = hash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    try {
      const derived = scryptSync(input, parts[1], 64, { N: 16384, r: 8, p: 1 }).toString('hex');
      return safeEqualText(derived, parts[2]);
    } catch {
      return false;
    }
  }
  if (process.env.BRAIN_PASSCODE) return safeEqualText(input, process.env.BRAIN_PASSCODE);
  if (process.env.NODE_ENV !== 'production') return safeEqualText(input, 'external-brain');
  return false;
}

export function usesDevelopmentDefaultPasscode(): boolean {
  return !process.env.BRAIN_PASSCODE_HASH && !process.env.BRAIN_PASSCODE && process.env.NODE_ENV !== 'production';
}

export function createSessionToken(nowMs: number = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ sub: 'owner', iat: nowMs, exp: nowMs + SESSION_TTL_MS }), 'utf8').toString('base64url');
  const signature = createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifySessionToken(token: string | undefined | null, nowMs: number = Date.now()): boolean {
  if (!token) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  let expected: string;
  try {
    expected = createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  } catch {
    return false;
  }
  if (!safeEqualText(signature, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string; exp?: number };
    return data.sub === 'owner' && typeof data.exp === 'number' && data.exp > nowMs;
  } catch {
    return false;
  }
}

export const SESSION_MAX_AGE_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSeconds?: number } {
  const globalAuth = globalThis as AuthGlobal;
  if (!globalAuth.__ebLoginLimits) globalAuth.__ebLoginLimits = new Map();
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const entry = globalAuth.__ebLoginLimits.get(key) ?? { failures: [] };
  entry.failures = entry.failures.filter((stamp) => now - stamp < windowMs);
  if (entry.failures.length >= 6) {
    globalAuth.__ebLoginLimits.set(key, entry);
    return { allowed: false, retryAfterSeconds: Math.ceil((entry.failures[0] + windowMs - now) / 1000) };
  }
  return { allowed: true };
}

export function recordLoginFailure(key: string): void {
  const globalAuth = globalThis as AuthGlobal;
  if (!globalAuth.__ebLoginLimits) globalAuth.__ebLoginLimits = new Map();
  const entry = globalAuth.__ebLoginLimits.get(key) ?? { failures: [] };
  entry.failures.push(Date.now());
  globalAuth.__ebLoginLimits.set(key, entry);
}

export function clearLoginFailures(key: string): void {
  const globalAuth = globalThis as AuthGlobal;
  globalAuth.__ebLoginLimits?.delete(key);
}
