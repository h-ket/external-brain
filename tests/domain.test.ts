import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb, resetDbForTests } from '@/lib/db';
import {
  applyRevision,
  captureRawItem,
  createReprocessCandidate,
  editCard,
  getCardDetail,
  listFeed,
  projectCard,
  purgeCard,
  requestRetry,
  resetField,
  resolveDecision,
  restoreFromTrash,
  softDeleteCard,
  toggleTask,
  undoChange,
} from '@/lib/store';
import { processNextJob } from '@/lib/worker';
import { getAgenda, getOverview, searchCards } from '@/lib/queries';
import { dateKeyInTz, normalizeDateTimeInput } from '@/lib/time';

const originalEnv = { ...process.env };
const tempRoot = mkdtempSync(join(tmpdir(), 'external-brain-test-'));
let dbCounter = 0;

function freshEnv() {
  dbCounter += 1;
  resetDbForTests();
  process.env = {
    ...originalEnv,
    NODE_ENV: 'test',
    AI_PROVIDER: 'local',
    APP_TIMEZONE: 'Asia/Shanghai',
    EB_DISABLE_WORKER: '1',
    EB_FIXED_NOW: '2026-12-18T10:00:00+08:00',
    DATABASE_PATH: join(tempRoot, `brain-${dbCounter}.db`),
  };
  return getDb();
}

async function captureAndRun(text: string) {
  const result = captureRawItem({ text });
  expect(await processNextJob(getDb())).toBe(true);
  return result.cardId;
}

beforeEach(() => {
  freshEnv();
});

afterAll(() => {
  resetDbForTests();
  process.env = originalEnv;
  rmSync(tempRoot, { recursive: true, force: true });
});

describe('capture → metadata → user-owned actions', () => {
  it('stores raw text first, then projects metadata without losing raw', async () => {
    const result = captureRawItem({ text: '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。' });
    let card = projectCard(getDb(), result.cardId);
    expect(card.state).toBe('generating');
    expect(card.rawText).toBe('周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。');
    expect(await processNextJob(getDb())).toBe(true);
    card = projectCard(getDb(), result.cardId);
    expect(card.state).toBe('organized');
    expect(card.title).toBe('产品评审会');
    expect(card.events).toHaveLength(1);
    expect(card.tasks).toHaveLength(1);
    expect(card.rawText).toBe('周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。');
    expect(card.events[0].endAt).toBeNull();
    expect(getOverview(getDb()).agenda?.kind).toBe('today');
    // The task has no concrete time; it stays in the feed instead of being forced into today's timeline.
    expect(card.tasks[0].dueAt).toBeNull();
    expect(getAgenda(getDb()).todayItems.map((item) => item.kind)).toEqual(['event']);
  });

  it('keeps ambiguous time pending until the user chooses, and undo restores pending', async () => {
    const cardId = await captureAndRun('周末想去看展，帮我安排一下时间。');
    let detail = getCardDetail(getDb(), cardId);
    expect(detail.state).toBe('needs_decision');
    expect(detail.events).toEqual([]);
    expect(detail.decision?.type).toBe('ambiguous_time');
    const choiceIndex = 0;
    const resolved = resolveDecision(getDb(), detail.decision!.id, { action: 'resolve', optionIndex: choiceIndex });
    expect(resolved.outcome).toBe('applied');
    detail = resolved.card;
    expect(detail.state).toBe('organized');
    expect(detail.events).toHaveLength(1);
    expect(new Date(detail.events[0].startAt!).toISOString()).toBe('2026-12-19T06:00:00.000Z');
    const undone = undoChange(getDb(), resolved.changeId);
    expect(undone.card.state).toBe('needs_decision');
    expect(undone.card.events).toEqual([]);
    expect(undone.card.decision?.status).toBe('pending');
  });

  it('locking an edited field survives regeneration and can be reset to AI suggestion', async () => {
    const cardId = await captureAndRun('好的工具应该消失在习惯里。');
    let before = getCardDetail(getDb(), cardId);
    const aiTitle = before.title;
    const edited = editCard(getDb(), cardId, {
      baseVersion: before.version,
      title: '工具应该消失',
      summary: before.summary,
      tags: before.tags,
      keyPoints: before.keyPoints,
      tasks: [],
      events: [],
    });
    expect(edited.card.title).toBe('工具应该消失');
    expect(edited.card.lockedFields).toContain('title');
    const preview = await createReprocessCandidate(getDb(), cardId);
    expect(preview.fields.find((field) => field.field === 'title')?.locked).toBe(true);
    const applied = applyRevision(getDb(), cardId, preview.revisionId);
    expect(applied.card.title).toBe('工具应该消失');
    expect(applied.card.base?.title).toBe(aiTitle);
    const reset = resetField(getDb(), cardId, 'title');
    expect(reset.card.title).toBe(aiTitle);
    expect(reset.card.lockedFields).not.toContain('title');
  });

  it('toggling a task records an undoable user action; purge is only possible from trash', async () => {
    const cardId = await captureAndRun('记得买猫粮。');
    const detail = getCardDetail(getDb(), cardId);
    expect(detail.tasks).toHaveLength(1);
    const taskId = detail.tasks[0].id;
    const toggled = toggleTask(getDb(), taskId, true);
    expect(toggled.card.tasks[0].done).toBe(true);
    const undone = undoChange(getDb(), toggled.changeId);
    expect(undone.card.tasks[0].done).toBe(false);
    expect(() => purgeCard(getDb(), cardId)).toThrow(/只有回收站/);
    const deleted = softDeleteCard(getDb(), cardId);
    expect(listFeed(getDb()).cards).toHaveLength(0);
    expect(restoreFromTrash(getDb(), cardId).state).toBe('organized');
    expect(undoChange(getDb(), deleted.changeId).card.trashedAt).toBeNull();
    softDeleteCard(getDb(), cardId);
    purgeCard(getDb(), cardId);
    expect(() => getCardDetail(getDb(), cardId)).toThrow();
  });

  it('searches raw text even when it is not in AI summary/title, returning a highlighted snippet', async () => {
    const prefix = '这是一段很长的随手记录'.repeat(15);
    const unique = '蓝鲸邮局';
    const raw = `${prefix}${unique}${'记录末尾'.repeat(12)}`;
    const cardId = await captureAndRun(raw);
    const card = projectCard(getDb(), cardId);
    expect(card.rawText).toContain(unique);
    expect(card.summary).not.toContain(unique);
    const result = searchCards(getDb(), { q: unique });
    expect(result.results).toHaveLength(1);
    expect(result.results[0].card.id).toBe(cardId);
    expect(result.results[0].matches.some((match) => match.field === 'raw')).toBe(true);
    const match = result.results[0].matches[0];
    expect(match.snippet.slice(match.matchStart, match.matchStart + match.matchLength)).toBe(unique);
    expect(searchCards(getDb(), { q: '完全不存在词' }).results).toEqual([]);
  });

  it('keeps raw text and fails gracefully when the provider cannot validate; retry can recover', async () => {
    const cardId = await captureAndRun('记得买牛奶。');
    const rawBefore = getCardDetail(getDb(), cardId).rawText;
    expect(rawBefore).toBe('记得买牛奶。');
    // Simulate a failed first generation directly on the card's job without touching raw.
    const db = getDb();
    db.prepare("UPDATE jobs SET status = 'failed', attempts = 3, last_error = '模拟失败' WHERE card_id = ?").run(cardId);
    expect(projectCard(db, cardId).state).toBe('organized'); // existing active metadata is still intact
    const freshId = captureRawItem({ text: '另一条仅保存的内容' }).cardId;
    db.prepare("UPDATE jobs SET status = 'failed', attempts = 3, last_error = '模拟失败' WHERE card_id = ?").run(freshId);
    expect(projectCard(db, freshId).state).toBe('failed');
    expect(projectCard(db, freshId).rawText).toBe('另一条仅保存的内容');
    requestRetry(freshId);
    expect(projectCard(db, freshId).state).toBe('generating');
    expect(await processNextJob(db)).toBe(true);
    expect(projectCard(db, freshId).state).toBe('organized');
  });

  it('shows pending strip, resolves with ignore, and undo keeps the card', async () => {
    const cardId = await captureAndRun('周末想去看展，帮我安排一下时间。');
    expect(getOverview(getDb()).pending?.count).toBe(1);
    const detail = getCardDetail(getDb(), cardId);
    const optionIndex = detail.decision!.options.findIndex((option) => option.value === 'ignore');
    const result = resolveDecision(getDb(), detail.decision!.id, { action: 'resolve', optionIndex });
    expect(result.outcome).toBe('dismissed');
    expect(result.card.events).toEqual([]);
    expect(result.card.rawText).toBe('周末想去看展，帮我安排一下时间。');
    expect(result.card.state).toBe('organized');
    expect(getOverview(getDb()).pending).toBeNull();
    const undone = undoChange(getDb(), result.changeId);
    expect(undone.card.decision?.status).toBe('pending');
  });

  it('normalizes local datetime input using the app timezone', () => {
    const iso = normalizeDateTimeInput('2026-12-25T15:30', 'Asia/Shanghai');
    expect(iso).toBe('2026-12-25T15:30:00+08:00');
    expect(dateKeyInTz(iso!, 'Asia/Shanghai')).toBe('2026-12-25');
  });

  it('lets the user add or edit tasks/events in one atomic edit, with undo', async () => {
    const cardId = await captureAndRun('一个好的想法。');
    const detail = getCardDetail(getDb(), cardId);
    const edited = editCard(getDb(), cardId, {
      baseVersion: detail.version,
      title: detail.title,
      summary: detail.summary,
      tags: [...detail.tags, '手动'],
      keyPoints: detail.keyPoints,
      tasks: [{ text: '给想法写个提纲' }],
      events: [{ title: '和朋友聊这个想法', startAt: '2026-12-22T19:30', location: '楼下咖啡馆' }],
    });
    expect(edited.card.tasks).toHaveLength(1);
    expect(edited.card.tasks[0].dueAt).toBeNull();
    expect(edited.card.events).toHaveLength(1);
    expect(new Date(edited.card.events[0].startAt!).toISOString()).toBe('2026-12-22T11:30:00.000Z');
    expect(edited.card.tags).toContain('手动');
    expect(edited.card.lockedFields).toContain('tags');
    const undone = undoChange(getDb(), edited.changeId);
    expect(undone.card.tasks).toEqual([]);
    expect(undone.card.events).toEqual([]);
    expect(undone.card.tags).not.toContain('手动');
  });

  it('marks exact duplicate captures as a decision instead of silently deleting either', async () => {
    await captureAndRun('记得买猫粮。');
    const second = await captureAndRun('记得买猫粮。');
    const detail = getCardDetail(getDb(), second);
    expect(detail.decision?.type).toBe('duplicate');
    expect(detail.rawText).toBe('记得买猫粮。');
    const ignoreIndex = detail.decision!.options.findIndex((option) => option.value === 'ignore');
    const resolved = resolveDecision(getDb(), detail.decision!.id, { action: 'resolve', optionIndex: ignoreIndex });
    expect(resolved.card.state).toBe('organized');
    expect(getOverview(getDb()).pending).toBeNull();
  });

  it('removing a conflicting new schedule on ignore keeps the original event and undo restores the new one', async () => {
    const first = await captureAndRun('周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。');
    const second = await captureAndRun('周五下午3点在三楼会议室开会讨论预算。');
    const detail = getCardDetail(getDb(), second);
    expect(detail.decision?.type).toBe('conflict');
    expect(detail.events.length).toBeGreaterThan(0);
    const ignoreIndex = detail.decision!.options.findIndex((option) => option.value === 'ignore');
    const resolved = resolveDecision(getDb(), detail.decision!.id, { action: 'resolve', optionIndex: ignoreIndex });
    expect(resolved.outcome).toBe('dismissed');
    expect(resolved.card.events).toEqual([]);
    expect(getCardDetail(getDb(), first).events.length).toBeGreaterThan(0);
    const undone = undoChange(getDb(), resolved.changeId);
    expect(undone.card.events.length).toBeGreaterThan(0);
    expect(undone.card.decision?.status).toBe('pending');
  });

  it('releases the worker lock when provider configuration lookup fails before organizing', async () => {
    captureRawItem({ text: '这条只验证 worker 配置异常时不会锁死。' });
    const db = getDb();
    db.exec('DROP TABLE meta');
    expect(await processNextJob(db)).toBe(true);
    expect((globalThis as typeof globalThis & { __ebWorkerProcessing?: boolean }).__ebWorkerProcessing).toBe(false);
    const job = db.prepare('SELECT status, last_error FROM jobs LIMIT 1').get() as { status: string; last_error: string | null };
    expect(job.last_error).toContain('meta');
    expect(['queued', 'failed']).toContain(job.status);
  });
});
