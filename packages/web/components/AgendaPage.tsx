'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LoginScreen from './LoginScreen';
import { ApiClientError, api, errorMessage } from '@/lib/client';
import {
  DEFAULT_TIMEZONE,
  addDaysKey,
  cnWeekdayShort,
  formatFullDate,
  monthDayLabel,
  relativeDayLabel,
  weekdayOfKey,
} from '@external-brain/core/time';
import type { AgendaData, AgendaItem } from '@external-brain/core/types';
import { BackIcon, CalendarIcon, ClockIcon, RefreshIcon } from './Icons';

interface MeResponse {
  authenticated: boolean;
  timezone: string;
  provider: 'local' | 'deepseek' | 'opencode-go';
  model: string;
  showsDefaultPasscodeHint: boolean;
  version: string;
}

interface TaskMutationResponse {
  changeId: string;
}

function dateTitle(key: string, today: string): string {
  const relative = relativeDayLabel(key, today, DEFAULT_TIMEZONE, true);
  const base = `${monthDayLabel(key)} ${cnWeekdayShort(weekdayOfKey(key))}`;
  if (key === today) return `今天 · ${base}`;
  if (relative === '明天' || relative === '昨天') return `${relative} · ${base}`;
  return base;
}

export default function AgendaPage() {
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState('');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [authed, setAuthed] = useState(false);
  const [data, setData] = useState<AgendaData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ changeId: string; label: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const loadAgenda = useCallback(async (silent = false): Promise<void> => {
    if (!silent) setLoading(true);
    try {
      const response = await api<AgendaData>('/api/v1/agenda');
      setData(response);
      setError('');
    } catch (loadError) {
      if (loadError instanceof ApiClientError && loadError.status === 401) {
        setAuthed(false);
        setData(null);
      } else {
        setError(errorMessage(loadError));
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const onUnauthorized = () => {
      if (cancelled) return;
      setAuthed(false);
      setData(null);
    };
    window.addEventListener('eb:unauthorized', onUnauthorized);
    api<MeResponse>('/api/v1/auth/me')
      .then((response) => {
        if (cancelled) return;
        setMe(response);
        setAuthed(response.authenticated);
      })
      .catch((loadError) => {
        if (!cancelled) setBootError(errorMessage(loadError));
      })
      .finally(() => {
        if (!cancelled) setBooted(true);
      });
    return () => {
      cancelled = true;
      window.removeEventListener('eb:unauthorized', onUnauthorized);
    };
  }, []);

  useEffect(() => {
    if (!authed) return;
    void loadAgenda();
    const timer = window.setInterval(() => void loadAgenda(true), 60_000);
    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') void loadAgenda(true);
    };
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [authed, loadAgenda]);

  useEffect(() => () => {
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }, []);

  const timezone = data?.timezone || me?.timezone || DEFAULT_TIMEZONE;
  const today = data?.today.key ?? '';

  const weekDays = useMemo(() => {
    if (!data || !today) return [];
    const counts = new Map<string, number>();
    for (const item of [...data.todayItems, ...data.upcoming]) {
      counts.set(item.dateKey, (counts.get(item.dateKey) || 0) + 1);
    }
    return Array.from({ length: 7 }, (_, offset) => {
      const key = addDaysKey(today, offset);
      return {
        key,
        weekday: offset === 0 ? '今天' : cnWeekdayShort(weekdayOfKey(key)),
        day: Number(key.slice(8)),
        count: counts.get(key) || 0,
        isToday: offset === 0,
      };
    });
  }, [data, today]);

  const upcomingGroups = useMemo(() => {
    if (!data) return [];
    const groups: Array<{ dateKey: string; items: AgendaItem[] }> = [];
    for (const item of data.upcoming) {
      const last = groups[groups.length - 1];
      if (last && last.dateKey === item.dateKey) last.items.push(item);
      else groups.push({ dateKey: item.dateKey, items: [item] });
    }
    return groups;
  }, [data]);

  const selectedItems = useMemo(() => {
    if (!data || !selectedDate) return [];
    return [...data.todayItems, ...data.upcoming].filter((item) => item.dateKey === selectedDate);
  }, [data, selectedDate]);

  function clearUndo() {
    setUndo(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = null;
  }

  function showUndo(changeId: string, label: string) {
    setUndo({ changeId, label });
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setUndo(null), 10_000);
  }

  function showNotice(message: string) {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 5000);
  }

  async function handleUndo() {
    if (!undo) return;
    const current = undo;
    clearUndo();
    try {
      await api('/api/v1/undo', { method: 'POST', json: { changeId: current.changeId } });
      await loadAgenda(true);
      showNotice('已撤销，待办已恢复。');
    } catch (undoError) {
      if (undoError instanceof ApiClientError && undoError.status === 401) {
        setAuthed(false);
        return;
      }
      showNotice(errorMessage(undoError));
    }
  }

  async function completeTask(item: AgendaItem) {
    if (busyTaskId) return;
    setBusyTaskId(item.id);
    try {
      const response = await api<TaskMutationResponse>(`/api/v1/tasks/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        json: { done: true },
      });
      showUndo(response.changeId, `已完成：${item.title}`);
      await loadAgenda(true);
    } catch (taskError) {
      if (taskError instanceof ApiClientError && taskError.status === 401) {
        setAuthed(false);
        return;
      }
      showNotice(errorMessage(taskError));
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleLogout() {
    try {
      await api('/api/v1/auth/logout', { method: 'POST' });
      window.location.assign('/');
    } catch (logoutError) {
      showNotice(errorMessage(logoutError));
    }
  }

  async function handleLoginSuccess() {
    setBootError('');
    setError('');
    setAuthed(true);
    if (!me) {
      try {
        setMe(await api<MeResponse>('/api/v1/auth/me'));
      } catch {
        // The agenda request will surface any remaining connection issue.
      }
    }
  }

  if (!booted) {
    return (
      <main className="boot-screen">
        <div className="brand-lockup"><span className="mark" /><span className="brand">外置大脑</span></div>
        <p>正在查看安排…</p>
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="boot-screen">
        <div className="brand-lockup"><span className="mark" /><span className="brand">外置大脑</span></div>
        <p role="alert">{bootError}</p>
        <button className="btn" type="button" onClick={() => window.location.reload()}>重试</button>
      </main>
    );
  }

  if (!authed) {
    return (
      <LoginScreen
        timezone={me?.timezone || DEFAULT_TIMEZONE}
        provider={me?.provider || 'local'}
        showDefaultHint={Boolean(me?.showsDefaultPasscodeHint)}
        onSuccess={() => void handleLoginSuccess()}
      />
    );
  }

  const totalCount = data ? data.overdue.length + data.todayItems.length + data.upcoming.length : 0;

  return (
    <div className="app agenda-page">
      <header className="topbar">
        <div className="topbar-left">
          <Link className="icon-btn" href="/" aria-label="返回信息流"><BackIcon /></Link>
          <div className="title-wrap"><span className="page-title">安排</span></div>
        </div>
        <div className="topbar-actions">
          <button
            className="icon-btn"
            type="button"
            aria-label="刷新安排"
            title="刷新安排"
            disabled={loading}
            onClick={() => void loadAgenda()}
          >
            <RefreshIcon />
          </button>
        </div>
      </header>

      <main className="main">
        <section className="view active subview" aria-labelledby="agenda-page-title" aria-busy={loading}>
          <div className="agenda-lead">
            <p className="view-kicker">
              <CalendarIcon width={14} height={14} />
              {data ? `${formatFullDate(data.today.key)} · ${timezone}` : `明确的时间与期限 · ${timezone}`}
            </p>
            <h1 className="agenda-lead-title" id="agenda-page-title">接下来，心里有数。</h1>
            <p className="view-sub">只显示有具体时间的日程和有期限的待办。没有日期的待办留在信息流里，不会硬塞进今天。</p>
          </div>

          {error && (
            <div className="inline-error" role="alert">
              {error}
              <button type="button" className="inline-retry" onClick={() => void loadAgenda()}>重试</button>
            </div>
          )}

          {loading && !data ? (
            <div className="view-loading" role="status">正在查看安排…</div>
          ) : data ? (
            <>
              {totalCount > 0 && (
                <div className="agenda-summary" aria-label="安排概览">
                  {data.overdue.length > 0 && (
                    <button
                      type="button"
                      className="agenda-summary-chip overdue"
                      onClick={() => setSelectedDate(null)}
                    >
                      <ClockIcon width={15} height={15} />已过期 {data.overdue.length}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`agenda-summary-chip today ${selectedDate === today ? 'is-selected' : ''}`}
                    aria-pressed={selectedDate === today}
                    onClick={() => setSelectedDate((current) => (current === today ? null : today))}
                  >
                    <CalendarIcon width={15} height={15} />今天 {data.todayItems.length}
                  </button>
                  <button
                    type="button"
                    className={`agenda-summary-chip ${selectedDate === null ? 'is-selected' : ''}`}
                    aria-pressed={selectedDate === null}
                    onClick={() => setSelectedDate(null)}
                  >
                    全部 {totalCount}
                  </button>
                </div>
              )}

              <div className="agenda-week" role="group" aria-label="未来七天">
                {weekDays.map((day) => {
                  const selected = selectedDate === day.key;
                  return (
                    <button
                      key={day.key}
                      type="button"
                      className={`agenda-day ${selected ? 'is-selected' : ''} ${day.isToday ? 'is-today' : ''}`}
                      aria-pressed={selected}
                      aria-label={`${monthDayLabel(day.key)} ${cnWeekdayShort(weekdayOfKey(day.key))}，${day.count} 项安排`}
                      onClick={() => setSelectedDate(selected ? null : day.key)}
                    >
                      <span className="agenda-day-weekday">{day.weekday}</span>
                      <span className="agenda-day-number">{day.day}</span>
                      <span className={`agenda-day-count ${day.count ? '' : 'is-empty'}`}>{day.count || '·'}</span>
                    </button>
                  );
                })}
              </div>

              {selectedDate ? (
                <section className="agenda-selected" aria-labelledby="agenda-selected-title">
                  <div className="agenda-filter-row">
                    <h2 className="agenda-group-title" id="agenda-selected-title">
                      {dateTitle(selectedDate, today)} <span>{selectedItems.length} 项</span>
                    </h2>
                    <button type="button" className="agenda-clear" onClick={() => setSelectedDate(null)}>查看全部</button>
                  </div>
                  {data.overdue.length > 0 && selectedDate === today && (
                    <p className="agenda-overdue-note">
                      还有 {data.overdue.length} 项已过期
                      <button type="button" onClick={() => setSelectedDate(null)}>一起查看</button>
                    </p>
                  )}
                  {selectedItems.length > 0 ? (
                    selectedItems.map(renderItem)
                  ) : (
                    <div className="agenda-empty-filter">
                      <p>这一天没有明确的时间安排。</p>
                      <button type="button" className="agenda-clear" onClick={() => setSelectedDate(null)}>查看全部安排</button>
                    </div>
                  )}
                </section>
              ) : totalCount === 0 ? (
                <div className="empty compact">
                  <div className="empty-mark" />
                  <h2>目前没有确定的安排</h2>
                  <p>明确的日程和到期待办会出现在这里；没有时间的待办留在信息流里，不会被硬塞进今天。</p>
                  <Link className="btn" href="/">返回信息流</Link>
                </div>
              ) : (
                <>
                  {data.overdue.length > 0 && (
                    <section className="agenda-section" aria-labelledby="agenda-overdue-title">
                      <div className="section-title overdue-title" id="agenda-overdue-title">已过期 <span>{data.overdue.length}</span></div>
                      {data.overdue.map(renderItem)}
                    </section>
                  )}
                  {data.todayItems.length > 0 && (
                    <section className="agenda-section" aria-labelledby="agenda-today-title">
                      <div className="section-title" id="agenda-today-title">今天 <span>{data.todayItems.length}</span></div>
                      {data.todayItems.map(renderItem)}
                    </section>
                  )}
                  {data.todayItems.length === 0 && data.upcoming.length > 0 && (
                    <p className="agenda-quiet-today">今天没有明确安排。下面是接下来已确定的时间与期限。</p>
                  )}
                  {upcomingGroups.map((group) => (
                    <section className="agenda-section agenda-day-group" key={group.dateKey} aria-labelledby={`agenda-day-${group.dateKey}`}>
                      <div className="agenda-group-heading">
                        <h2 id={`agenda-day-${group.dateKey}`}>{dateTitle(group.dateKey, today)}</h2>
                        <span>{group.items.length} 项</span>
                      </div>
                      {group.items.map(renderItem)}
                    </section>
                  ))}
                </>
              )}
            </>
          ) : null}

          <footer className="agenda-footer">
            <p>安排按 {timezone} 计算，数据只保存在本机 Core。公共设备使用后请退出登录。</p>
            <button type="button" className="agenda-logout" onClick={() => void handleLogout()}>退出登录</button>
          </footer>
        </section>
      </main>

      <div className="toast-stack" aria-live="polite">
        {undo && (
          <div className="undo-bar" role="status">
            <span>{undo.label}</span>
            <button type="button" onClick={() => void handleUndo()}>撤销</button>
          </div>
        )}
        {notice && <div className="notice-bar" role="status">{notice}</div>}
      </div>
    </div>
  );

  function renderItem(item: AgendaItem) {
    const metaParts: string[] = [];
    if (item.location) metaParts.push(item.location);
    metaParts.push(`来自「${item.cardTitle}」`);
    return (
      <article className={`timeline-row agenda-row ${item.kind} ${item.bucket}`} key={item.key}>
        <div className="timeline-time-col">
          <span className="timeline-time-value">{item.timeLabel}</span>
        </div>
        <Link
          className="timeline-main agenda-row-link"
          href={`/?card=${encodeURIComponent(item.cardId)}`}
          aria-label={`打开卡片：${item.cardTitle}`}
        >
          <span className="timeline-title">{item.title}</span>
          <span className="timeline-meta">{metaParts.join(' · ')}</span>
        </Link>
        {item.kind === 'task' ? (
          <button
            type="button"
            className="check timeline-check"
            aria-label={`完成待办：${item.title}`}
            aria-pressed={false}
            disabled={busyTaskId === item.id}
            onClick={() => void completeTask(item)}
          >
            {busyTaskId === item.id ? <span className="micro-spinner" aria-hidden="true" /> : null}
          </button>
        ) : null}
      </article>
    );
  }
}
