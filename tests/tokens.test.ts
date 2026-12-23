import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@/lib/db';
import { createApiToken, listApiTokens, revokeApiToken, verifyApiToken } from '@/lib/tokens';
import type { DatabaseSync } from 'node:sqlite';

let db: DatabaseSync;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'external-brain-tokens-'));
  db = openDatabase(join(dir, 'tokens.db'));
});

afterEach(() => {
  try { db.close(); } catch { /* noop */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('personal API tokens', () => {
  it('returns the plaintext once, stores only a hash and verifies it', () => {
    const created = createApiToken(db, 'DSH 快速捕获');
    expect(created.token).toMatch(/^eb_[A-Za-z0-9_-]{40,}$/);
    expect(created.apiToken.prefix).toBe(created.token.slice(0, 10));
    expect(created.apiToken.name).toBe('DSH 快速捕获');
    expect(verifyApiToken(db, created.token)).toMatchObject({ id: created.apiToken.id, name: 'DSH 快速捕获' });
    const stored = db.prepare('SELECT token_hash, prefix FROM api_tokens WHERE id = ?').get(created.apiToken.id) as { token_hash: string; prefix: string };
    expect(stored.token_hash).not.toContain(created.token);
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/);
    const afterUse = listApiTokens(db).find((token) => token.id === created.apiToken.id);
    expect(afterUse?.lastUsedAt).toBeTruthy();
  });

  it('rejects bad/unknown/revoked tokens and revocation is immediate', () => {
    const first = createApiToken(db, 'first');
    const second = createApiToken(db, 'second');
    expect(verifyApiToken(db, 'not-a-token')).toBeNull();
    expect(verifyApiToken(db, `eb_${'a'.repeat(43)}`)).toBeNull();
    const revoked = revokeApiToken(db, first.apiToken.id);
    expect(revoked?.revokedAt).toBeTruthy();
    expect(verifyApiToken(db, first.token)).toBeNull();
    expect(verifyApiToken(db, second.token)).toMatchObject({ name: 'second' });
    expect(revokeApiToken(db, 'missing-id')).toBeNull();
    expect(listApiTokens(db).map((token) => token.name).sort()).toEqual(['first', 'second']);
  });

  it('validates names and active-token limits', () => {
    expect(() => createApiToken(db, '   ')).toThrow(/起个名字/);
    expect(() => createApiToken(db, 'x'.repeat(49))).toThrow(/最多 48/);
    for (let i = 0; i < 20; i += 1) createApiToken(db, `token-${i}`);
    expect(() => createApiToken(db, 'overflow')).toThrow(/最多 20 个/);
  });
});
