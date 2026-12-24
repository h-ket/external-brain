'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import CardDetailModal from './CardDetail';
import FeedCardItem from './FeedCardItem';
import LoginScreen from './LoginScreen';
import ApiAccessView from './ApiAccessView';
import ModelSettingsView from './ModelSettingsView';
import { api, errorMessage } from '@/lib/client';
import {
  DEFAULT_TIMEZONE,
  formatEventWhen,
  formatFullDate,
  monthDayLabel,
  relativeDayLabel,
  todayKey,
} from '@external-brain/core/time';
import type {
  AgendaData,
  AgendaItem,
  CardDetail,
  DecisionOption,
  DecisionRecord,
  FeedCard,
  FeedTask,
  OverviewStrip,
  SearchMatch,
  SearchResult,
} from '@external-brain/core/types';
import {
  ArrowUpIcon,
  BackIcon,
  CalendarIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  DownloadIcon,
  KeyIcon,
  MoreIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from './Icons';

type View = 'stream' | 'pending' | 'agenda' | 'search' | 'trash' | 'api' | 'models';

interface MeResponse {
  authenticated: boolean;
  timezone: string;
  provider: 'local' | 'deepseek' | 'opencode-go';
  model: string;
  showsDefaultPasscodeHint: boolean;
  version: string;
}

interface FeedResponse {
  cards: FeedCard[];
  nextCursor: string | null;
  overview: OverviewStrip;
}

interface SearchResponse {
  q: string;
  tag: string | null;
  results: SearchResult[];
  limited: boolean;
}

const EMPTY_OVERVIEW: OverviewStrip = { agenda: null, pending: null };
const FEED_PAGE_SIZE = 100;

function HighlightSnippet({ match }: { match: SearchMatch }) {
  const before = match.snippet.slice(0, match.matchStart);
  const hit = match.snippet.slice(match.matchStart, match.matchStart + match.matchLength);
  const after = match.snippet.slice(match.matchStart + match.matchLength);
  return (
    <>
      {before}
      <mark>{hit}</mark>
      {after}
    </>
  );
}

export default function BrainApp() {
  const [booted, setBooted] = useState(false);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [authed, setAuthed] = useState(false);
  const [bootMessage, setBootMessage] = useState('');
  const [view, setView] = useState<View>('stream');

  const [cards, setCards] = useState<FeedCard[]>([]);
  const [overview, setOverview] = useState<OverviewStrip>(EMPTY_OVERVIEW);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);

  const [input, setInput] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState('');
  const [justCapturedId, setJustCapturedId] = useState<string | null>(null);
  const [dockNoteVisible, setDockNoteVisible] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dockTimerRef = useRef<number | null>(null);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const [undo, setUndo] = useState<{ changeId: string; label: string } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const [pendingCards, setPendingCards] = useState<FeedCard[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [agenda, setAgenda] = useState<AgendaData | null>(null);
  const [agendaLoading, setAgendaLoading] = useState(false);
  const [trashCards, setTrashCards] = useState<FeedCard[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState<string | null>(null);
  const [viewError, setViewError] = useState('');
  const [decisionBusy, setDecisionBusy] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchTag, setSearchTag] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchTick, setSearchTick] = useState(0);
  const searchSeq = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [nowKey, setNowKey] = useState('');
  const timezone = me?.timezone || DEFAULT_TIMEZONE;
  const hasGenerating = cards.some((card) => card.state === 'generating' && card.id !== detailId);
  const generatedCardForDock = justCapturedId ? cards.find((card) => card.id === justCapturedId) : undefined;

  useEffect(() => {
    let cancelled = false;
    api<MeResponse>('/api/v1/auth/me')
      .then((response) => {
        if (cancelled) return;
        setMe(response);
        setAuthed(response.authenticated);
      })
      .catch((error) => {
        if (!cancelled) setBootMessage(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setBooted(true);
      });
    const onUnauthorized = () => {
      setAuthed(false);
      setView('stream');
      setDetailId(null);
      setMenuOpen(false);
    };
    window.addEventListener('eb:unauthorized', onUnauthorized);
    return () => {
      cancelled = true;
      window.removeEventListener('eb:unauthorized', onUnauthorized);
    };
  }, []);

  useEffect(() => {
    if (!authed) return;
    const cardId = new URLSearchParams(window.location.search).get('card');
    if (cardId) setDetailId(cardId);
  }, [authed]);

  useEffect(() => {
    const tick = () => setNowKey(todayKey(timezone, new Date()));
    tick();
    const timer = window.setInterval(tick, 30000);
    return () => window.clearInterval(timer);
  }, [timezone]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 38), 112)}px`;
  }, [input]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    setFeedLoading(true);
    setFeedError('');
    api<FeedResponse>(`/api/v1/cards?limit=${FEED_PAGE_SIZE}`)
      .then((response) => {
        if (cancelled) return;
        setCards(response.cards);
        setNextCursor(response.nextCursor);
        setOverview(response.overview);
      })
      .catch((error) => {
        if (!cancelled) setFeedError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setFeedLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authed]);

  // While metadata is being generated, replace cards in place. Never reorder
  // existing cards or jump the user's scroll position.
  useEffect(() => {
    if (!authed || !hasGenerating) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const response = await api<FeedResponse>(`/api/v1/cards?limit=${FEED_PAGE_SIZE}`);
        if (cancelled) return;
        setCards((previous) => {
          const incoming = new Map(response.cards.map((card) => [card.id, card]));
          const merged = previous.map((card) => incoming.get(card.id) ?? card);
          for (const card of response.cards) {
            if (!previous.some((item) => item.id === card.id)) merged.push(card);
          }
          merged.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id));
          return merged;
        });
        setOverview(response.overview);
        setNextCursor((previous) => previous ?? response.nextCursor);
      } catch {
        // Polling is best-effort; the visible "重试" / refresh paths remain.
      }
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [authed, hasGenerating]);

  useEffect(() => {
    if (!authed) return;
    setViewError('');
    if (view === 'pending') void loadPending();
    else if (view === 'agenda') void loadAgenda();
    else if (view === 'trash') void loadTrash();
    else if (view === 'search') {
      window.setTimeout(() => searchInputRef.current?.focus(), 30);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, authed]);

  useEffect(() => {
    if (!authed || view !== 'search') return;
    const q = searchQuery.trim();
    if (!q && !searchTag) {
      setSearchResults([]);
      setSearchLoading(false);
      setViewError('');
      return;
    }
    const seq = ++searchSeq.current;
    setSearchLoading(true);
    setViewError('');
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        if (searchTag) params.set('tag', searchTag);
        const response = await api<SearchResponse>(`/api/v1/search?${params.toString()}`);
        if (seq !== searchSeq.current) return;
        setSearchResults(response.results);
      } catch (error) {
        if (seq === searchSeq.current) setViewError(errorMessage(error));
      } finally {
        if (seq === searchSeq.current) setSearchLoading(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [authed, view, searchQuery, searchTag, searchTick]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('.more-menu-wrap')) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      if (dockTimerRef.current) window.clearTimeout(dockTimerRef.current);
    };
  }, []);

  // -------------------------------------------------------------------------
  // Shared network helpers
  // -------------------------------------------------------------------------

  async function fetchFeed(silent = false): Promise<void> {
    if (!silent) setFeedLoading(true);
    try {
      const response = await api<FeedResponse>(`/api/v1/cards?limit=${FEED_PAGE_SIZE}`);
      setCards(response.cards);
      setNextCursor(response.nextCursor);
      setOverview(response.overview);
      setFeedError('');
    } catch (error) {
      if (!silent) setFeedError(errorMessage(error));
      else showNotice(errorMessage(error));
    } finally {
      if (!silent) setFeedLoading(false);
    }
  }

  async function loadPending(): Promise<void> {
    setPendingLoading(true);
    try {
      const response = await api<{ cards: FeedCard[] }>('/api/v1/pending');
      setPendingCards(response.cards);
      setViewError('');
    } catch (error) {
      setViewError(errorMessage(error));
    } finally {
      setPendingLoading(false);
    }
  }

  async function loadAgenda(): Promise<void> {
    setAgendaLoading(true);
    try {
      const response = await api<AgendaData>('/api/v1/agenda');
      setAgenda(response);
      setViewError('');
    } catch (error) {
      setViewError(errorMessage(error));
    } finally {
      setAgendaLoading(false);
    }
  }

  async function loadTrash(): Promise<void> {
    setTrashLoading(true);
    setConfirmPurge(null);
    try {
      const response = await api<{ cards: FeedCard[] }>('/api/v1/trash');
      setTrashCards(response.cards);
      setViewError('');
    } catch (error) {
      setViewError(errorMessage(error));
    } finally {
      setTrashLoading(false);
    }
  }

  async function refreshCurrentView(): Promise<void> {
    await fetchFeed(true);
    if (view === 'pending') await loadPending();
    else if (view === 'agenda') await loadAgenda();
    else if (view === 'trash') await loadTrash();
    else if (view === 'search') setSearchTick((tick) => tick + 1);
  }

  function offerUndo(changeId: string | undefined, label: string) {
    if (!changeId) return;
    clearNotice();
    const normalized = label.startsWith('已') ? label : `已${label}`;
    setUndo({ changeId, label: normalized });
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setUndo(null), 10000);
  }

  function showNotice(message: string) {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 5000);
  }

  function clearNotice() {
    setNotice(null);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
  }

  function clearUndo() {
    setUndo(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
  }

  async function handleUndo() {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    try {
      await api('/api/v1/undo', { method: 'POST', json: { changeId: current.changeId } });
      showNotice(`已撤销：${current.label.replace(/^已/, '')}`);
      if (detailId) setDetailRefreshKey((key) => key + 1);
      await refreshCurrentView();
    } catch (error) {
      showNotice(errorMessage(error));
    }
  }

  // -------------------------------------------------------------------------
  // Navigation & capture
  // -------------------------------------------------------------------------

  function goStream() {
    setMenuOpen(false);
    clearNotice();
    setViewError('');
    setView('stream');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function openView(next: View) {
    setMenuOpen(false);
    clearNotice();
    setViewError('');
    setView(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function openSearchFromHeader() {
    setSearchQuery('');
    setSearchTag(null);
    openView('search');
  }

  function openTagSearch(tag: string) {
    setDetailId(null);
    setSearchQuery('');
    setSearchTag(tag);
    openView('search');
  }

  function openDetail(id: string) {
    clearNotice();
    setDetailId(id);
    const url = new URL(window.location.href);
    url.searchParams.set('card', id);
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }

  function closeDetail() {
    setDetailId(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has('card')) {
      url.searchParams.delete('card');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }

  async function handleCapture(event?: FormEvent) {
    event?.preventDefault();
    const text = input;
    if (!text.trim() || capturing) return;
    setCapturing(true);
    setCaptureError('');
    try {
      const response = await api<{ card: FeedCard; cardId: string }>('/api/v1/raw-items', {
        method: 'POST',
        json: { text },
      });
      setInput('');
      setCards((previous) => [response.card, ...previous.filter((card) => card.id !== response.card.id)]);
      setJustCapturedId(response.card.id);
      const shouldShowDock = window.scrollY > 80;
      setDockNoteVisible(shouldShowDock);
      if (dockTimerRef.current) window.clearTimeout(dockTimerRef.current);
      dockTimerRef.current = window.setTimeout(() => {
        setJustCapturedId(null);
        setDockNoteVisible(false);
      }, 15000);
    } catch (error) {
      // Keep the input exactly as the user wrote it and never claim it was saved.
      setCaptureError(errorMessage(error));
    } finally {
      setCapturing(false);
    }
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await api<FeedResponse>(`/api/v1/cards?limit=${FEED_PAGE_SIZE}&cursor=${encodeURIComponent(nextCursor)}`);
      setCards((previous) => {
        const existing = new Set(previous.map((card) => card.id));
        return [...previous, ...response.cards.filter((card) => !existing.has(card.id))];
      });
      setNextCursor(response.nextCursor);
    } catch (error) {
      showNotice(errorMessage(error));
    } finally {
      setLoadingMore(false);
    }
  }

  function scrollToLatest() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setDockNoteVisible(false);
  }

  // -------------------------------------------------------------------------
  // Feed actions
  // -------------------------------------------------------------------------

  async function toggleTask(task: { id: string; done: boolean }) {
    if (busyTaskId) return;
    setBusyTaskId(task.id);
    try {
      const response = await api<{ changeId: string; card: FeedCard }>(`/api/v1/tasks/${task.id}`, {
        method: 'PATCH',
        json: { done: !task.done },
      });
      offerUndo(response.changeId, task.done ? '恢复待办' : '完成待办');
      await refreshCurrentView();
    } catch (error) {
      showNotice(errorMessage(error));
    } finally {
      setBusyTaskId(null);
    }
  }

  async function retryCard(id: string) {
    try {
      await api(`/api/v1/cards/${id}/retry`, { method: 'POST' });
      setCards((previous) => previous.map((card) => (card.id === id ? { ...card, state: 'generating', errorMessage: null } : card)));
    } catch (error) {
      showNotice(errorMessage(error));
    }
  }

  async function onDetailMutated(event?: { changeId?: string; label?: string; removed?: boolean }) {
    if (event?.changeId && event.label) offerUndo(event.changeId, event.label);
    if (event?.removed) closeDetail();
    await refreshCurrentView();
  }

  async function resolvePendingCard(card: FeedCard, optionIndex: number) {
    if (!card.decision || decisionBusy) return;
    const decision = card.decision;
    setDecisionBusy(`${decision.id}:${optionIndex}`);
    try {
      const response = await api<{ changeId: string; outcome: string }>(`/api/v1/decisions/${decision.id}`, {
        method: 'PATCH',
        json: { action: 'resolve', optionIndex },
      });
      setPendingCards((previous) => previous.filter((item) => item.id !== card.id));
      offerUndo(response.changeId, response.outcome === 'dismissed' ? '忽略待决定' : '解决待决定');
      await refreshCurrentView();
    } catch (error) {
      showNotice(errorMessage(error));
    } finally {
      setDecisionBusy(null);
    }
  }

  async function restoreFromTrash(cardId: string) {
    if (confirmRestoreId) return;
    setConfirmRestoreId(cardId);
    try {
      await api(`/api/v1/cards/${cardId}/restore`, { method: 'POST' });
      clearUndo();
      showNotice('已恢复到信息流');
      await refreshCurrentView();
    } catch (error) {
      showNotice(errorMessage(error));
    } finally {
      setConfirmRestoreId(null);
    }
  }

  async function purgeForever(cardId: string) {
    try {
      await api(`/api/v1/cards/${cardId}/purge`, { method: 'DELETE' });
      setConfirmPurge(null);
      clearUndo();
      showNotice('已永久删除');
      await refreshCurrentView();
    } catch (error) {
      showNotice(errorMessage(error));
    }
  }

  async function handleLogout() {
    try {
      await api('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // Clear local state regardless because the cookie may already be gone.
    }
    setMenuOpen(false);
    setAuthed(false);
    setView('stream');
    setCards([]);
    setOverview(EMPTY_OVERVIEW);
    closeDetail();
    setUndo(null);
    setInput('');
    clearNotice();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function handleLoginSuccess() {
    setAuthed(true);
    setView('stream');
    setBootMessage('');
  }

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------

  if (!booted) {
    return (
      <main className="boot-screen">
        <div className="brand-lockup"><span className="mark" /><span className="brand">外置大脑</span></div>
        <p>正在打开…</p>
      </main>
    );
  }

  if (!authed) {
    return (
      <LoginScreen
        timezone={me?.timezone || DEFAULT_TIMEZONE}
        provider={me?.provider || 'local'}
        showDefaultHint={Boolean(me?.showsDefaultPasscodeHint)}
        onSuccess={handleLoginSuccess}
      />
    );
  }

  const titles: Record<Exclude<View, 'stream'>, string> = {
    pending: '待决定',
    agenda: '安排',
    search: '搜索',
    trash: '回收站',
    api: 'API 访问',
    models: '模型设置',
  };
  const dockNoteText =
    generatedCardForDock?.state === 'generating'
      ? '已收下，正在整理…'
      : generatedCardForDock?.state === 'failed'
        ? '整理未完成，原文已保存'
        : generatedCardForDock?.state === 'needs_decision'
          ? '已整理好，有一件事等你决定'
          : '已整理好';

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          {view !== 'stream' && (
            <button className="icon-btn" type="button" onClick={goStream} aria-label="返回信息流">
              <BackIcon />
            </button>
          )}
          <div className="title-wrap">
            {view === 'stream' ? (
              <>
                <span className="mark" aria-hidden="true" />
                <span className="brand">外置大脑</span>
              </>
            ) : (
              <span className="page-title">{titles[view]}</span>
            )}
          </div>
        </div>
        <div className="topbar-actions">
          {(view === 'stream' || view === 'pending') && (
            <Link className="icon-btn" href="/agenda" aria-label="打开安排页面" title="安排">
              <CalendarIcon />
            </Link>
          )}
          {view !== 'search' && view !== 'trash' && view !== 'api' && view !== 'models' && (
            <button className="icon-btn" type="button" onClick={openSearchFromHeader} aria-label="搜索">
              <SearchIcon />
            </button>
          )}
          <div className="more-menu-wrap">
            <button
              className="icon-btn"
              type="button"
              aria-label="更多"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreIcon />
            </button>
            {menuOpen && (
              <div className="more-menu" role="menu">
                <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenuOpen(false); openView('api'); }}>
                  <KeyIcon width={18} height={18} />
                  <span><strong>API 访问</strong><small>生成 Token，给 DSH 或脚本调用</small></span>
                </button>
                <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenuOpen(false); openView('models'); }}>
                  <SettingsIcon width={18} height={18} />
                  <span><strong>模型设置</strong><small>选择提供商，填写 API Key</small></span>
                </button>
                <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenuOpen(false); openView('trash'); }}>
                  <TrashIcon width={18} height={18} />
                  <span><strong>回收站</strong><small>已删除的卡片可以恢复</small></span>
                </button>
                <a role="menuitem" className="menu-item" href="/api/v1/export" download onClick={() => setMenuOpen(false)}>
                  <DownloadIcon width={18} height={18} />
                  <span><strong>导出全部数据</strong><small>JSON · 含原文、版本与用户状态</small></span>
                </a>
                <div className="menu-info">
                  <strong>
                    {me?.provider === 'deepseek'
                      ? 'DeepSeek 整理'
                      : me?.provider === 'opencode-go'
                        ? 'OpenCode Go 整理'
                        : '本地整理器'}
                  </strong>
                  <span>
                    {me?.provider !== 'local' && me?.provider
                      ? `${me.model} · 原文会发送给已配置的模型服务`
                      : '未配置外部模型；原文只在本机整理。'}
                  </span>
                </div>
                <button type="button" role="menuitem" className="menu-item menu-logout" onClick={handleLogout}>
                  退出登录
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {view === 'stream' && (
        <main className="main">
          <section className="view active" aria-label="信息流">
            {feedError && (
              <div className="inline-error" role="alert">
                {feedError}
                <button type="button" className="inline-retry" onClick={() => void fetchFeed(false)}>重试</button>
              </div>
            )}
            {(overview.agenda || overview.pending) && (
              <div className="strips">
                {overview.agenda && (
                  <button
                    type="button"
                    className={`strip ${overview.agenda.kind === 'overdue' ? 'overdue' : 'today'}`}
                    onClick={() => openView('agenda')}
                  >
                    {overview.agenda.kind === 'overdue' ? <ClockIcon className="strip-icon" /> : <CalendarIcon className="strip-icon" />}
                    <span className="strip-main">{overview.agenda.label}</span>
                    <span className="strip-meta">{overview.agenda.detail}</span>
                  </button>
                )}
                {overview.pending && (
                  <button type="button" className="strip pending" onClick={() => openView('pending')}>
                    <ClockIcon className="strip-icon" />
                    <span className="strip-main">待决定 {overview.pending.count} · {overview.pending.title}</span>
                    <span className="strip-meta">去看看 →</span>
                  </button>
                )}
              </div>
            )}

            {feedLoading && cards.length === 0 ? (
              <div className="feed-loading" role="status">正在打开你的外置大脑…</div>
            ) : cards.length === 0 ? (
              <div className="empty">
                <div className="empty-mark" />
                <h1>把任何想记住的东西丢进来</h1>
                <p>原文会先原样保存，再替你整理成可读的卡片。不用选类型，也不用填表。</p>
              </div>
            ) : (
              <>
                <div className="day-label">最近</div>
                {cards.map((card) => (
                  <FeedCardItem
                    key={card.id}
                    card={card}
                    timezone={timezone}
                    nowKey={nowKey}
                    onOpen={openDetail}
                    onTag={openTagSearch}
                    onToggleTask={(task) => void toggleTask(task)}
                    onRetry={(id) => void retryCard(id)}
                    busyTaskId={busyTaskId}
                  />
                ))}
                {nextCursor && (
                  <div className="load-more">
                    <button type="button" className="btn" disabled={loadingMore} onClick={() => void loadMore()}>
                      {loadingMore ? '正在加载…' : '加载更早的内容'}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </main>
      )}

      {view === 'pending' && (
        <main className="main">
          <section className="view active subview" aria-label="待决定">
            <div className="view-head">
              <p className="view-kicker">只有真正影响行动的事</p>
              <p className="view-sub">拿不准的事才来这里。选一个选项就处理完；其余时候不打扰你。</p>
            </div>
            {viewError && (
              <div className="inline-error" role="alert">{viewError}<button type="button" className="inline-retry" onClick={() => void loadPending()}>重试</button></div>
            )}
            {pendingLoading && pendingCards.length === 0 ? (
              <div className="view-loading" role="status">正在查看…</div>
            ) : pendingCards.length === 0 && !viewError ? (
              <div className="empty compact">
                <div className="empty-mark" />
                <h2>都决定了，很清爽</h2>
                <p>拿不准的事才会来这里。处理完就可以回到信息流。</p>
                <button className="btn" type="button" onClick={goStream}>返回信息流</button>
              </div>
            ) : (
              pendingCards.map((card) => {
                const decision = card.decision as DecisionRecord;
                return (
                  <article className="decision-card" key={card.id}>
                    <button type="button" className="decision-source" onClick={() => openDetail(card.id)} title="打开卡片查看原文">
                      “{card.rawText.length > 160 ? `${card.rawText.slice(0, 159)}…` : card.rawText}”
                    </button>
                    <h2 className="decision-question">{decision.question}</h2>
                    <p className="decision-reason">{decision.reason}</p>
                    <div className="options">
                      {decision.options.map((option, index) => (
                        <button
                          key={`${option.value}-${index}`}
                          type="button"
                          className={`option-btn ${option.value === 'ignore' ? 'quiet' : ''}`}
                          disabled={decisionBusy !== null}
                          onClick={() => void resolvePendingCard(card, index)}
                        >
                          <span>{decisionBusy === `${decision.id}:${index}` ? '正在处理…' : option.label}</span>
                          {option.value !== 'ignore' && <ChevronRightIcon width={16} height={16} />}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="decision-open-link" onClick={() => openDetail(card.id)}>查看卡片与原文</button>
                  </article>
                );
              })
            )}
          </section>
        </main>
      )}

      {view === 'agenda' && (
        <main className="main">
          <section className="view active subview" aria-label="安排">
            <div className="view-head">
              <p className="view-kicker">{agenda ? formatFullDate(agenda.today.key) : '明确的时间与期限'}</p>
              <p className="view-sub">只显示有具体时间的日程和有期限的待办。没有日期的待办留在信息流里，不会硬塞进今天。</p>
            </div>
            <div className="agenda-inline-link">
              <Link className="btn btn-small" href="/agenda">
                打开完整安排页
                <ChevronRightIcon width={15} height={15} />
              </Link>
            </div>
            {viewError && (
              <div className="inline-error" role="alert">{viewError}<button type="button" className="inline-retry" onClick={() => void loadAgenda()}>重试</button></div>
            )}
            {agendaLoading && !agenda ? (
              <div className="view-loading" role="status">正在查看安排…</div>
            ) : agenda && !agenda.overdue.length && !agenda.todayItems.length && !agenda.upcoming.length ? (
              <div className="empty compact">
                <div className="empty-mark" />
                <h2>目前没有确定的安排</h2>
                <p>明确的日程和到期待办会出现在这里；没有时间的待办留在信息流里。</p>
                <button className="btn" type="button" onClick={goStream}>返回信息流</button>
              </div>
            ) : agenda ? (
              <>
                {agenda.overdue.length > 0 && (
                  <div className="agenda-section">
                    <div className="section-title overdue-title">已过期 <span>{agenda.overdue.length}</span></div>
                    {agenda.overdue.map((item) => renderAgendaItem(item, true))}
                  </div>
                )}
                {agenda.todayItems.length > 0 && (
                  <div className="agenda-section">
                    <div className="section-title">今天</div>
                    {agenda.todayItems.map((item) => renderAgendaItem(item, false))}
                  </div>
                )}
                {agenda.upcoming.length > 0 && (
                  <div className="agenda-section">
                    <div className="section-title">接下来</div>
                    {agenda.upcoming.map((item) => renderAgendaItem(item, true))}
                  </div>
                )}
              </>
            ) : null}
          </section>
        </main>
      )}

      {view === 'search' && (
        <main className="main">
          <section className="view active subview" aria-label="搜索">
            <div className="view-head">
              <p className="view-kicker">原文、标题、摘要、标签、关键点和结构件，一起搜</p>
            </div>
            <label className="search-field">
              <SearchIcon width={18} height={18} />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                placeholder="搜一个词、一句话，或点标签…"
                autoComplete="off"
                spellCheck={false}
                aria-label="搜索卡片"
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery && (
                <button type="button" className="search-clear" aria-label="清空搜索词" onClick={() => { setSearchQuery(''); searchInputRef.current?.focus(); }}>
                  <CloseIcon width={16} height={16} />
                </button>
              )}
            </label>
            {searchTag && (
              <div className="search-filters">
                <span className="filter-chip">#{searchTag}
                  <button type="button" aria-label="移除标签筛选" onClick={() => setSearchTag(null)}><CloseIcon width={13} height={13} /></button>
                </span>
              </div>
            )}
            {viewError && (
              <div className="inline-error" role="alert">{viewError}<button type="button" className="inline-retry" onClick={() => setSearchTick((tick) => tick + 1)}>重试</button></div>
            )}
            {!searchQuery.trim() && !searchTag ? (
              <div className="search-empty">
                搜一个关键词、一句话，或点击卡片上的标签。<br />
                原文里的字也一定能搜到，AI 摘要没写到也没关系。
              </div>
            ) : searchLoading && searchResults.length === 0 ? (
              <div className="search-empty" role="status">正在找…</div>
            ) : searchResults.length === 0 && !searchLoading ? (
              <div className="search-empty">
                没有找到相关记录。<br />
                可以换个更短的词，或直接搜原文里的一句话。
              </div>
            ) : (
              <>
                <p className="result-meta" aria-live="polite">
                  {searchTag ? `标签 #${searchTag}` : ''}{searchTag && searchQuery.trim() ? ' · ' : ''}{searchQuery.trim() ? `“${searchQuery.trim()}”` : ''}
                  {' · '}找到 {searchResults.length} 条相关记录{searchLoading ? ' · 正在更新…' : ''}
                </p>
                <div className="search-results" aria-busy={searchLoading}>
                  {searchResults.map((result) => (
                    <article className="result-card" key={result.card.id}>
                      <h2 className="result-title">
                        <button type="button" onClick={() => openDetail(result.card.id)}>
                          <span>{result.card.title}</span>
                          <ChevronRightIcon width={17} height={17} />
                        </button>
                      </h2>
                      {result.matches.length > 0 ? (
                        result.matches.slice(0, 2).map((match, index) => (
                          <p className="result-snippet" key={`${match.field}-${index}`}>
                            <span className="result-field">{match.fieldLabel}</span>
                            <span><HighlightSnippet match={match} /></span>
                          </p>
                        ))
                      ) : (
                        <p className="result-snippet result-summary"><span>{result.card.summary}</span></p>
                      )}
                      {result.card.tags.length > 0 && (
                        <div className="tags">
                          {result.card.tags.map((tag) => (
                            <button type="button" className="tag tag-btn" key={tag} onClick={() => setSearchTag(tag)} aria-label={`筛选标签：${tag}`}>#{tag}</button>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </>
            )}
          </section>
        </main>
      )}

      {view === 'trash' && (
        <main className="main">
          <section className="view active subview" aria-label="回收站">
            <div className="view-head">
              <p className="view-kicker">删除的卡片先来这里，可以恢复</p>
              <p className="view-sub">永久删除后，原文、整理版本和待办状态都会一并清除，无法找回。</p>
            </div>
            {viewError && (
              <div className="inline-error" role="alert">{viewError}<button type="button" className="inline-retry" onClick={() => void loadTrash()}>重试</button></div>
            )}
            {trashLoading && trashCards.length === 0 ? (
              <div className="view-loading" role="status">正在查看回收站…</div>
            ) : trashCards.length === 0 && !viewError ? (
              <div className="empty compact">
                <div className="empty-mark" />
                <h2>回收站是空的</h2>
                <p>不需要的卡片会先放在这里，直到你决定永久删除。</p>
                <button className="btn" type="button" onClick={goStream}>返回信息流</button>
              </div>
            ) : (
              <div className="trash-list">
                {trashCards.map((card) => (
                  <article className="trash-item" key={card.id}>
                    <div className="trash-main">
                      <button type="button" className="trash-title" onClick={() => openDetail(card.id)}>{card.title}</button>
                      <p>{card.rawPreview}</p>
                      <span>已移至回收站</span>
                    </div>
                    <div className="trash-actions">
                      <button type="button" className="btn btn-small" disabled={confirmRestoreId === card.id} onClick={() => void restoreFromTrash(card.id)}>
                        {confirmRestoreId === card.id ? '恢复中…' : '恢复'}
                      </button>
                      {confirmPurge === card.id ? (
                        <div className="purge-confirm" role="group" aria-label="确认永久删除">
                          <span>永久删除后无法恢复</span>
                          <div>
                            <button type="button" className="btn btn-small danger-solid" onClick={() => void purgeForever(card.id)}>确认永久删除</button>
                            <button type="button" className="btn btn-small" onClick={() => setConfirmPurge(null)}>取消</button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="btn btn-small danger-text" onClick={() => setConfirmPurge(card.id)}>永久删除</button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </main>
      )}

      {view === 'api' && (
        <main className="main">
          <ApiAccessView timezone={timezone} onNotice={showNotice} />
        </main>
      )}

      {view === 'models' && (
        <main className="main">
          <ModelSettingsView
            onNotice={showNotice}
            onSaved={(provider, model) => {
              setMe((previous) => previous ? {
                ...previous,
                provider,
                model: provider === 'local' ? '本地整理器' : model,
              } : previous);
            }}
          />
        </main>
      )}

      {view === 'stream' && (
        <div className="capture-wrap">
          {dockNoteVisible && justCapturedId && (
            <div className="dock-note" role="status">
              <span>{dockNoteText}</span>
              <button type="button" onClick={scrollToLatest}>查看最新 ↑</button>
            </div>
          )}
          {captureError && (
            <div className="capture-error-inline" role="alert">
              <span>{captureError}</span>
              <button type="button" onClick={() => setCaptureError('')} aria-label="关闭错误提示"><CloseIcon width={14} height={14} /></button>
            </div>
          )}
          <form className="capture" onSubmit={handleCapture} autoComplete="off">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              maxLength={20000}
              placeholder="丢点什么进来…"
              aria-label="把信息丢进外置大脑"
              aria-invalid={Boolean(captureError)}
              onChange={(event) => {
                setInput(event.target.value);
                if (captureError) setCaptureError('');
              }}
              onKeyDown={handleTextareaKeyDown}
            />
            <button className="capture-send" type="submit" aria-label="收下这条信息" disabled={!input.trim() || capturing}>
              <ArrowUpIcon />
            </button>
          </form>
        </div>
      )}

      {detailId && (
        <CardDetailModal
          cardId={detailId}
          timezone={timezone}
          nowKey={nowKey}
          refreshSignal={detailRefreshKey}
            onClose={closeDetail}
          onTagClick={openTagSearch}
          onNotice={showNotice}
          onMutated={onDetailMutated}
        />
      )}

      <div className={`toast-stack ${detailId ? 'modal-open' : view === 'stream' ? 'with-dock' : ''}`} aria-live="polite">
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

  function renderAgendaItem(item: AgendaItem, showDate: boolean) {
    if (!agenda) return null;
    const relative = showDate ? relativeDayLabel(item.dateKey, agenda.today.key, timezone, true) : '';
    const dateLabel = showDate ? (relative === '今天' || relative === '明天' || relative === '昨天' ? relative : `${monthDayLabel(item.dateKey)} ${relative.includes('周') ? relative.split(' ').at(-1) : ''}`.trim()) : '';
    const metaParts: string[] = [];
    if (item.kind === 'event') {
      if (item.location) metaParts.push(item.location);
      metaParts.push(`来自「${item.cardTitle}」`);
    } else {
      if (item.location) metaParts.push(item.location);
      metaParts.push(`来自「${item.cardTitle}」`);
    }
    return (
      <div className={`timeline-row ${item.kind} ${item.bucket}`} key={item.key}>
        <div className="timeline-time-col">
          {showDate && <span className="upcoming-date">{dateLabel || monthDayLabel(item.dateKey)}</span>}
          <span className="timeline-time-value">{item.timeLabel}</span>
        </div>
        <button type="button" className="timeline-main" onClick={() => openDetail(item.cardId)} aria-label={`打开卡片：${item.cardTitle}`}>
          <span className="timeline-title">{item.title}</span>
          <span className="timeline-meta">{metaParts.join(' · ')}</span>
        </button>
        {item.kind === 'task' ? (
          <button
            type="button"
            className="check timeline-check"
            aria-label={`完成待办：${item.title}`}
            aria-pressed={false}
            disabled={busyTaskId === item.id}
            onClick={() => void toggleTask({ id: item.id, done: false })}
          >
            {busyTaskId === item.id ? <span className="micro-spinner" aria-hidden="true" /> : null}
          </button>
        ) : null}
      </div>
    );
  }
}
