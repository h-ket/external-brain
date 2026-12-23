#!/usr/bin/env node
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const projectRoot = resolve(import.meta.dirname, '..');
const BACKUP_NAME = /^brain-\d{8}-\d{6}\.db$/;
const REQUIRED_TABLES = ['raw_items', 'cards', 'metadata_revisions', 'overlays', 'tasks', 'events', 'decisions', 'ai_runs', 'change_log'];

export function resolveFromProject(value, fallback) {
  const configured = value || fallback;
  return isAbsolute(configured) ? configured : resolve(projectRoot, configured);
}

function inspectDatabase(file, requireBackupName) {
  if (!existsSync(file)) throw new Error(`备份文件不存在：${file}`);
  if (!statSync(file).isFile()) throw new Error(`备份路径不是文件：${file}`);
  if (requireBackupName && !BACKUP_NAME.test(basename(file))) {
    throw new Error(`备份文件名必须符合 brain-YYYYMMDD-HHMMSS.db：${basename(file)}`);
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    if (integrity.length !== 1 || integrity[0] !== 'ok') {
      throw new Error(`数据库完整性校验失败：${integrity.join(', ') || 'unknown'}`);
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length > 0) throw new Error(`数据库外键校验失败：${fk.length} 项`);
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    const missing = REQUIRED_TABLES.filter((name) => !existing.has(name));
    if (missing.length) throw new Error(`不是完整的外置大脑备份，缺少表：${missing.join(', ')}`);
  } finally {
    db.close();
  }
}

export function validateBackup(file) {
  inspectDatabase(file, true);
  return true;
}

async function isCoreRunning(coreUrl, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(`${coreUrl.replace(/\/+$/, '')}/api/v1/health`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return false;
    const data = await response.json().catch(() => null);
    return data?.name === 'external-brain';
  } catch {
    return false;
  }
}

/**
 * Validate a snapshot, optionally protect the current database, then replace
 * the target database and remove stale SQLite WAL/SHM files.
 */
export async function restoreBackup({ file, databasePath, backupsDir, coreUrl, skipRunningCheck = false }) {
  const source = resolve(file);
  validateBackup(source);
  if (!skipRunningCheck && await isCoreRunning(coreUrl || 'http://127.0.0.1:4100')) {
    throw new Error('Core 服务仍在运行。请先停止 npm run open / npm start / Core 进程，再执行恢复。');
  }
  if (resolve(databasePath) === source) throw new Error('备份文件与目标数据库是同一个文件，无需恢复。');
  mkdirSync(dirname(databasePath), { recursive: true });

  let rollbackDir = null;
  if (existsSync(databasePath)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..+$/, '');
    rollbackDir = join(backupsDir, 'restore-rollbacks', stamp);
    mkdirSync(rollbackDir, { recursive: true });
    copyFileSync(databasePath, join(rollbackDir, 'current.db'));
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(databasePath + suffix)) copyFileSync(databasePath + suffix, join(rollbackDir, `current.db${suffix}`));
    }
  }

  const temp = `${databasePath}.restore-${process.pid}.tmp`;
  try {
    copyFileSync(source, temp);
    inspectDatabase(temp, false);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(databasePath + suffix)) rmSync(databasePath + suffix, { force: true });
    }
    copyFileSync(temp, databasePath);
    rmSync(temp, { force: true });
  } catch (error) {
    if (existsSync(temp)) rmSync(temp, { force: true });
    if (rollbackDir && existsSync(join(rollbackDir, 'current.db'))) {
      copyFileSync(join(rollbackDir, 'current.db'), databasePath);
      for (const suffix of ['-wal', '-shm']) {
        if (existsSync(join(rollbackDir, `current.db${suffix}`))) copyFileSync(join(rollbackDir, `current.db${suffix}`), databasePath + suffix);
      }
    }
    throw error;
  }
  inspectDatabase(databasePath, false);
  return { databasePath, source, rollbackDir, integrity: 'ok' };
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const file = getArg('--file') || args.find((arg) => !arg.startsWith('--'));
  if (!file || args.includes('--help') || args.includes('-h')) {
    console.error('用法：npm run db:restore -- --file data/backups/brain-YYYYMMDD-HHMMSS.db --yes');
    console.error('    恢复前请先停止 Core；已有数据库会自动保存到 BACKUP_DIR/restore-rollbacks/。');
    process.exit(file ? 0 : 1);
  }
  const source = resolveFromProject(file);
  const databasePath = resolveFromProject(getArg('--db') || process.env.DATABASE_PATH, './data/brain.db');
  const backupsDir = resolveFromProject(process.env.BACKUP_DIR, './data/backups');
  const coreUrl = getArg('--core-url') || process.env.CORE_URL || `http://127.0.0.1:${process.env.CORE_PORT || 4100}`;
  validateBackup(source);
  if (!args.includes('--yes')) {
    console.log(`将用备份覆盖数据库：${databasePath}`);
    console.log('请确认 Core 已停止；确认执行请追加 --yes。');
    process.exit(1);
  }
  const result = await restoreBackup({ file: source, databasePath, backupsDir, coreUrl });
  console.log(`[restore] 已恢复：${result.databasePath}`);
  if (result.rollbackDir) console.log(`[restore] 恢复前数据库副本：${result.rollbackDir}`);
  console.log('[restore] 完整性校验通过；请重新启动 Core / Web。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[restore] 失败：${error.message}`);
    process.exitCode = 1;
  });
}
