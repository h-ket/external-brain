#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const projectRoot = resolve(import.meta.dirname, '..');
export const IMPORT_TABLES = ['raw_items', 'cards', 'metadata_revisions', 'overlays', 'tasks', 'events', 'decisions', 'ai_runs', 'change_log'];

export function readExportFile(file) {
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`导出文件不存在：${file}`);
  let payload;
  try {
    payload = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('导出文件不是合法 JSON。');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('导出文件格式无效。');
  if (payload.app !== 'external-brain') throw new Error('不是 External Brain 导出文件。');
  if (payload.schemaVersion !== 1) throw new Error(`不支持的导出 schemaVersion：${String(payload.schemaVersion)}`);
  for (const table of IMPORT_TABLES) {
    if (!Array.isArray(payload[table])) throw new Error(`导出文件缺少表数组：${table}`);
    if (payload[table].some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error(`导出文件表 ${table} 含无效记录。`);
    }
  }
  return payload;
}

function tableInfo(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all();
}

function countRows(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n);
}

/** Import a read-only JSON export into an initialized, empty Core database. */
export function importExportData(db, payload) {
  if (!payload || payload.app !== 'external-brain' || payload.schemaVersion !== 1) {
    throw new Error('导出 payload 的 app / schemaVersion 无效。');
  }
  for (const table of IMPORT_TABLES) {
    const info = tableInfo(db, table);
    if (!info.length) throw new Error(`目标数据库缺少表：${table}`);
    if (countRows(db, table) > 0) throw new Error(`目标数据库表 ${table} 非空；导入只允许写入空数据库。`);
  }
  const counts = {};
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
  try {
    for (const table of IMPORT_TABLES) {
      const rows = payload[table];
      if (!Array.isArray(rows)) throw new Error(`导出文件缺少表数组：${table}`);
      const allowed = new Set(tableInfo(db, table).map((column) => column.name));
      const statementCache = new Map();
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`表 ${table} 含无效记录。`);
        const columns = Object.keys(row);
        const unknown = columns.filter((column) => !allowed.has(column));
        if (unknown.length) throw new Error(`表 ${table} 含未知列：${unknown.join(', ')}`);
        if (!columns.length) throw new Error(`表 ${table} 含空记录。`);
        const signature = columns.join('\u0000');
        let statement = statementCache.get(signature);
        if (!statement) {
          const quoted = columns.map((column) => `"${column}"`).join(', ');
          const placeholders = columns.map(() => '?').join(', ');
          statement = db.prepare(`INSERT INTO "${table}" (${quoted}) VALUES (${placeholders})`);
          statementCache.set(signature, statement);
        }
        statement.run(...columns.map((column) => row[column]));
      }
      counts[table] = rows.length;
    }
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error(`导入后外键校验失败：${violations.length} 项`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
  if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error(`导入后数据库完整性校验失败：${integrity.join(', ')}`);
  return counts;
}

function resolveFromProject(value, fallback) {
  const configured = value || fallback;
  return isAbsolute(configured) ? configured : resolve(projectRoot, configured);
}

async function coreIsRunning(coreUrl) {
  try {
    const response = await fetch(`${coreUrl.replace(/\/+$/, '')}/api/v1/health`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return false;
    return (await response.json().catch(() => null))?.name === 'external-brain';
  } catch {
    return false;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const file = getArg('--file') || args.find((arg) => !arg.startsWith('--'));
  if (!file || args.includes('--help') || args.includes('-h')) {
    console.error('用法：npm run db:import -- --file <export.json> --db <空数据库路径> --yes');
    console.error('JSON 导出不含 Token、模型 Key 或设置；导入前请停止 Core，并配置新的访问口令与模型设置。');
    process.exit(file ? 0 : 1);
  }
  const source = resolveFromProject(file);
  const databasePath = resolveFromProject(getArg('--db') || process.env.DATABASE_PATH, './data/brain.db');
  const coreUrl = getArg('--core-url') || process.env.CORE_URL || `http://127.0.0.1:${process.env.CORE_PORT || 4100}`;
  readExportFile(source);
  if (await coreIsRunning(coreUrl)) throw new Error('Core 服务仍在运行。请先停止 Core 再导入。');
  if (!args.includes('--yes')) {
    console.log(`将把 JSON 导出导入空数据库：${databasePath}`);
    console.log('请确认 Core 已停止且目标是空数据库；确认执行请追加 --yes。');
    process.exit(1);
  }
  const existed = existsSync(databasePath);
  let openDatabase;
  try {
    ({ openDatabase } = createRequire(import.meta.url)('../packages/core/dist/lib/db.js'));
  } catch {
    throw new Error('尚未构建 Core；请先运行 npm run build:core（导入脚本复用 Core 的 schema 初始化）。');
  }
  const db = openDatabase(databasePath);
  try {
    const payload = readExportFile(source);
    const counts = importExportData(db, payload);
    console.log(`[import] 已导入 ${Object.values(counts).reduce((sum, value) => sum + value, 0)} 行记录到 ${databasePath}`);
    console.log('[import] Token、模型 Key / 设置与任务队列不在 JSON 导出中；请重新登录并配置模型后继续使用。');
  } catch (error) {
    db.close();
    if (!existed) {
      for (const suffix of ['', '-wal', '-shm']) rmSync(databasePath + suffix, { force: true });
    }
    throw error;
  }
  db.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[import] 失败：${error.message}`);
    process.exitCode = 1;
  });
}
