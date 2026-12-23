import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');
const configuredDb = process.env.DATABASE_PATH || './data/brain.db';
const dbPath = isAbsolute(configuredDb) ? configuredDb : resolve(projectRoot, configuredDb);
if (!existsSync(dbPath)) {
  console.log(`[backup] 尚无数据库，跳过：${dbPath}`);
  process.exit(0);
}
const backupDir = process.env.BACKUP_DIR
  ? (isAbsolute(process.env.BACKUP_DIR) ? process.env.BACKUP_DIR : resolve(projectRoot, process.env.BACKUP_DIR))
  : join(projectRoot, 'data', 'backups');
mkdirSync(backupDir, { recursive: true });

const now = new Date();
const dayStamp = now.toISOString().slice(0, 10).replaceAll('-', '');
const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\..+$/, '');
if (process.argv.includes('--daily')) {
  const existing = readdirSync(backupDir).filter((name) => name.startsWith(`brain-${dayStamp}-`) && name.endsWith('.db'));
  if (existing.length > 0) {
    console.log(`[backup] 今天已有备份，跳过：${existing[0]}`);
    process.exit(0);
  }
}
const destination = join(backupDir, `brain-${stamp}.db`);
if (existsSync(destination)) {
  console.log(`[backup] 目标已存在，跳过：${destination}`);
  process.exit(0);
}

const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
} finally {
  db.close();
}

// A backup that cannot be opened is not a backup. Verify before rotating old copies.
const snapshot = new DatabaseSync(destination, { readOnly: true });
try {
  const integrity = snapshot.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
  const fk = snapshot.prepare('PRAGMA foreign_key_check').all();
  if (integrity.length !== 1 || integrity[0] !== 'ok' || fk.length > 0) {
    throw new Error(`备份完整性校验失败（integrity=${integrity.join(',')} foreign_key_violations=${fk.length}）`);
  }
} catch (error) {
  snapshot.close();
  unlinkSync(destination);
  throw error;
}
snapshot.close();

const keep = Math.max(1, Number(process.env.BACKUP_KEEP || 7));
const backups = readdirSync(backupDir)
  .filter((name) => /^brain-\d{8}-\d{6}\.db$/.test(name))
  .map((name) => ({ name, mtime: statSync(join(backupDir, name)).mtimeMs, path: join(backupDir, name) }))
  .sort((a, b) => b.mtime - a.mtime);
for (const old of backups.slice(keep)) {
  unlinkSync(old.path);
}
const size = statSync(destination).size;
console.log(`[backup] 已生成一致性快照：${destination}（${size} 字节，保留最近 ${keep} 份）`);
