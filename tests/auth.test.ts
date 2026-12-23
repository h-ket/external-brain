import { afterEach, describe, expect, it } from 'vitest';
import {
  createSessionToken,
  hashPasscode,
  verifyPasscode,
  verifySessionToken,
} from '@/lib/auth';

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
});

describe('single-user authentication primitives', () => {
  it('verifies scrypt hashes and rejects wrong passcodes', () => {
    const hash = hashPasscode('correct horse battery staple');
    process.env.BRAIN_PASSCODE_HASH = hash;
    delete process.env.BRAIN_PASSCODE;
    expect(verifyPasscode('correct horse battery staple')).toBe(true);
    expect(verifyPasscode('wrong passcode')).toBe(false);
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain('correct horse');
  });

  it('does not fall back to the development default in production', () => {
    delete process.env.BRAIN_PASSCODE_HASH;
    delete process.env.BRAIN_PASSCODE;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(verifyPasscode('external-brain')).toBe(false);
  });

  it('signs sessions, rejects tampering and expiry', () => {
    process.env.SESSION_SECRET = 'unit-test-session-secret';
    const token = createSessionToken(1_000_000);
    expect(verifySessionToken(token, 1_000_100)).toBe(true);
    expect(verifySessionToken(`${token}x`, 1_000_100)).toBe(false);
    expect(verifySessionToken(token, 1_000_000 + 31 * 24 * 3600 * 1000)).toBe(false);
    expect(verifySessionToken('', 1_000_100)).toBe(false);
  });
});
