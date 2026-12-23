import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '@/lib/db';
import { restoreBackup, validateBackup } from '../scripts/restore.mjs';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SQLite backup restore', () => {
  it('validates a snapshot, restores it and keeps a rollback copy of the previous database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'external-brain-restore-'));
    dirs.push(dir);
    const source = join(dir, 'brain-20261223-120000.db');
    const created = openDatabase(source);
    created.prepare("INSERT INTO meta(key, value) VALUES ('restore_fixture', 'from-backup')").run();
    created.close();

    const target = join(dir, 'brain.db');
    const existing = openDatabase(target);
    existing.prepare("INSERT INTO meta(key, value) VALUES ('restore_fixture', 'from-current')").run();
    existing.close();

    expect(validateBackup(source)).toBe(true);
    const result = await restoreBackup({
      file: source,
      databasePath: target,
      backupsDir: join(dir, 'backups'),
      skipRunningCheck: true,
    });
    expect(result.integrity).toBe('ok');
    expect(result.rollbackDir && existsSync(join(result.rollbackDir, 'current.db'))).toBe(true);
    const restored = new DatabaseSync(target, { readOnly: true });
    expect((restored.prepare("SELECT value FROM meta WHERE key = 'restore_fixture'").get() as { value: string }).value).toBe('from-backup');
    restored.close();
    const rollback = new DatabaseSync(join(result.rollbackDir!, 'current.db'), { readOnly: true });
    expect((rollback.prepare("SELECT value FROM meta WHERE key = 'restore_fixture'").get() as { value: string }).value).toBe('from-current');
    rollback.close();
  });

  it('rejects malformed backup names and incomplete database files without touching the target', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'external-brain-restore-bad-'));
    dirs.push(dir);
    const badName = join(dir, 'latest.db');
    const source = join(dir, 'brain-20261223-120000.db');
    openDatabase(source).close();
    copyFileSync(source, badName);
    expect(() => validateBackup(badName)).toThrow(/文件名/);

    const target = join(dir, 'brain.db');
    const incomplete = new DatabaseSync(source, { readOnly: false });
    incomplete.exec('DROP TABLE cards');
    incomplete.close();
    await expect(restoreBackup({
      file: source,
      databasePath: target,
      backupsDir: join(dir, 'backups'),
      skipRunningCheck: true,
    })).rejects.toThrow(/缺少表/);
    expect(existsSync(target)).toBe(false);
  });
});
