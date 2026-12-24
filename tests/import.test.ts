import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '@/lib/db';
import { IMPORT_TABLES, importExportData, readExportFile } from '../scripts/import.mjs';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('JSON export import', () => {
  it('reads an export and restores its data into an empty database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'external-brain-import-'));
    dirs.push(dir);
    const sourcePath = join(dir, 'source.db');
    const source = openDatabase(sourcePath);
    source.prepare("INSERT INTO raw_items(id, content_text, captured_at, created_at) VALUES ('raw_1', '原文保留验证', '2026-12-23T10:00:00+08:00', '2026-12-23T10:00:00+08:00')").run();
    source.prepare("INSERT INTO cards(id, raw_id, version, created_at, updated_at) VALUES ('card_1', 'raw_1', 1, '2026-12-23T10:00:00+08:00', '2026-12-23T10:00:00+08:00')").run();
    source.close();

    const payload: Record<string, unknown> = {
      app: 'external-brain',
      version: '0.3.0',
      exportedAt: '2026-12-23T10:00:00.000Z',
      schemaVersion: 1,
    };
    const reader = new DatabaseSync(sourcePath, { readOnly: true });
    for (const table of IMPORT_TABLES) payload[table] = reader.prepare(`SELECT * FROM "${table}"`).all();
    reader.close();
    const exportFile = join(dir, 'brain-export.json');
    writeFileSync(exportFile, JSON.stringify(payload), 'utf8');
    const parsed = readExportFile(exportFile);

    const target = openDatabase(join(dir, 'target.db'));
    const counts = importExportData(target, parsed);
    expect(counts.raw_items).toBe(1);
    expect(counts.cards).toBe(1);
    expect((target.prepare("SELECT content_text FROM raw_items WHERE id = 'raw_1'").get() as { content_text: string }).content_text).toBe('原文保留验证');
    expect(() => importExportData(target, parsed)).toThrow(/非空/);
    target.close();
  });

  it('rejects invalid app markers, schema versions, missing tables and unknown columns', () => {
    const dir = mkdtempSync(join(tmpdir(), 'external-brain-import-bad-'));
    dirs.push(dir);
    const db = openDatabase(join(dir, 'target.db'));
    expect(() => importExportData(db, { app: 'other', schemaVersion: 1 })).toThrow(/schemaVersion/);
    const base: Record<string, unknown> = { app: 'external-brain', schemaVersion: 1 };
    for (const table of IMPORT_TABLES) base[table] = [];
    expect(() => importExportData(db, { ...base, cards: undefined })).toThrow(/cards/);
    expect(() => importExportData(db, { ...base, raw_items: [{ id: 'x', nope: 1 }] })).toThrow(/未知列/);
    db.close();
  });
});
