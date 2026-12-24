import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@/lib/db';
import { checkRateLimit } from '@/lib/rate-limit';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('persistent rate limiting', () => {
  it('keeps attempts across a database reopen and reports Retry-After', () => {
    const dir = mkdtempSync(join(tmpdir(), 'external-brain-rate-limit-'));
    dirs.push(dir);
    const file = join(dir, 'brain.db');
    const db = openDatabase(file);
    expect(checkRateLimit(db, 'login:owner', 2, 1000, 1000)).toMatchObject({ allowed: true });
    expect(checkRateLimit(db, 'login:owner', 2, 1000, 1200)).toMatchObject({ allowed: true });
    db.close();

    const reopened = openDatabase(file);
    const blocked = checkRateLimit(reopened, 'login:owner', 2, 1000, 1500);
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(checkRateLimit(reopened, 'capture:owner', 1, 1000, 1500)).toMatchObject({ allowed: true });
    expect(checkRateLimit(reopened, 'login:owner', 2, 1000, 2100)).toMatchObject({ allowed: true });
    reopened.close();
  });
});
