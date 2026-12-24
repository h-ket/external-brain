import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const SCHEMA_VERSION = 3;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_items (
  id TEXT PRIMARY KEY,
  content_text TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text' CHECK (content_type IN ('text','url')),
  source_url TEXT,
  source_channel TEXT NOT NULL DEFAULT 'web_paste',
  captured_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  raw_id TEXT NOT NULL UNIQUE REFERENCES raw_items(id) ON DELETE CASCADE,
  active_revision_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  trashed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS metadata_revisions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  provider TEXT NOT NULL,
  ai_run_id TEXT,
  applied_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(card_id, revision_no)
);

CREATE TABLE IF NOT EXISTS overlays (
  card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  field_overrides_json TEXT NOT NULL DEFAULT '{}',
  locked_fields_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  origin_revision_id TEXT,
  text TEXT NOT NULL,
  due_text TEXT,
  due_date TEXT,
  due_at TEXT,
  evidence TEXT,
  confidence REAL,
  done_at TEXT,
  removed_at TEXT,
  user_locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  origin_revision_id TEXT,
  title TEXT NOT NULL,
  start_text TEXT,
  start_at TEXT,
  end_text TEXT,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT,
  participants_json TEXT NOT NULL DEFAULT '[]',
  evidence TEXT,
  confidence REAL,
  removed_at TEXT,
  user_locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  revision_id TEXT,
  type TEXT NOT NULL,
  question TEXT NOT NULL,
  reason TEXT NOT NULL,
  options_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved','dismissed')),
  resolved_option_json TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_runs (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  raw_output TEXT,
  parsed_json TEXT,
  validation_ok INTEGER NOT NULL DEFAULT 0,
  error_kind TEXT,
  error_message TEXT,
  latency_ms INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL UNIQUE REFERENCES cards(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'generate',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TEXT NOT NULL,
  locked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS change_log (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT,
  undone_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_provider_settings (
  provider TEXT PRIMARY KEY CHECK (provider IN ('deepseek','opencode-go')),
  api_key_encrypted TEXT,
  api_key_hint TEXT,
  model TEXT NOT NULL,
  base_url TEXT NOT NULL,
  extra_headers_encrypted TEXT,
  extra_header_names_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limit_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket_key TEXT NOT NULL,
  hit_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_captured ON cards(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_cards_trashed ON cards(trashed_at);
CREATE INDEX IF NOT EXISTS idx_revisions_card ON metadata_revisions(card_id, revision_no);
CREATE INDEX IF NOT EXISTS idx_tasks_card ON tasks(card_id);
CREATE INDEX IF NOT EXISTS idx_events_card ON events(card_id);
CREATE INDEX IF NOT EXISTS idx_decisions_card ON decisions(card_id, status);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, run_after);
CREATE INDEX IF NOT EXISTS idx_ai_runs_card ON ai_runs(card_id, created_at);
CREATE INDEX IF NOT EXISTS idx_change_log_card ON change_log(card_id, created_at);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_key ON rate_limit_hits(bucket_key, hit_at);
`;

type GlobalWithDb = typeof globalThis & {
  __externalBrainDb?: DatabaseSync;
  __externalBrainDbPath?: string;
  __externalBrainSchemaVersion?: number;
};

export function resolveDbPath(): string {
  const configured = process.env.DATABASE_PATH || join('data', 'brain.db');
  if (configured === ':memory:') return configured;
  return isAbsolute(configured) ? configured : join(/* turbopackIgnore: true */ process.cwd(), configured);
}

export function initSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);
  db.prepare(
    "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run('schema_version', String(SCHEMA_VERSION));
}

export function openDatabase(pathOrMemory: string): DatabaseSync {
  if (pathOrMemory !== ':memory:') {
    mkdirSync(dirname(pathOrMemory), { recursive: true });
  }
  const db = new DatabaseSync(pathOrMemory);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (pathOrMemory !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
    } catch {
      // A read-only filesystem will fail later at first write with a useful error.
    }
  }
  initSchema(db);
  return db;
}

export function getDb(): DatabaseSync {
  const path = resolveDbPath();
  const globalDb = globalThis as GlobalWithDb;
  if (globalDb.__externalBrainDb && globalDb.__externalBrainDbPath === path) {
    // Dev hot reload can reuse a connection opened before a new migration was
    // added. Re-run idempotent schema initialization when code is newer than
    // the connection's schema marker, so existing data files gain new tables.
    if (globalDb.__externalBrainSchemaVersion !== SCHEMA_VERSION) {
      initSchema(globalDb.__externalBrainDb);
      globalDb.__externalBrainSchemaVersion = SCHEMA_VERSION;
    }
    return globalDb.__externalBrainDb;
  }
  if (globalDb.__externalBrainDb) {
    try {
      globalDb.__externalBrainDb.close();
    } catch {
      // Ignore a connection that was already closed.
    }
  }
  const db = openDatabase(path);
  globalDb.__externalBrainDb = db;
  globalDb.__externalBrainDbPath = path;
  globalDb.__externalBrainSchemaVersion = SCHEMA_VERSION;
  return db;
}

/** Test helper: closes and drops the cached connection so a fresh DB can be opened. */
export function resetDbForTests(): void {
  const globalDb = globalThis as GlobalWithDb;
  if (globalDb.__externalBrainDb) {
    try {
      globalDb.__externalBrainDb.close();
    } catch {
      // noop
    }
  }
  delete globalDb.__externalBrainDb;
  delete globalDb.__externalBrainDbPath;
  delete globalDb.__externalBrainSchemaVersion;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // noop
    }
    throw error;
  }
}

/** Convert node:sqlite's null-prototype rows to ordinary JSON-friendly objects. */
export function plain<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
