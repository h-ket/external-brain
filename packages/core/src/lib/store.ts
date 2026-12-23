import type { DatabaseSync } from 'node:sqlite';
import { getDb, plain, withTransaction } from './db';
import { newId } from './ids';
import { DEFAULT_TIMEZONE, currentNow, isValidDateKey, normalizeDateTimeInput } from './time';
import type {
  AiDecision,
  AiEvent,
  AiTask,
  CardDetail,
  CardEditInput,
  CardState,
  DecisionOption,
  DecisionRecord,
  DecisionType,
  EditableEventInput,
  EditableTaskInput,
  EventRecord,
  FeedCard,
  FeedEvent,
  FeedTask,
  MetadataField,
  OrganizePayload,
  RawItem,
  RevisionInfo,
  SoftLabel,
  TaskRecord,
} from './types';

export class DomainError extends Error {
  status: number;
  code: string;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
  }
}

export function appTimezone(): string {
  return process.env.APP_TIMEZONE || DEFAULT_TIMEZONE;
}

export function utcNow(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function oneLine(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function rawFallbackTitle(raw: string): string {
  const withoutUrls = /^https?:\/\/\S+$/i.test(raw.trim()) ? raw.trim().replace(/^https?:\/\//, '') : raw;
  return oneLine(withoutUrls.split(/[。.!！？?\n]/)[0] || withoutUrls, 32) || '未命名记录';
}

function mapTask(row: Record<string, any>): TaskRecord {
  return {
    id: row.id,
    cardId: row.card_id,
    originRevisionId: row.origin_revision_id ?? null,
    text: row.text,
    dueText: row.due_text ?? null,
    dueDate: row.due_date ?? null,
    dueAt: row.due_at ?? null,
    evidence: row.evidence ?? null,
    confidence: row.confidence ?? null,
    doneAt: row.done_at ?? null,
    removedAt: row.removed_at ?? null,
    userLocked: Boolean(row.user_locked),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvent(row: Record<string, any>): EventRecord {
  return {
    id: row.id,
    cardId: row.card_id,
    originRevisionId: row.origin_revision_id ?? null,
    title: row.title,
    startText: row.start_text ?? null,
    startAt: row.start_at ?? null,
    endText: row.end_text ?? null,
    endAt: row.end_at ?? null,
    allDay: Boolean(row.all_day),
    location: row.location ?? null,
    participants: parseJson<string[]>(row.participants_json, []),
    evidence: row.evidence ?? null,
    confidence: row.confidence ?? null,
    removedAt: row.removed_at ?? null,
    userLocked: Boolean(row.user_locked),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDecision(row: Record<string, any>): DecisionRecord {
  return {
    id: row.id,
    cardId: row.card_id,
    revisionId: row.revision_id ?? null,
    type: row.type as DecisionType,
    question: row.question,
    reason: row.reason,
    options: parseJson<DecisionOption[]>(row.options_json, []),
    status: row.status,
    resolvedOption: parseJson<DecisionRecord['resolvedOption']>(row.resolved_option_json, null),
    resolvedAt: row.resolved_at ?? null,
    createdAt: row.created_at,
  };
}

function mapRaw(row: Record<string, any>): RawItem {
  return {
    id: row.id,
    text: row.content_text,
    contentType: row.content_type,
    sourceUrl: row.source_url ?? null,
    sourceChannel: row.source_channel,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
  };
}

export function getCardRow(db: DatabaseSync, cardId: string): Record<string, any> {
  const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as Record<string, any> | undefined;
  if (!row) throw new DomainError('not_found', '卡片不存在', 404);
  return plain<Record<string, any>>(row);
}

export function getRawForCard(db: DatabaseSync, cardId: string): RawItem {
  const row = db
    .prepare('SELECT r.* FROM raw_items r JOIN cards c ON c.raw_id = r.id WHERE c.id = ?')
    .get(cardId) as Record<string, any> | undefined;
  if (!row) throw new DomainError('not_found', '原文不存在', 404);
  return mapRaw(plain<Record<string, any>>(row));
}

export function getTaskRows(db: DatabaseSync, cardId: string, includeRemoved = false): TaskRecord[] {
  const rows = db
    .prepare(`SELECT * FROM tasks WHERE card_id = ? ${includeRemoved ? '' : 'AND removed_at IS NULL'} ORDER BY created_at ASC, id ASC`)
    .all(cardId) as Record<string, any>[];
  return rows.map((row) => mapTask(plain<Record<string, any>>(row)));
}

export function getEventRows(db: DatabaseSync, cardId: string, includeRemoved = false): EventRecord[] {
  const rows = db
    .prepare(`SELECT * FROM events WHERE card_id = ? ${includeRemoved ? '' : 'AND removed_at IS NULL'} ORDER BY created_at ASC, id ASC`)
    .all(cardId) as Record<string, any>[];
  return rows.map((row) => mapEvent(plain<Record<string, any>>(row)));
}

export function getDecisionRows(db: DatabaseSync, cardId: string): DecisionRecord[] {
  const rows = db.prepare('SELECT * FROM decisions WHERE card_id = ? ORDER BY created_at DESC, id DESC').all(cardId) as Record<string, any>[];
  return rows.map((row) => mapDecision(plain<Record<string, any>>(row)));
}

export function getPendingDecision(db: DatabaseSync, cardId: string): DecisionRecord | null {
  const row = db
    .prepare("SELECT * FROM decisions WHERE card_id = ? AND status = 'pending' ORDER BY created_at DESC, id DESC LIMIT 1")
    .get(cardId) as Record<string, any> | undefined;
  return row ? mapDecision(plain<Record<string, any>>(row)) : null;
}

export function getActiveRevisionRow(db: DatabaseSync, cardId: string): Record<string, any> | null {
  const row = db
    .prepare(
      'SELECT r.* FROM metadata_revisions r JOIN cards c ON c.active_revision_id = r.id WHERE c.id = ?',
    )
    .get(cardId) as Record<string, any> | undefined;
  return row ? plain<Record<string, any>>(row) : null;
}

function getOverlayRow(db: DatabaseSync, cardId: string): Record<string, any> | null {
  const row = db.prepare('SELECT * FROM overlays WHERE card_id = ?').get(cardId) as Record<string, any> | undefined;
  return row ? plain<Record<string, any>>(row) : null;
}

function getJobRow(db: DatabaseSync, cardId: string): Record<string, any> | null {
  const row = db.prepare('SELECT * FROM jobs WHERE card_id = ?').get(cardId) as Record<string, any> | undefined;
  return row ? plain<Record<string, any>>(row) : null;
}

function mapRevision(row: Record<string, any>, activeId: string | null): RevisionInfo {
  return {
    id: row.id,
    revisionNo: row.revision_no,
    provider: row.provider,
    promptVersion: row.prompt_version,
    schemaVersion: row.schema_version,
    appliedAt: row.applied_at ?? null,
    createdAt: row.created_at,
    active: row.id === activeId,
  };
}

interface EffectiveMetadata {
  title: string;
  summary: string;
  softLabel: SoftLabel;
  tags: string[];
  keyPoints: string[];
  lockedFields: MetadataField[];
  base: { title: string; summary: string; soft_label: SoftLabel; tags: string[]; key_points: string[] } | null;
  basePayload: OrganizePayload | null;
}

function computeEffective(db: DatabaseSync, cardRow: Record<string, any>, raw: RawItem): EffectiveMetadata {
  const revision = getActiveRevisionRow(db, cardRow.id);
  const basePayload = revision ? parseJson<OrganizePayload>(revision.payload_json, null as unknown as OrganizePayload) : null;
  const overlay = getOverlayRow(db, cardRow.id);
  const overrides = parseJson<Record<string, unknown>>(overlay?.field_overrides_json, {});
  const lockedFields = parseJson<MetadataField[]>(overlay?.locked_fields_json, []);
  const has = (field: MetadataField) => lockedFields.includes(field) && Object.prototype.hasOwnProperty.call(overrides, field);
  const base = basePayload
    ? {
        title: basePayload.title,
        summary: basePayload.summary,
        soft_label: basePayload.soft_label,
        tags: basePayload.tags,
        key_points: basePayload.key_points,
      }
    : null;
  const fallbackSummary = oneLine(raw.text, 100);
  return {
    title: has('title') ? String(overrides.title) : (basePayload?.title ?? rawFallbackTitle(raw.text)),
    summary: has('summary') ? String(overrides.summary) : (basePayload?.summary ?? fallbackSummary),
    softLabel: basePayload?.soft_label ?? 'unknown',
    tags: has('tags') ? (overrides.tags as string[]) : (basePayload?.tags ?? []),
    keyPoints: has('key_points') ? (overrides.key_points as string[]) : (basePayload?.key_points ?? []),
    lockedFields: lockedFields.filter((field) => ['title', 'summary', 'tags', 'key_points'].includes(field)),
    base,
    basePayload,
  };
}

export function projectCard(db: DatabaseSync, cardId: string): FeedCard {
  const card = getCardRow(db, cardId);
  const raw = getRawForCard(db, cardId);
  const meta = computeEffective(db, card, raw);
  const revision = getActiveRevisionRow(db, cardId);
  const pending = getPendingDecision(db, cardId);
  const job = getJobRow(db, cardId);
  let state: CardState;
  let errorMessage: string | null = null;
  if (card.trashed_at) state = 'trashed';
  else if (!revision) {
    if (job?.status === 'failed') {
      state = 'failed';
      errorMessage = job.last_error || '整理失败，原文已保留';
    } else state = 'generating';
  } else state = pending ? 'needs_decision' : 'organized';

  const tasks: FeedTask[] = getTaskRows(db, cardId).map((task) => ({
    id: task.id,
    text: task.text,
    done: Boolean(task.doneAt),
    dueAt: task.dueAt,
    dueDate: task.dueDate,
    dueText: task.dueText,
  }));
  const events: FeedEvent[] = getEventRows(db, cardId).map((event) => ({
    id: event.id,
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    allDay: event.allDay,
    location: event.location,
  }));

  return {
    id: card.id,
    rawId: card.raw_id,
    state,
    title: meta.title,
    summary: meta.summary,
    softLabel: meta.softLabel,
    tags: meta.tags,
    keyPoints: meta.keyPoints,
    lockedFields: meta.lockedFields,
    tasks,
    events,
    decision: pending,
    rawText: raw.text,
    rawPreview: oneLine(raw.text, 120),
    sourceUrl: raw.sourceUrl,
    sourceChannel: raw.sourceChannel,
    capturedAt: raw.capturedAt,
    updatedAt: card.updated_at,
    version: card.version,
    provider: revision?.provider ?? null,
    errorMessage,
  };
}

export function getCardDetail(db: DatabaseSync, cardId: string): CardDetail {
  const base = projectCard(db, cardId);
  const card = getCardRow(db, cardId);
  const raw = getRawForCard(db, cardId);
  const meta = computeEffective(db, card, raw);
  const revisionRows = db
    .prepare('SELECT * FROM metadata_revisions WHERE card_id = ? ORDER BY revision_no DESC')
    .all(cardId) as Record<string, any>[];
  const revisions = revisionRows.map((row) => mapRevision(plain<Record<string, any>>(row), card.active_revision_id));
  const active = revisions.find((item) => item.active) ?? (meta.basePayload ? revisions.find((item) => item.appliedAt) ?? null : null);
  const evidenceByTask: CardDetail['evidenceByTask'] = {};
  for (const task of getTaskRows(db, cardId, true)) {
    evidenceByTask[task.id] = { evidence: task.evidence, confidence: task.confidence };
  }
  const evidenceByEvent: CardDetail['evidenceByEvent'] = {};
  for (const event of getEventRows(db, cardId, true)) {
    evidenceByEvent[event.id] = { evidence: event.evidence, confidence: event.confidence };
  }
  return {
    ...base,
    raw,
    base: meta.base,
    revision: active,
    revisions,
    evidenceByTask,
    evidenceByEvent,
    trashedAt: card.trashed_at,
  };
}

interface Snapshot {
  card: { active_revision_id: string | null; trashed_at: string | null };
  overlay: Record<string, any> | null;
  tasks: Record<string, any>[];
  events: Record<string, any>[];
  decisions: Record<string, any>[];
}

function snapshotCard(db: DatabaseSync, cardId: string): Snapshot {
  const card = getCardRow(db, cardId);
  const overlay = getOverlayRow(db, cardId);
  const tasks = (db.prepare('SELECT * FROM tasks WHERE card_id = ? ORDER BY id').all(cardId) as Record<string, any>[]).map(
    (row) => plain<Record<string, any>>(row),
  );
  const events = (db.prepare('SELECT * FROM events WHERE card_id = ? ORDER BY id').all(cardId) as Record<string, any>[]).map(
    (row) => plain<Record<string, any>>(row),
  );
  const decisions = (db.prepare('SELECT * FROM decisions WHERE card_id = ? ORDER BY id').all(cardId) as Record<string, any>[]).map(
    (row) => plain<Record<string, any>>(row),
  );
  return {
    card: { active_revision_id: card.active_revision_id ?? null, trashed_at: card.trashed_at ?? null },
    overlay,
    tasks,
    events,
    decisions,
  };
}

function restoreSnapshot(db: DatabaseSync, cardId: string, snap: Snapshot): void {
  db.prepare('DELETE FROM overlays WHERE card_id = ?').run(cardId);
  db.prepare('DELETE FROM tasks WHERE card_id = ?').run(cardId);
  db.prepare('DELETE FROM events WHERE card_id = ?').run(cardId);
  db.prepare('DELETE FROM decisions WHERE card_id = ?').run(cardId);

  if (snap.overlay) {
    const o = snap.overlay;
    db.prepare(
      'INSERT INTO overlays(card_id, field_overrides_json, locked_fields_json, updated_at) VALUES (?, ?, ?, ?)',
    ).run(cardId, o.field_overrides_json ?? '{}', o.locked_fields_json ?? '[]', o.updated_at ?? utcNow());
  }
  for (const t of snap.tasks) {
    db.prepare(
      `INSERT INTO tasks(id, card_id, origin_revision_id, text, due_text, due_date, due_at, evidence, confidence,
        done_at, removed_at, user_locked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      t.id, cardId, t.origin_revision_id ?? null, t.text, t.due_text ?? null, t.due_date ?? null, t.due_at ?? null,
      t.evidence ?? null, t.confidence ?? null, t.done_at ?? null, t.removed_at ?? null, t.user_locked ?? 0,
      t.created_at, t.updated_at,
    );
  }
  for (const e of snap.events) {
    db.prepare(
      `INSERT INTO events(id, card_id, origin_revision_id, title, start_text, start_at, end_text, end_at, all_day,
        location, participants_json, evidence, confidence, removed_at, user_locked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      e.id, cardId, e.origin_revision_id ?? null, e.title, e.start_text ?? null, e.start_at ?? null, e.end_text ?? null,
      e.end_at ?? null, e.all_day ?? 0, e.location ?? null, e.participants_json ?? '[]', e.evidence ?? null,
      e.confidence ?? null, e.removed_at ?? null, e.user_locked ?? 0, e.created_at, e.updated_at,
    );
  }
  for (const d of snap.decisions) {
    db.prepare(
      `INSERT INTO decisions(id, card_id, revision_id, type, question, reason, options_json, status, resolved_option_json,
        resolved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      d.id, cardId, d.revision_id ?? null, d.type, d.question, d.reason, d.options_json, d.status,
      d.resolved_option_json ?? null, d.resolved_at ?? null, d.created_at,
    );
  }
  db.prepare('UPDATE cards SET active_revision_id = ?, trashed_at = ?, version = version + 1, updated_at = ? WHERE id = ?').run(
    snap.card.active_revision_id,
    snap.card.trashed_at,
    utcNow(),
    cardId,
  );
}

function recordChange(db: DatabaseSync, cardId: string, kind: string, label: string, before: Snapshot, after?: Snapshot): string {
  const id = newId('chg');
  db.prepare(
    'INSERT INTO change_log(id, card_id, kind, label, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, cardId, kind, label, JSON.stringify(before), after ? JSON.stringify(after) : null, utcNow());
  return id;
}

export interface CaptureResult {
  cardId: string;
  rawId: string;
  state: CardState;
}

export function captureRawItem(input: { text?: unknown; sourceChannel?: unknown }): CaptureResult {
  if (typeof input.text !== 'string' || input.text.trim().length === 0) {
    throw new DomainError('invalid_text', '请先写点或粘贴点内容', 400);
  }
  if (input.text.length > 20000) {
    throw new DomainError('too_long', '原文最多 20000 字，请分批保存', 400);
  }
  const text = input.text;
  const trimmed = text.trim();
  const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
  const rawId = newId('raw');
  const cardId = newId('card');
  const now = utcNow();
  const db = getDb();
  let sourceChannel = 'web_paste';
  if (typeof input.sourceChannel === 'string' && /^[a-z0-9_]{1,32}$/.test(input.sourceChannel)) {
    sourceChannel = input.sourceChannel;
  }
  withTransaction(db, () => {
    db.prepare(
      'INSERT INTO raw_items(id, content_text, content_type, source_url, source_channel, captured_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(rawId, text, isUrl ? 'url' : 'text', isUrl ? trimmed : null, sourceChannel, now, now);
    db.prepare(
      'INSERT INTO cards(id, raw_id, active_revision_id, version, created_at, updated_at) VALUES (?, ?, NULL, 1, ?, ?)',
    ).run(cardId, rawId, now, now);
    db.prepare("INSERT INTO overlays(card_id, field_overrides_json, locked_fields_json, updated_at) VALUES (?, '{}', '[]', ?)").run(cardId, now);
    db.prepare(
      "INSERT INTO jobs(id, card_id, kind, status, attempts, max_attempts, run_after, created_at, updated_at) VALUES (?, ?, 'generate', 'queued', 0, 3, ?, ?, ?)",
    ).run(newId('job'), cardId, now, now, now);
  });
  return { cardId, rawId, state: 'generating' };
}

function encodeCursor(card: { created_at: string; id: string }): string {
  return Buffer.from(JSON.stringify([card.created_at, card.id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | null | undefined): [string, string] | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 2) return [String(parsed[0]), String(parsed[1])];
  } catch {
    // fall through
  }
  throw new DomainError('bad_cursor', '分页位置无效，请刷新重试', 400);
}

export interface FeedResult {
  cards: FeedCard[];
  nextCursor: string | null;
}

export function listFeed(db: DatabaseSync, options: { limit?: number; cursor?: string | null } = {}): FeedResult {
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 30)));
  const cursor = decodeCursor(options.cursor);
  const rows = cursor
    ? (db
        .prepare(
          `SELECT c.id, c.created_at FROM cards c WHERE c.trashed_at IS NULL
           AND (c.created_at < ? OR (c.created_at = ? AND c.id < ?))
           ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
        )
        .all(cursor[0], cursor[0], cursor[1], limit + 1) as Record<string, any>[])
    : (db
        .prepare('SELECT c.id, c.created_at FROM cards c WHERE c.trashed_at IS NULL ORDER BY c.created_at DESC, c.id DESC LIMIT ?')
        .all(limit + 1) as Record<string, any>[]);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).map((row) => plain<Record<string, any>>(row));
  return {
    cards: page.map((row) => projectCard(db, row.id)),
    nextCursor: hasMore && page.length ? encodeCursor(page[page.length - 1] as { created_at: string; id: string }) : null,
  };
}

export function listTrash(db: DatabaseSync): FeedCard[] {
  const rows = db
    .prepare('SELECT id FROM cards WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, id DESC LIMIT 200')
    .all() as Record<string, any>[];
  return rows.map((row) => projectCard(db, row.id));
}

// ---------------------------------------------------------------------------
// AI output persistence / provider runs
// ---------------------------------------------------------------------------

function normalizedComparable(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function findDuplicate(db: DatabaseSync, cardId: string, raw: RawItem, nowIso: string): { title: string } | null {
  const rows = db
    .prepare(
      `SELECT c.id, c.created_at, r.content_text, r.content_type, r.source_url
       FROM cards c JOIN raw_items r ON r.id = c.raw_id
       WHERE c.id != ? AND c.trashed_at IS NULL AND c.active_revision_id IS NOT NULL`,
    )
    .all(cardId) as Record<string, any>[];
  const mine = normalizedComparable(raw.text);
  const nowMs = new Date(nowIso).getTime();
  for (const row of rows) {
    const sameUrl = raw.contentType === 'url' && raw.sourceUrl && row.source_url === raw.sourceUrl;
    const sameText = mine.length >= 4 && normalizedComparable(row.content_text) === mine;
    const recent = Math.abs(nowMs - new Date(row.created_at).getTime()) <= 7 * 86400000;
    if (recent && (sameUrl || sameText)) {
      return { title: rawFallbackTitle(row.content_text) };
    }
  }
  return null;
}

function findConflict(
  db: DatabaseSync,
  cardId: string,
  events: AiEvent[],
): { title: string } | null {
  if (!events.length) return null;
  const rows = db
    .prepare(
      `SELECT e.start_at, e.end_at, e.title, e.card_id, r.content_text
       FROM events e JOIN cards c ON c.id = e.card_id JOIN raw_items r ON r.id = c.raw_id
       WHERE e.card_id != ? AND e.removed_at IS NULL AND c.trashed_at IS NULL AND e.start_at IS NOT NULL`,
    )
    .all(cardId) as Record<string, any>[];
  for (const incoming of events) {
    if (!incoming.start_at) continue;
    const aStart = new Date(incoming.start_at).getTime();
    const aEnd = incoming.end_at ? new Date(incoming.end_at).getTime() : aStart;
    for (const existing of rows) {
      const bStart = new Date(existing.start_at).getTime();
      const bEnd = existing.end_at ? new Date(existing.end_at).getTime() : bStart;
      let overlap = false;
      if (aEnd > aStart && bEnd > bStart) overlap = aStart < bEnd && bStart < aEnd;
      else if (aEnd > aStart) overlap = aStart <= bStart && bStart < aEnd;
      else if (bEnd > bStart) overlap = bStart <= aStart && aStart < bEnd;
      else overlap = aStart === bStart;
      if (overlap) return { title: rawFallbackTitle(existing.content_text) };
    }
  }
  return null;
}

function insertAiTasksAndEvents(
  db: DatabaseSync,
  cardId: string,
  revisionId: string,
  tasks: AiTask[],
  events: AiEvent[],
  now: string,
  userLocked: boolean,
): void {
  const insertTask = db.prepare(
    `INSERT INTO tasks(id, card_id, origin_revision_id, text, due_text, due_date, due_at, evidence, confidence,
      done_at, removed_at, user_locked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
  );
  for (const task of tasks) {
    insertTask.run(
      newId('task'), cardId, revisionId, task.text.slice(0, 80), task.due_text?.slice(0, 40) ?? null,
      task.due_at ? null : task.due_date ?? null, task.due_at ?? null, task.evidence?.slice(0, 160) ?? null,
      task.confidence ?? null, userLocked ? 1 : 0, now, now,
    );
  }
  const insertEvent = db.prepare(
    `INSERT INTO events(id, card_id, origin_revision_id, title, start_text, start_at, end_text, end_at, all_day,
      location, participants_json, evidence, confidence, removed_at, user_locked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  );
  for (const event of events) {
    insertEvent.run(
      newId('evt'), cardId, revisionId, event.title.slice(0, 60), event.start_text?.slice(0, 60) ?? null,
      event.start_at ?? null, event.end_text?.slice(0, 60) ?? null, event.end_at ?? null, event.all_day ? 1 : 0,
      event.location?.slice(0, 80) ?? null, JSON.stringify(event.participants ?? []), event.evidence?.slice(0, 160) ?? null,
      event.confidence ?? null, userLocked ? 1 : 0, now, now,
    );
  }
}

function chooseDecision(
  db: DatabaseSync,
  cardId: string,
  raw: RawItem,
  payload: OrganizePayload,
  now: string,
): AiDecision | null {
  if (payload.decision) return payload.decision;
  const duplicate = findDuplicate(db, cardId, raw, now);
  if (duplicate) {
    return {
      type: 'duplicate',
      question: '这可能和之前记过的一条重复，要怎么处理？',
      reason: `原文与已有卡片「${duplicate.title}」相同或指向同一链接`,
      options: [
        { label: '两条都保留', value: 'keep_both' },
        { label: '保留为普通卡片，不再提醒', value: 'ignore' },
      ],
    };
  }
  const conflict = findConflict(db, cardId, payload.events);
  if (conflict) {
    return {
      type: 'conflict',
      question: '这个时间与已有安排重叠，要怎么处理？',
      reason: `与「${conflict.title}」的日程时间重叠`,
      options: [
        { label: '两条都保留', value: 'keep_both' },
        { label: '不采用这个新日程', value: 'ignore' },
      ],
    };
  }
  return null;
}

export function applyGeneratedMetadata(
  db: DatabaseSync,
  cardId: string,
  payload: OrganizePayload,
  meta: { provider: string; promptVersion: string; schemaVersion: string; aiRunId: string | null },
): string {
  const card = getCardRow(db, cardId);
  const raw = getRawForCard(db, cardId);
  const now = utcNow();
  return withTransaction(db, () => {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(revision_no), 0) AS max_no FROM metadata_revisions WHERE card_id = ?')
      .get(cardId) as { max_no: number };
    const revisionNo = Number(maxRow.max_no) + 1;
    const revisionId = newId('rev');
    const finalDecision = chooseDecision(db, cardId, raw, payload, now);
    db.prepare(
      `INSERT INTO metadata_revisions(id, card_id, revision_no, payload_json, schema_version, prompt_version, provider, ai_run_id, applied_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(revisionId, cardId, revisionNo, JSON.stringify(payload), meta.schemaVersion, meta.promptVersion, meta.provider, meta.aiRunId, now, now);
    db.prepare('UPDATE cards SET active_revision_id = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(revisionId, now, cardId);
    insertAiTasksAndEvents(db, cardId, revisionId, payload.tasks, payload.events, now, false);
    if (finalDecision) {
      db.prepare(
        `INSERT INTO decisions(id, card_id, revision_id, type, question, reason, options_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      ).run(newId('dec'), cardId, revisionId, finalDecision.type, finalDecision.question, finalDecision.reason, JSON.stringify(finalDecision.options), now);
    }
    db.prepare("UPDATE jobs SET status = 'done', last_error = NULL, locked_at = NULL, updated_at = ? WHERE card_id = ?").run(now, cardId);
    return revisionId;
  });
}

export function recordAiRun(
  db: DatabaseSync,
  input: {
    cardId: string;
    provider: string;
    model: string;
    promptVersion: string;
    schemaVersion: string;
    rawOutput?: string | null;
    parsedJson?: string | null;
    validationOk: boolean;
    errorKind?: string | null;
    errorMessage?: string | null;
    latencyMs?: number | null;
  },
): string {
  const id = newId('run');
  db.prepare(
    `INSERT INTO ai_runs(id, card_id, provider, model, prompt_version, schema_version, raw_output, parsed_json,
      validation_ok, error_kind, error_message, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, input.cardId, input.provider, input.model, input.promptVersion, input.schemaVersion, input.rawOutput ?? null,
    input.parsedJson ?? null, input.validationOk ? 1 : 0, input.errorKind ?? null, (input.errorMessage ?? '').slice(0, 500) || null,
    input.latencyMs ?? null, utcNow(),
  );
  return id;
}

// ---------------------------------------------------------------------------
// User edits, actions, decisions, trash, undo
// ---------------------------------------------------------------------------

function strictMetadataFields(input: CardEditInput): {
  title: string;
  summary: string;
  tags: string[];
  keyPoints: string[];
} {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const summary = typeof input.summary === 'string' ? input.summary.trim() : '';
  if (!title) throw new DomainError('invalid_title', '标题不能为空', 400);
  if (title.length > 32) throw new DomainError('invalid_title', '标题最多 32 字', 400);
  if (!summary) throw new DomainError('invalid_summary', '摘要不能为空', 400);
  if (summary.length > 100) throw new DomainError('invalid_summary', '摘要最多 100 字', 400);
  const tags = Array.from(new Set((Array.isArray(input.tags) ? input.tags : []).map((tag) => String(tag).trim()).filter(Boolean)));
  if (tags.length > 4) throw new DomainError('invalid_tags', '标签最多 4 个', 400);
  if (tags.some((tag) => tag.length > 12)) throw new DomainError('invalid_tags', '每个标签最多 12 字', 400);
  const keyPoints = (Array.isArray(input.keyPoints) ? input.keyPoints : []).map((point) => String(point).trim()).filter(Boolean);
  if (keyPoints.length > 3) throw new DomainError('invalid_key_points', '关键点最多 3 条', 400);
  if (keyPoints.some((point) => point.length > 80)) throw new DomainError('invalid_key_points', '每条关键点最多 80 字', 400);
  return { title, summary, tags, keyPoints };
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function editCard(db: DatabaseSync, cardId: string, input: CardEditInput): { changeId: string; card: CardDetail } {
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '这张卡片在回收站中，先恢复再编辑', 409);
  if (typeof input.baseVersion === 'number' && input.baseVersion !== card.version) {
    throw new DomainError('version_conflict', '卡片已在别处更新，请重新打开后再保存', 409);
  }
  const meta = strictMetadataFields(input);
  const raw = getRawForCard(db, cardId);
  const beforeMeta = computeEffective(db, card, raw);
  if (!beforeMeta.basePayload) throw new DomainError('not_ready', '元数据尚未整理完成，暂时只能查看原文', 409);
  const timezone = appTimezone();
  const now = utcNow();
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const overlay = getOverlayRow(db, cardId);
    const overrides = parseJson<Record<string, unknown>>(overlay?.field_overrides_json, {});
    const locked = new Set<MetadataField>(parseJson<MetadataField[]>(overlay?.locked_fields_json, []));
    const base = beforeMeta.base!;
    const beforeValues: Record<MetadataField, unknown> = {
      title: beforeMeta.title,
      summary: beforeMeta.summary,
      tags: beforeMeta.tags,
      key_points: beforeMeta.keyPoints,
    };
    const newValues: Record<MetadataField, unknown> = {
      title: meta.title,
      summary: meta.summary,
      tags: meta.tags,
      key_points: meta.keyPoints,
    };
    for (const field of ['title', 'summary', 'tags', 'key_points'] as MetadataField[]) {
      if (deepEqual(beforeValues[field], newValues[field])) continue;
      if (deepEqual(newValues[field], base[field])) {
        delete overrides[field];
        locked.delete(field);
      } else {
        overrides[field] = newValues[field];
        locked.add(field);
      }
    }
    db.prepare('UPDATE overlays SET field_overrides_json = ?, locked_fields_json = ?, updated_at = ? WHERE card_id = ?').run(
      JSON.stringify(overrides), JSON.stringify(Array.from(locked)), now, cardId,
    );

    // Tasks: update, insert, and soft-remove atomically with metadata edits.
    const existingTasks = getTaskRows(db, cardId);
    const taskMap = new Map(existingTasks.map((task) => [task.id, task]));
    const incomingTaskIds = new Set<string>();
    for (const rawInput of Array.isArray(input.tasks) ? input.tasks : []) {
      const item = rawInput as EditableTaskInput;
      const text = String(item.text ?? '').trim();
      if (!text) continue;
      if (text.length > 80) throw new DomainError('invalid_task', '待办内容最多 80 字', 400);
      const dueAt = normalizeDateTimeInput(item.dueAt ?? null, timezone);
      const dueDateRaw = item.dueAt ? null : String(item.dueDate ?? '').trim() || null;
      if (dueDateRaw && !isValidDateKey(dueDateRaw)) throw new DomainError('invalid_task_date', '待办截止日期无效', 400);
      const dueText = item.dueText ? String(item.dueText).trim().slice(0, 40) : null;
      const id = item.id && taskMap.has(item.id) ? item.id : null;
      if (id) {
        incomingTaskIds.add(id);
        const old = taskMap.get(id)!;
        const changed = old.text !== text || (old.dueText ?? null) !== (dueText || null) || (old.dueDate ?? null) !== dueDateRaw || (old.dueAt ?? null) !== dueAt;
        if (changed) {
          db.prepare(
            'UPDATE tasks SET text = ?, due_text = ?, due_date = ?, due_at = ?, user_locked = 1, updated_at = ? WHERE id = ? AND card_id = ?',
          ).run(text, dueText, dueDateRaw, dueAt, now, id, cardId);
        }
      } else {
        const newTaskId = newId('task');
        incomingTaskIds.add(newTaskId);
        db.prepare(
          `INSERT INTO tasks(id, card_id, origin_revision_id, text, due_text, due_date, due_at, evidence, confidence,
            done_at, removed_at, user_locked, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 1, ?, ?)`,
        ).run(newTaskId, cardId, text, dueText, dueDateRaw, dueAt, now, now);
      }
    }
    for (const old of existingTasks) {
      if (!incomingTaskIds.has(old.id)) {
        db.prepare('UPDATE tasks SET removed_at = ?, user_locked = 1, updated_at = ? WHERE id = ? AND card_id = ?').run(now, now, old.id, cardId);
      }
    }

    // Events.
    const existingEvents = getEventRows(db, cardId);
    const eventMap = new Map(existingEvents.map((event) => [event.id, event]));
    const incomingEventIds = new Set<string>();
    for (const rawInput of Array.isArray(input.events) ? input.events : []) {
      const item = rawInput as EditableEventInput;
      const title = String(item.title ?? '').trim();
      if (!title) continue;
      if (title.length > 60) throw new DomainError('invalid_event', '日程标题最多 60 字', 400);
      const startAt = normalizeDateTimeInput(item.startAt ?? null, timezone);
      const endAt = normalizeDateTimeInput(item.endAt ?? null, timezone);
      if (startAt && endAt && new Date(endAt).getTime() < new Date(startAt).getTime()) {
        throw new DomainError('invalid_event_time', '日程结束时间不能早于开始时间', 400);
      }
      const location = item.location ? String(item.location).trim().slice(0, 80) || null : null;
      const id = item.id && eventMap.has(item.id) ? item.id : null;
      if (id) {
        incomingEventIds.add(id);
        const old = eventMap.get(id)!;
        const changed = old.title !== title || (old.startAt ?? null) !== startAt || (old.endAt ?? null) !== endAt || (old.location ?? null) !== location || old.allDay !== Boolean(item.allDay);
        if (changed) {
          db.prepare(
            'UPDATE events SET title = ?, start_at = ?, end_at = ?, all_day = ?, location = ?, user_locked = 1, updated_at = ? WHERE id = ? AND card_id = ?',
          ).run(title, startAt, endAt, item.allDay ? 1 : 0, location, now, id, cardId);
        }
      } else {
        const newEventId = newId('evt');
        incomingEventIds.add(newEventId);
        db.prepare(
          `INSERT INTO events(id, card_id, origin_revision_id, title, start_text, start_at, end_text, end_at, all_day,
            location, participants_json, evidence, confidence, removed_at, user_locked, created_at, updated_at)
           VALUES (?, ?, NULL, ?, NULL, ?, NULL, ?, ?, ?, '[]', NULL, NULL, NULL, 1, ?, ?)`,
        ).run(newEventId, cardId, title, startAt, endAt, item.allDay ? 1 : 0, location, now, now);
      }
    }
    for (const old of existingEvents) {
      if (!incomingEventIds.has(old.id)) {
        db.prepare('UPDATE events SET removed_at = ?, user_locked = 1, updated_at = ? WHERE id = ? AND card_id = ?').run(now, now, old.id, cardId);
      }
    }

    db.prepare('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(now, cardId);
    const after = snapshotCard(db, cardId);
    changeId = recordChange(db, cardId, 'edit', '编辑卡片', before, after);
  });
  return { changeId, card: getCardDetail(db, cardId) };
}

export function resetField(db: DatabaseSync, cardId: string, field: MetadataField): { changeId: string; card: CardDetail } {
  if (!['title', 'summary', 'tags', 'key_points'].includes(field)) throw new DomainError('invalid_field', '该字段不可恢复', 400);
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中', 409);
  const base = computeEffective(db, card, getRawForCard(db, cardId)).basePayload;
  if (!base) throw new DomainError('not_ready', '还没有可恢复的 AI 元数据', 409);
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const overlay = getOverlayRow(db, cardId);
    const overrides = parseJson<Record<string, unknown>>(overlay?.field_overrides_json, {});
    const locked = new Set<MetadataField>(parseJson<MetadataField[]>(overlay?.locked_fields_json, []));
    delete overrides[field];
    locked.delete(field);
    db.prepare('UPDATE overlays SET field_overrides_json = ?, locked_fields_json = ?, updated_at = ? WHERE card_id = ?').run(
      JSON.stringify(overrides), JSON.stringify(Array.from(locked)), utcNow(), cardId,
    );
    db.prepare('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(utcNow(), cardId);
    changeId = recordChange(db, cardId, 'reset_field', '恢复 AI 建议', before, snapshotCard(db, cardId));
  });
  return { changeId, card: getCardDetail(db, cardId) };
}

export function toggleTask(db: DatabaseSync, taskId: string, done?: boolean): { changeId: string; card: FeedCard } {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<string, any> | undefined;
  if (!task) throw new DomainError('not_found', '待办不存在', 404);
  const cardId = String(task.card_id);
  if (task.removed_at) throw new DomainError('removed', '这条待办已移除', 409);
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const now = utcNow();
    const nextDone = typeof done === 'boolean' ? done : !task.done_at;
    db.prepare('UPDATE tasks SET done_at = ?, user_locked = 1, updated_at = ? WHERE id = ?').run(nextDone ? now : null, now, taskId);
    db.prepare('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(now, cardId);
    changeId = recordChange(db, cardId, 'task_toggle', nextDone ? '完成待办' : '恢复待办', before, snapshotCard(db, cardId));
  });
  return { changeId, card: projectCard(db, cardId) };
}

export function softDeleteCard(db: DatabaseSync, cardId: string): { changeId: string } {
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('already_trashed', '卡片已在回收站', 409);
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const now = utcNow();
    db.prepare('UPDATE cards SET trashed_at = ?, version = version + 1, updated_at = ? WHERE id = ?').run(now, now, cardId);
    changeId = recordChange(db, cardId, 'trash', '移至回收站', before, snapshotCard(db, cardId));
  });
  return { changeId };
}

export function restoreFromTrash(db: DatabaseSync, cardId: string): FeedCard {
  const card = getCardRow(db, cardId);
  if (!card.trashed_at) throw new DomainError('not_trashed', '卡片不在回收站', 409);
  db.prepare('UPDATE cards SET trashed_at = NULL, version = version + 1, updated_at = ? WHERE id = ?').run(utcNow(), cardId);
  return projectCard(db, cardId);
}

export function purgeCard(db: DatabaseSync, cardId: string): void {
  const card = getCardRow(db, cardId);
  if (!card.trashed_at) throw new DomainError('not_trashed', '只有回收站中的卡片才能永久删除', 409);
  withTransaction(db, () => {
    db.prepare('DELETE FROM raw_items WHERE id = ?').run(card.raw_id);
  });
}

export function undoChange(db: DatabaseSync, changeId: string): { cardId: string; card: CardDetail } {
  const change = db.prepare('SELECT * FROM change_log WHERE id = ?').get(changeId) as Record<string, any> | undefined;
  if (!change) throw new DomainError('not_found', '找不到要撤销的操作', 404);
  if (change.undone_at) throw new DomainError('already_undone', '这个操作已经撤销过了', 409);
  const cardId = String(change.card_id);
  getCardRow(db, cardId);
  const snap = parseJson<Snapshot>(change.before_json, null as unknown as Snapshot);
  withTransaction(db, () => {
    restoreSnapshot(db, cardId, snap);
    db.prepare('UPDATE change_log SET undone_at = ? WHERE id = ?').run(utcNow(), changeId);
  });
  return { cardId, card: getCardDetail(db, cardId) };
}

function isIsoValue(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(new Date(value).getTime());
}

function insertResolvedEvent(
  db: DatabaseSync,
  cardId: string,
  revisionId: string | null,
  title: string,
  startAt: string,
  timezone: string,
  rawText: string,
  optionLabel: string,
): void {
  const normalized = normalizeDateTimeInput(startAt, timezone) as string;
  const now = utcNow();
  db.prepare(
    `INSERT INTO events(id, card_id, origin_revision_id, title, start_text, start_at, end_text, end_at, all_day,
      location, participants_json, evidence, confidence, removed_at, user_locked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, '[]', ?, 1, NULL, 1, ?, ?)`,
  ).run(newId('evt'), cardId, revisionId, title.slice(0, 60), optionLabel.slice(0, 60), normalized, rawText.slice(0, 160), now, now);
}

export function resolveDecision(
  db: DatabaseSync,
  decisionId: string,
  input: { action?: 'resolve' | 'dismiss'; optionIndex?: number },
): { changeId: string; cardId: string; card: CardDetail; outcome: 'resolved' | 'dismissed' | 'applied' } {
  const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(decisionId) as Record<string, any> | undefined;
  if (!row) throw new DomainError('not_found', '待决定项不存在', 404);
  if (row.status !== 'pending') throw new DomainError('already_resolved', '这件事已经处理过了', 409);
  const decision = mapDecision(plain<Record<string, any>>(row));
  const cardId = decision.cardId;
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中', 409);
  const raw = getRawForCard(db, cardId);
  const meta = computeEffective(db, card, raw);
  const timezone = appTimezone();
  let changeId = '';
  let outcome: 'resolved' | 'dismissed' | 'applied' = 'resolved';
  const action = input.action === 'dismiss' ? 'dismiss' : 'resolve';

  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const now = utcNow();
    let option: DecisionOption | null = null;
    if (action === 'resolve') {
      const index = Number(input.optionIndex);
      if (!Number.isInteger(index) || index < 0 || index >= decision.options.length) {
        throw new DomainError('invalid_option', '请选择一个有效选项', 400);
      }
      option = decision.options[index];
      const value = option.value;
      const ignore = value === 'ignore';
      const resolvedStatus = ignore ? 'dismissed' : 'resolved';
      db.prepare('UPDATE decisions SET status = ?, resolved_option_json = ?, resolved_at = ? WHERE id = ?').run(
        resolvedStatus,
        JSON.stringify({ index, label: option.label, value }),
        now,
        decisionId,
      );
      outcome = ignore ? 'dismissed' : 'applied';

      if (decision.type === 'conflict' && value === 'ignore') {
        // The user explicitly declined the new schedule; remove only the
        // events created from this card's conflicting revision.
        db.prepare('UPDATE events SET removed_at = ?, updated_at = ? WHERE card_id = ? AND origin_revision_id = ? AND removed_at IS NULL').run(
          now, now, cardId, decision.revisionId,
        );
      }

      if (!ignore) {
        if (decision.type === 'ambiguous_time' && isIsoValue(value)) {
          const openTasks = getTaskRows(db, cardId).filter((task) => !task.doneAt && !task.dueAt);
          if (openTasks.length) {
            db.prepare('UPDATE tasks SET due_at = ?, due_date = NULL, due_text = ?, user_locked = 1, updated_at = ? WHERE id = ?').run(
              normalizeDateTimeInput(value, timezone), option.label.slice(0, 40), now, openTasks[0].id,
            );
          } else {
            insertResolvedEvent(db, cardId, decision.revisionId, meta.title, value, timezone, raw.text, option.label);
          }
        } else if (decision.type === 'unclear_intent') {
          if (value === 'task') {
            db.prepare(
              `INSERT INTO tasks(id, card_id, origin_revision_id, text, due_text, due_date, due_at, evidence, confidence,
                done_at, removed_at, user_locked, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, 1, NULL, NULL, 1, ?, ?)`,
            ).run(newId('task'), cardId, decision.revisionId, meta.title.slice(0, 80), raw.text.slice(0, 160), now, now);
          } else if (value.startsWith('event:')) {
            const iso = value.slice('event:'.length);
            if (!isIsoValue(iso)) throw new DomainError('invalid_option', '这个时间选项无效', 400);
            insertResolvedEvent(db, cardId, decision.revisionId, meta.title, iso, timezone, raw.text, option.label);
          }
        }
      }
    } else {
      db.prepare("UPDATE decisions SET status = 'dismissed', resolved_at = ? WHERE id = ?").run(now, decisionId);
      outcome = 'dismissed';
    }
    db.prepare('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(now, cardId);
    changeId = recordChange(db, cardId, 'decision', outcome === 'dismissed' ? '忽略待决定' : '解决待决定', before, snapshotCard(db, cardId));
  });
  return { changeId, cardId, card: getCardDetail(db, cardId), outcome };
}

/** Generate a candidate revision without touching the active metadata or actions. */
export async function createReprocessCandidate(db: DatabaseSync, cardId: string): Promise<ReprocessPreview> {
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中，不能重新整理', 409);
  const raw = getRawForCard(db, cardId);
  const currentMeta = computeEffective(db, card, raw);
  const active = getActiveRevisionRow(db, cardId);
  if (!active) throw new DomainError('not_ready', '当前还没有可对比的整理结果', 409);
  const now = utcNow();
  // Import lazily to keep local organizer out of every route bundle.
  const {
    organizeWithProvider,
    OrganizerError,
    activeProviderName,
    activeProviderModel,
    openCodeSessionId,
  } = await import('./organizer');
  const providerName = activeProviderName(db);
  const started = Date.now();
  try {
    const result = await organizeWithProvider(raw.text, currentNow(), appTimezone(), {
      sessionId: openCodeSessionId(cardId),
      db,
    });
    const runId = recordAiRun(db, {
      cardId, provider: result.provider, model: result.model, promptVersion: result.promptVersion,
      schemaVersion: result.schemaVersion, rawOutput: result.rawOutput, parsedJson: JSON.stringify(result.payload),
      validationOk: true, latencyMs: result.latencyMs,
    });
    const revisionId = newId('rev');
    const candidate = result.payload;
    withTransaction(db, () => {
      const maxRow = db.prepare('SELECT COALESCE(MAX(revision_no), 0) AS max_no FROM metadata_revisions WHERE card_id = ?').get(cardId) as { max_no: number };
      db.prepare(
        `INSERT INTO metadata_revisions(id, card_id, revision_no, payload_json, schema_version, prompt_version, provider, ai_run_id, applied_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      ).run(revisionId, cardId, Number(maxRow.max_no) + 1, JSON.stringify(candidate), result.schemaVersion, result.promptVersion, result.provider, runId, now);
    });
    const existingTaskKeys = new Set(getTaskRows(db, cardId).map((task) => `${normalizedComparable(task.text)}|${normalizedComparable(task.evidence ?? '')}`));
    const existingEventKeys = new Set(getEventRows(db, cardId).map((event) => `${normalizedComparable(event.title)}|${event.startAt ?? ''}`));
    const fields: ReprocessFieldChange[] = [
      { field: 'title', label: '标题', from: currentMeta.title, to: candidate.title, locked: currentMeta.lockedFields.includes('title') },
      { field: 'summary', label: '摘要', from: currentMeta.summary, to: candidate.summary, locked: currentMeta.lockedFields.includes('summary') },
      { field: 'tags', label: '标签', from: currentMeta.tags, to: candidate.tags, locked: currentMeta.lockedFields.includes('tags') },
      { field: 'key_points', label: '关键点', from: currentMeta.keyPoints, to: candidate.key_points, locked: currentMeta.lockedFields.includes('key_points') },
    ];
    const newTasks = candidate.tasks
      .map((task, index) => ({ index, task }))
      .filter(({ task }) => !existingTaskKeys.has(`${normalizedComparable(task.text)}|${normalizedComparable(task.evidence)}`));
    const newEvents = candidate.events
      .map((event, index) => ({ index, event }))
      .filter(({ event }) => !existingEventKeys.has(`${normalizedComparable(event.title)}|${event.start_at ?? ''}`));
    return {
      revisionId,
      provider: result.provider,
      createdAt: now,
      fields: fields.filter((field) => !deepEqual(field.from, field.to) || field.locked),
      newTasks,
      newEvents,
      preservedActions: { tasks: getTaskRows(db, cardId).length, events: getEventRows(db, cardId).length },
    };
  } catch (error) {
    const orgError = error instanceof OrganizerError ? error : null;
    recordAiRun(db, {
      cardId, provider: providerName, model: activeProviderModel(db),
      promptVersion: 'reprocess', schemaVersion: active.schema_version, rawOutput: orgError?.rawOutput ?? null,
      parsedJson: orgError?.parsedJson ?? null, validationOk: false, errorKind: orgError?.kind ?? 'unknown',
      errorMessage: error instanceof Error ? error.message : String(error), latencyMs: Date.now() - started,
    });
    throw error;
  }
}

export interface ReprocessFieldChange {
  field: MetadataField;
  label: string;
  from: unknown;
  to: unknown;
  locked: boolean;
}

export interface ReprocessPreview {
  revisionId: string;
  provider: string;
  createdAt: string;
  fields: ReprocessFieldChange[];
  newTasks: Array<{ index: number; task: AiTask }>;
  newEvents: Array<{ index: number; event: AiEvent }>;
  preservedActions: { tasks: number; events: number };
}

export function applyRevision(
  db: DatabaseSync,
  cardId: string,
  revisionId: string,
  options: { addTaskIndexes?: number[]; addEventIndexes?: number[] } = {},
): { changeId: string; card: CardDetail } {
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中', 409);
  const revision = db.prepare('SELECT * FROM metadata_revisions WHERE id = ? AND card_id = ?').get(revisionId, cardId) as Record<string, any> | undefined;
  if (!revision) throw new DomainError('not_found', '候选版本不存在', 404);
  if (card.active_revision_id === revisionId) throw new DomainError('already_active', '这一版已经是当前版本', 409);
  const payload = parseJson<OrganizePayload>(revision.payload_json, null as unknown as OrganizePayload);
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const now = utcNow();
    db.prepare('UPDATE metadata_revisions SET applied_at = COALESCE(applied_at, ?) WHERE id = ?').run(now, revisionId);
    db.prepare('UPDATE cards SET active_revision_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(revisionId, now, cardId);
    const addTaskIndexes = new Set((options.addTaskIndexes ?? []).map(Number).filter(Number.isInteger));
    const addEventIndexes = new Set((options.addEventIndexes ?? []).map(Number).filter(Number.isInteger));
    const tasksToAdd = payload.tasks.filter((_task, index) => addTaskIndexes.has(index));
    const eventsToAdd = payload.events.filter((_event, index) => addEventIndexes.has(index));
    insertAiTasksAndEvents(db, cardId, revisionId, tasksToAdd, eventsToAdd, now, true);
    changeId = recordChange(db, cardId, 'apply_revision', '采用新的整理结果', before, snapshotCard(db, cardId));
  });
  return { changeId, card: getCardDetail(db, cardId) };
}

export function restoreRevision(db: DatabaseSync, cardId: string, revisionId: string): { changeId: string; card: CardDetail } {
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中', 409);
  const revision = db.prepare('SELECT * FROM metadata_revisions WHERE id = ? AND card_id = ?').get(revisionId, cardId) as Record<string, any> | undefined;
  if (!revision || !revision.applied_at) throw new DomainError('not_found', '这个版本还不曾生效，无法恢复', 404);
  if (card.active_revision_id === revisionId) throw new DomainError('already_active', '这一版已经是当前版本', 409);
  let changeId = '';
  withTransaction(db, () => {
    const before = snapshotCard(db, cardId);
    const now = utcNow();
    db.prepare('UPDATE cards SET active_revision_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(revisionId, now, cardId);
    changeId = recordChange(db, cardId, 'restore_revision', '恢复旧版整理结果', before, snapshotCard(db, cardId));
  });
  return { changeId, card: getCardDetail(db, cardId) };
}

export function requestRetry(cardId: string): void {
  const db = getDb();
  const card = getCardRow(db, cardId);
  if (card.trashed_at) throw new DomainError('trashed', '卡片在回收站中', 409);
  if (card.active_revision_id) throw new DomainError('already_organized', '这张卡片已经有整理结果', 409);
  const job = getJobRow(db, cardId);
  const now = utcNow();
  if (job) {
    db.prepare("UPDATE jobs SET status = 'queued', attempts = 0, last_error = NULL, run_after = ?, locked_at = NULL, updated_at = ? WHERE card_id = ?").run(now, now, cardId);
  } else {
    db.prepare(
      "INSERT INTO jobs(id, card_id, kind, status, attempts, max_attempts, run_after, created_at, updated_at) VALUES (?, ?, 'generate', 'queued', 0, 3, ?, ?, ?)",
    ).run(newId('job'), cardId, now, now, now);
  }
}
