import type { DatabaseSync } from 'node:sqlite';
import {
  currentNow,
  dateKeyInTz,
  formatEventWhen,
  monthDayLabel,
  relativeDayLabel,
  timeHM,
  todayKey,
  zonedWallToIso,
} from './time';
import { appTimezone, getDecisionRows, listFeed, projectCard } from './store';
import type { AgendaItem, FeedCard, OverviewStrip, SearchMatch, SearchResult } from './types';

function effectiveNow(now?: Date): Date {
  return now ?? currentNow();
}

export interface AgendaData {
  today: { key: string; label: string };
  timezone: string;
  overdue: AgendaItem[];
  todayItems: AgendaItem[];
  upcoming: AgendaItem[];
}

function taskSortMs(item: { dueAt: string | null; dueDate: string | null }, tz: string): number {
  if (item.dueAt) return new Date(item.dueAt).getTime();
  if (item.dueDate) {
    const [y, m, d] = item.dueDate.split('-').map(Number);
    return new Date(zonedWallToIso(y, m, d, 0, 0, tz)).getTime();
  }
  return Number.MAX_SAFE_INTEGER;
}

export function getAgenda(db: DatabaseSync, nowInput?: Date): AgendaData {
  const tz = appTimezone();
  const now = effectiveNow(nowInput);
  const today = todayKey(tz, now);
  const overdue: AgendaItem[] = [];
  const todayItems: AgendaItem[] = [];
  const upcoming: AgendaItem[] = [];
  const rows = db.prepare('SELECT id FROM cards WHERE trashed_at IS NULL ORDER BY created_at DESC').all() as Array<{ id: string }>;

  for (const row of rows) {
    const card = projectCard(db, row.id);
    for (const event of card.events) {
      if (!event.startAt) continue;
      const when = new Date(event.startAt);
      if (Number.isNaN(when.getTime())) continue;
      const day = dateKeyInTz(when, tz);
      if (day < today) continue; // missed past events do not nag; overdue tasks are listed below.
      const bucket = day === today ? 'today' : 'upcoming';
      const timeLabel = event.allDay ? '全天' : timeHM(event.startAt, tz);
      const item: AgendaItem = {
        key: `event:${event.id}`,
        kind: 'event',
        id: event.id,
        cardId: card.id,
        cardTitle: card.title,
        title: event.title || card.title,
        location: event.location,
        allDay: event.allDay,
        dateKey: day,
        timeLabel,
        sortKey: String(when.getTime()),
        bucket,
        dueText: null,
      };
      (bucket === 'today' ? todayItems : upcoming).push(item);
    }
    for (const task of card.tasks) {
      if (task.done) continue;
      const day = task.dueAt ? dateKeyInTz(task.dueAt, tz) : task.dueDate;
      if (!day) continue;
      const bucket: AgendaItem['bucket'] = day < today ? 'overdue' : day === today ? 'today' : 'upcoming';
      const timeLabel = task.dueAt ? timeHM(task.dueAt, tz) : '截止';
      const item: AgendaItem = {
        key: `task:${task.id}`,
        kind: 'task',
        id: task.id,
        cardId: card.id,
        cardTitle: card.title,
        title: task.text,
        location: null,
        allDay: false,
        dateKey: day,
        timeLabel,
        sortKey: String(taskSortMs(task, tz)),
        bucket,
        dueText: task.dueText,
      };
      (bucket === 'overdue' ? overdue : bucket === 'today' ? todayItems : upcoming).push(item);
    }
  }
  const bySort = (a: AgendaItem, b: AgendaItem) => Number(a.sortKey) - Number(b.sortKey) || a.key.localeCompare(b.key);
  overdue.sort(bySort);
  todayItems.sort(bySort);
  upcoming.sort(bySort);
  return {
    today: { key: today, label: monthDayLabel(today) },
    timezone: tz,
    overdue,
    todayItems,
    upcoming,
  };
}

export function getPendingCards(db: DatabaseSync): FeedCard[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT d.card_id, d.created_at FROM decisions d
       JOIN cards c ON c.id = d.card_id
       WHERE d.status = 'pending' AND c.trashed_at IS NULL
       ORDER BY d.created_at ASC`,
    )
    .all() as Array<{ card_id: string }>;
  return rows.map((row) => projectCard(db, row.card_id));
}

export function getOverview(db: DatabaseSync, nowInput?: Date): OverviewStrip {
  const tz = appTimezone();
  const now = effectiveNow(nowInput);
  const today = todayKey(tz, now);
  const agenda = getAgenda(db, now);
  let agendaStrip: OverviewStrip['agenda'] = null;
  if (agenda.overdue.length) {
    agendaStrip = {
      kind: 'overdue',
      label: `有 ${agenda.overdue.length} 项已过期`,
      detail: '去处理 →',
    };
  } else if (agenda.todayItems.length) {
    const first = agenda.todayItems[0];
    agendaStrip = {
      kind: 'today',
      label: `今天${first.timeLabel === '截止' ? '截止' : ` ${first.timeLabel}`} · ${first.title}`,
      detail: agenda.todayItems.length > 1 ? `共 ${agenda.todayItems.length} 项` : '查看安排 →',
    };
  } else if (agenda.upcoming.length) {
    const first = agenda.upcoming[0];
    const dayLabel = relativeDayLabel(first.dateKey, today, tz, true);
    agendaStrip = {
      kind: 'upcoming',
      label: `${dayLabel}${first.timeLabel === '截止' ? '截止' : ` ${first.timeLabel}`} · ${first.title}`,
      detail: agenda.upcoming.length > 1 ? `接下来 ${agenda.upcoming.length} 项` : '接下来 →',
    };
  }

  const pendingRows = db
    .prepare("SELECT card_id FROM decisions WHERE status = 'pending' ORDER BY created_at ASC")
    .all() as Array<{ card_id: string }>;
  let pendingStrip: OverviewStrip['pending'] = null;
  if (pendingRows.length) {
    const firstCard = projectCard(db, pendingRows[0].card_id);
    pendingStrip = { count: pendingRows.length, title: firstCard.title };
  }
  return { agenda: agendaStrip, pending: pendingStrip };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeMatch(text: string, query: string, field: string, fieldLabel: string): SearchMatch | null {
  if (!text || !query) return null;
  const re = new RegExp(escapeRegExp(query), 'i');
  const found = re.exec(text);
  if (!found || found.index === undefined) return null;
  const radius = 38;
  const start = Math.max(0, found.index - radius);
  const end = Math.min(text.length, found.index + query.length + radius);
  const before = start > 0 ? '…' : '';
  const after = end < text.length ? '…' : '';
  const snippet = `${before}${text.slice(start, end).replace(/\s+/g, ' ')}${after}`;
  return {
    field,
    fieldLabel,
    snippet,
    matchStart: before.length + (found.index - start),
    matchLength: found[0].length,
  };
}

export interface SearchResponse {
  q: string;
  tag: string | null;
  results: SearchResult[];
  limited: boolean;
}

export function searchCards(db: DatabaseSync, input: { q?: string; tag?: string | null }): SearchResponse {
  let q = (input.q ?? '').trim();
  const tagRaw = (input.tag ?? '').trim().replace(/^#/, '');
  const tag = tagRaw || null;
  if (q.startsWith('#') && q.length > 1) q = q.slice(1);
  if (!q && !tag) return { q, tag, results: [], limited: false };
  const allCards = listFeed(db, { limit: 100 }).cards;
  // listFeed is paginated for the UI; search should still cover the whole library for a self-hosted
  // single-user dataset, so iterate every card row directly.
  const rows = db.prepare('SELECT id FROM cards WHERE trashed_at IS NULL ORDER BY created_at DESC, id DESC').all() as Array<{ id: string }>;
  const results: SearchResult[] = [];
  for (const row of rows) {
    const card: FeedCard = allCards.find((item) => item.id === row.id) ?? projectCard(db, row.id);
    if (tag && !card.tags.includes(tag)) continue;
    if (!q) {
      results.push({ card, matches: [] });
    } else {
      const candidates: Array<{ text: string; field: string; fieldLabel: string }> = [
        { text: card.rawText, field: 'raw', fieldLabel: '原文' },
        { text: card.title, field: 'title', fieldLabel: '标题' },
        { text: card.summary, field: 'summary', fieldLabel: '摘要' },
        ...card.tags.map((value) => ({ text: value, field: 'tag', fieldLabel: '标签' })),
        ...card.keyPoints.map((value) => ({ text: value, field: 'key_point', fieldLabel: '关键点' })),
        ...card.tasks.map((task) => ({ text: task.text, field: 'task', fieldLabel: '待办' })),
        ...card.events.map((event) => ({ text: `${event.title}${event.location ? ` · ${event.location}` : ''}`, field: 'event', fieldLabel: '日程' })),
      ];
      const matches: SearchMatch[] = [];
      const seen = new Set<string>();
      for (const candidate of candidates) {
        const match = makeMatch(candidate.text, q, candidate.field, candidate.fieldLabel);
        if (match) {
          const key = `${match.field}:${match.snippet}`;
          if (!seen.has(key)) {
            seen.add(key);
            matches.push(match);
          }
        }
        if (matches.length >= 5) break;
      }
      if (matches.length) results.push({ card, matches });
    }
    if (results.length >= 100) break;
  }
  return { q, tag, results, limited: results.length >= 100 };
}
