import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { newId } from './ids';
import { DomainError, utcNow } from './store';

export interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function mapToken(row: Record<string, any>): ApiTokenSummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? null,
    revokedAt: row.revoked_at ?? null,
  };
}

export function listApiTokens(db: DatabaseSync): ApiTokenSummary[] {
  const rows = db
    .prepare('SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY created_at DESC, id DESC')
    .all() as Record<string, any>[];
  return rows.map((row) => mapToken(row));
}

export function createApiToken(db: DatabaseSync, nameInput: string): { token: string; apiToken: ApiTokenSummary } {
  const name = nameInput.trim();
  if (!name) throw new DomainError('invalid_token_name', '请给这个 Token 起个名字，例如「DSH 快速捕获」', 400);
  if (name.length > 48) throw new DomainError('invalid_token_name', 'Token 名称最多 48 个字', 400);
  const active = db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL').get() as { n: number };
  if (Number(active.n) >= 20) throw new DomainError('token_limit', '有效 Token 最多 20 个，请先撤销不用的 Token', 400);
  const token = `eb_${randomBytes(32).toString('base64url')}`;
  const id = newId('tok');
  const now = utcNow();
  db.prepare(
    'INSERT INTO api_tokens(id, name, prefix, token_hash, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)',
  ).run(id, name, token.slice(0, 10), tokenHash(token), now);
  const row = db.prepare('SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens WHERE id = ?').get(id) as Record<string, any>;
  return { token, apiToken: mapToken(row) };
}

export function revokeApiToken(db: DatabaseSync, id: string): ApiTokenSummary | null {
  const row = db.prepare('SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens WHERE id = ?').get(id) as Record<string, any> | undefined;
  if (!row) return null;
  if (!row.revoked_at) {
    db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?').run(utcNow(), id);
    row.revoked_at = utcNow();
  }
  return mapToken(row);
}

export function verifyApiToken(db: DatabaseSync, token: string | null | undefined): { id: string; name: string } | null {
  if (!token || !/^eb_[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const row = db
    .prepare('SELECT id, name FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .get(tokenHash(token)) as { id: string; name: string } | undefined;
  if (!row) return null;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(utcNow(), row.id);
  return { id: row.id, name: row.name };
}
