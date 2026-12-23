'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal';
import { api, errorMessage, formatLocalStamp } from '@/lib/client';
import {
  formatEventWhen,
  isoToDateTimeLocal,
  relativeDayLabel,
} from '@external-brain/core/time';
import type { CardDetail, DecisionRecord, FeedCard, FeedEvent, FeedTask, MetadataField } from '@external-brain/core/types';
import { CheckIcon, CloseIcon, EditIcon, RefreshIcon } from './Icons';

interface ReprocessFieldChange {
  field: MetadataField;
  label: string;
  from: unknown;
  to: unknown;
  locked: boolean;
}

interface ReprocessPreview {
  revisionId: string;
  provider: string;
  createdAt: string;
  fields: ReprocessFieldChange[];
  newTasks: Array<{ index: number; task: { text: string; due_text: string | null; due_date: string | null; due_at: string | null; evidence: string } }>;
  newEvents: Array<{ index: number; event: { title: string; start_at: string | null; end_at: string | null; location: string | null; all_day: boolean } }>;
  preservedActions: { tasks: number; events: number };
}

interface EditTaskState {
  id?: string;
  text: string;
  dueAt: string;
  dueDate: string;
  dueText: string | null;
}

interface EditEventState {
  id?: string;
  title: string;
  startAt: string;
  endAt: string;
  location: string;
  allDay: boolean;
}

interface EditState {
  title: string;
  summary: string;
  tagsText: string;
  keyPointsText: string;
  tasks: EditTaskState[];
  events: EditEventState[];
}

interface Props {
  cardId: string;
  timezone: string;
  nowKey: string;
  refreshSignal: number;
  onClose: () => void;
  onTagClick: (tag: string) => void;
  onNotice: (message: string) => void;
  onMutated: (event?: { changeId?: string; label?: string; removed?: boolean }) => void;
}

function providerLabel(provider: string | null | undefined): string {
  if (provider === 'local') return '本地整理器';
  if (provider === 'deepseek') return 'DeepSeek';
  if (provider === 'opencode-go') return 'OpenCode Go';
  return '整理器';
}

function sourceLabel(channel: string): string {
  if (channel === 'web_url') return '网页链接';
  if (channel === 'web_paste' || channel === 'web') return '网页输入';
  return channel || '网页输入';
}

function initEdit(detail: CardDetail, timezone: string): EditState {
  return {
    title: detail.title,
    summary: detail.summary,
    tagsText: detail.tags.join('，'),
    keyPointsText: detail.keyPoints.join('\n'),
    tasks: detail.tasks.map((task) => ({
      id: task.id,
      text: task.text,
      dueAt: isoToDateTimeLocal(task.dueAt, timezone),
      dueDate: task.dueDate ?? '',
      dueText: task.dueText ?? null,
    })),
    events: detail.events.map((event) => ({
      id: event.id,
      title: event.title,
      startAt: isoToDateTimeLocal(event.startAt, timezone),
      endAt: isoToDateTimeLocal(event.endAt, timezone),
      location: event.location ?? '',
      allDay: event.allDay,
    })),
  };
}

function dueLabel(task: FeedTask, timezone: string, nowKey: string): string {
  if (task.dueAt) return formatEventWhen(task.dueAt, { timezone, nowKey });
  if (task.dueDate) return `${relativeDayLabel(task.dueDate, nowKey, timezone, true)} 截止`;
  return task.dueText || '';
}

function HighlightedText({ text, highlight }: { text: string; highlight: string | null }) {
  if (!highlight) return <>{text}</>;
  const needle = highlight.toLowerCase();
  const haystack = text.toLowerCase();
  const index = haystack.indexOf(needle);
  if (index < 0 || !needle) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="evidence-mark">{text.slice(index, index + highlight.length)}</mark>
      {text.slice(index + highlight.length)}
    </>
  );
}

function PreviewValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (!value.length) return <span className="muted">（空）</span>;
    return <>{value.map(String).join('、')}</>;
  }
  if (value === null || value === undefined || value === '') return <span className="muted">（空）</span>;
  return <>{String(value)}</>;
}

function EvidenceToggle({
  evidence,
  active,
  onToggle,
}: {
  evidence: string | null;
  active: boolean;
  onToggle: () => void;
}) {
  if (!evidence) return null;
  return (
    <button className="evidence-btn" type="button" aria-expanded={active} onClick={onToggle}>
      {active ? '收起依据' : '看原文依据'}
    </button>
  );
}

export default function CardDetailModal({
  cardId,
  timezone,
  nowKey,
  refreshSignal,
  onClose,
  onTagClick,
  onNotice,
  onMutated,
}: Props) {
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [mode, setMode] = useState<'read' | 'edit'>('read');
  const [edit, setEdit] = useState<EditState | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [preview, setPreview] = useState<ReprocessPreview | null>(null);
  const [selectedTasks, setSelectedTasks] = useState<number[]>([]);
  const [selectedEvents, setSelectedEvents] = useState<number[]>([]);
  const [evidenceKey, setEvidenceKey] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const rawRef = useRef<HTMLDivElement>(null);
  const mutatedRef = useRef(onMutated);
  mutatedRef.current = onMutated;
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setActionError('');
    setMode('read');
    setEdit(null);
    setPreview(null);
    setConfirmClose(false);
    setEvidenceKey(null);
    setHighlight(null);
    setDetail((previous) => (previous?.id === cardId ? previous : null));
    (async () => {
      try {
        const response = await api<{ card: CardDetail }>(`/api/v1/cards/${cardId}`);
        if (cancelled) return;
        setDetail(response.card);
      } catch (error) {
        if (!cancelled) setLoadError(errorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cardId, refreshSignal]);

  useEffect(() => {
    if (!detail || detail.state !== 'generating') return;
    const timer = window.setInterval(async () => {
      try {
        const response = await api<{ card: CardDetail }>(`/api/v1/cards/${cardId}`);
        setDetail(response.card);
        if (response.card.state !== 'generating') mutatedRef.current();
      } catch {
        // The outer surface already shows the fallback raw card; polling errors are not disruptive.
      }
    }, 1100);
    return () => window.clearInterval(timer);
  }, [detail?.state, cardId]);

  const rawVersions = useMemo(
    () => (detail?.revisions ?? []).filter((revision) => Boolean(revision.appliedAt)),
    [detail?.revisions],
  );

  useEffect(() => {
    if (mode !== 'edit' && !preview) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('.sheet')?.scrollTo({ top: 0, behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode, preview]);

  function requestClose() {
    if (confirmClose) return;
    if (mode === 'edit') {
      setConfirmClose(true);
      return;
    }
    if (preview) {
      setPreview(null);
      return;
    }
    onClose();
  }

  async function refreshAfterMutation(data: { changeId?: string; label?: string; removed?: boolean }) {
    mutatedRef.current(data);
  }

  async function handleToggleTask(task: FeedTask) {
    if (!detail || busyKey) return;
    setBusyKey(`task:${task.id}`);
    setActionError('');
    try {
      const response = await api<{ changeId: string; card: FeedCard }>(`/api/v1/tasks/${task.id}`, {
        method: 'PATCH',
        json: { done: !task.done },
      });
      setDetail((previous) => (previous ? { ...previous, ...response.card } : previous));
      await refreshAfterMutation({ changeId: response.changeId, label: task.done ? '已恢复待办' : '已完成待办' });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleResolve(decision: DecisionRecord, optionIndex: number) {
    if (!detail || busyKey) return;
    setBusyKey(`decision:${optionIndex}`);
    setActionError('');
    try {
      const response = await api<{ changeId: string; card: CardDetail; outcome: string }>(`/api/v1/decisions/${decision.id}`, {
        method: 'PATCH',
        json: { action: 'resolve', optionIndex },
      });
      setDetail(response.card);
      const label = response.outcome === 'dismissed' ? '已保留为普通卡片' : '已处理待决定';
      await refreshAfterMutation({ changeId: response.changeId, label });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReset(field: MetadataField, label: string) {
    if (!detail || busyKey) return;
    setBusyKey(`reset:${field}`);
    setActionError('');
    try {
      const response = await api<{ changeId: string; card: CardDetail }>(`/api/v1/cards/${cardId}/reset-field`, {
        method: 'POST',
        json: { field },
      });
      setDetail(response.card);
      await refreshAfterMutation({ changeId: response.changeId, label: `已恢复${label}的 AI 建议` });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  function beginEdit() {
    if (!detail) return;
    setActionError('');
    setEdit(initEdit(detail, timezone));
    setMode('edit');
  }

  function cancelEdit() {
    setEdit(null);
    setMode('read');
    setActionError('');
    setConfirmClose(false);
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!detail || !edit || saving) return;
    setSaving(true);
    setActionError('');
    try {
      const tags = Array.from(new Set(edit.tagsText.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean)));
      const keyPoints = edit.keyPointsText.split(/\n+/).map((point) => point.trim()).filter(Boolean);
      const response = await api<{ changeId: string; card: CardDetail }>(`/api/v1/cards/${cardId}`, {
        method: 'PATCH',
        json: {
          baseVersion: detail.version,
          title: edit.title,
          summary: edit.summary,
          tags,
          keyPoints,
          tasks: edit.tasks.filter((task) => task.text.trim()).map((task) => ({
            id: task.id,
            text: task.text,
            dueAt: task.dueAt || null,
            dueDate: task.dueAt ? null : (task.dueDate || null),
            dueText: task.dueText,
          })),
          events: edit.events.filter((item) => item.title.trim()).map((item) => ({
            id: item.id,
            title: item.title,
            startAt: item.startAt || null,
            endAt: item.endAt || null,
            location: item.location || null,
            allDay: item.allDay,
          })),
        },
      });
      setDetail(response.card);
      setEdit(null);
      setMode('read');
      await refreshAfterMutation({ changeId: response.changeId, label: '已保存修改' });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!detail || busyKey) return;
    setBusyKey('delete');
    setActionError('');
    try {
      const response = await api<{ changeId: string }>(`/api/v1/cards/${cardId}`, { method: 'DELETE' });
      await refreshAfterMutation({ changeId: response.changeId, label: '已移至回收站', removed: true });
    } catch (error) {
      setActionError(errorMessage(error));
      setBusyKey(null);
    }
  }

  async function handleRetry() {
    if (!detail || busyKey) return;
    setBusyKey('retry');
    setActionError('');
    try {
      await api(`/api/v1/cards/${cardId}/retry`, { method: 'POST' });
      setDetail((previous) => (previous ? { ...previous, state: 'generating', errorMessage: null } : previous));
      mutatedRef.current();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReprocess() {
    if (!detail || busyKey) return;
    setBusyKey('reprocess');
    setActionError('');
    try {
      const response = await api<{ preview: ReprocessPreview }>(`/api/v1/cards/${cardId}/reprocess`, { method: 'POST' });
      setPreview(response.preview);
      setSelectedTasks([]);
      setSelectedEvents([]);
      setEvidenceKey(null);
      setHighlight(null);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApplyPreview() {
    if (!detail || !preview || busyKey) return;
    setBusyKey('apply-preview');
    setActionError('');
    try {
      const response = await api<{ changeId: string; card: CardDetail }>(
        `/api/v1/cards/${cardId}/revisions/${preview.revisionId}/apply`,
        { method: 'POST', json: { addTaskIndexes: selectedTasks, addEventIndexes: selectedEvents } },
      );
      setDetail(response.card);
      setPreview(null);
      await refreshAfterMutation({ changeId: response.changeId, label: '已采用新的整理结果' });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRestoreRevision(revId: string) {
    if (!detail || busyKey) return;
    setBusyKey(`restore:${revId}`);
    setActionError('');
    try {
      const response = await api<{ changeId: string; card: CardDetail }>(
        `/api/v1/cards/${cardId}/revisions/${revId}/restore`,
        { method: 'POST' },
      );
      setDetail(response.card);
      await refreshAfterMutation({ changeId: response.changeId, label: '已恢复旧版整理结果' });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusyKey(null);
    }
  }

  function toggleEvidence(key: string, evidence: string) {
    if (evidenceKey === key) {
      setEvidenceKey(null);
      setHighlight(null);
    } else {
      setEvidenceKey(key);
      setHighlight(evidence);
    }
  }

  function updateEditTask(index: number, patch: Partial<EditTaskState>) {
    setEdit((previous) => previous ? { ...previous, tasks: previous.tasks.map((item, i) => (i === index ? { ...item, ...patch } : item)) } : previous);
  }

  function updateEditEvent(index: number, patch: Partial<EditEventState>) {
    setEdit((previous) => previous ? { ...previous, events: previous.events.map((item, i) => (i === index ? { ...item, ...patch } : item)) } : previous);
  }

  function toggleSelected(list: number[], value: number, setter: (next: number[]) => void) {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value].sort((a, b) => a - b));
  }

  const stateKicker =
    detail?.state === 'generating' ? '整理中' :
    detail?.state === 'failed' ? '整理失败' :
    detail?.state === 'needs_decision' ? '待决定' :
    detail?.state === 'trashed' ? '回收站' : '卡片详情';

  return (
    <Modal onClose={requestClose} label="卡片详情">
      <div className="sheet-head">
        <span className="sheet-kicker">{stateKicker}</span>
        <button className="icon-btn" type="button" aria-label="关闭" data-autofocus onClick={requestClose}>
          <CloseIcon />
        </button>
      </div>

      {loading && !detail && (
        <div className="sheet-loading" role="status">正在打开卡片…</div>
      )}
      {loadError && !detail && (
        <div className="sheet-empty">
          <p>{loadError}</p>
          <button className="btn" type="button" onClick={onClose}>关闭</button>
        </div>
      )}
      {actionError && <div className="inline-error" role="alert">{actionError}</div>}

      {confirmClose && (
        <div className="confirm-banner" role="alert">
          <span>还有未保存的修改。</span>
          <div className="confirm-actions">
            <button type="button" className="btn btn-small" onClick={() => setConfirmClose(false)}>继续编辑</button>
            <button type="button" className="btn btn-small danger-text" onClick={onClose}>放弃并关闭</button>
          </div>
        </div>
      )}

      {detail && (
        <>
          {preview ? (
            <div className="preview-view">
              <h2 className="sheet-title">先看看有什么变化</h2>
              <p className="sheet-summary">当前内容还不会改变。确认后才会采用这一版；旧版本仍保留。</p>
              {!preview.fields.length && !preview.newTasks.length && !preview.newEvents.length ? (
                <div className="soft-note">没有发现需要更改的内容。</div>
              ) : null}
              {!!preview.fields.length && (
                <div className="diff-list">
                  {preview.fields.map((change) => (
                    <div className="diff-row" key={change.field}>
                      <div className="diff-label">
                        {change.label}
                        {change.locked && <span className="locked-mark">你改过，已保留</span>}
                      </div>
                      {change.locked ? (
                        <div className="diff-current"><PreviewValue value={change.from} /></div>
                      ) : (
                        <>
                          <div className="diff-old"><span>现在</span><PreviewValue value={change.from} /></div>
                          <div className="diff-new"><span>新版</span><PreviewValue value={change.to} /></div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {(preview.newTasks.length > 0 || preview.newEvents.length > 0) && (
                <div className="new-actions">
                  <div className="section-title">候选发现的新行动</div>
                  <p className="field-hint">不会自动加入安排，勾选后才会添加。</p>
                  {preview.newTasks.map(({ index, task }) => (
                    <label className="check-row" key={`new-task-${index}`}>
                      <input
                        type="checkbox"
                        checked={selectedTasks.includes(index)}
                        onChange={() => toggleSelected(selectedTasks, index, setSelectedTasks)}
                      />
                      <span>待办 · {task.text}</span>
                    </label>
                  ))}
                  {preview.newEvents.map(({ index, event }) => (
                    <label className="check-row" key={`new-event-${index}`}>
                      <input
                        type="checkbox"
                        checked={selectedEvents.includes(index)}
                        onChange={() => toggleSelected(selectedEvents, index, setSelectedEvents)}
                      />
                      <span>日程 · {event.title}{event.start_at ? ` · ${formatEventWhen(event.start_at, { timezone, nowKey, allDay: event.all_day })}` : ''}</span>
                    </label>
                  ))}
                </div>
              )}
              <p className="preserve-note">原有 {preview.preservedActions.tasks} 条待办、{preview.preservedActions.events} 条日程不会因重新整理而改变。</p>
              <div className="sheet-actions">
                <button type="button" className="btn btn-primary" disabled={busyKey === 'apply-preview'} onClick={handleApplyPreview}>
                  {busyKey === 'apply-preview' ? '正在采用…' : '采用这一版'}
                </button>
                <button type="button" className="btn" onClick={() => setPreview(null)}>保持当前</button>
              </div>
            </div>
          ) : mode === 'edit' && edit ? (
            <form className="edit-form" onSubmit={saveEdit}>
              <div className="field">
                <label htmlFor="edit-title">标题</label>
                <input id="edit-title" value={edit.title} maxLength={32} onChange={(event) => setEdit({ ...edit, title: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="edit-summary">摘要</label>
                <textarea id="edit-summary" rows={2} value={edit.summary} maxLength={100} onChange={(event) => setEdit({ ...edit, summary: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="edit-tags">标签</label>
                <input id="edit-tags" value={edit.tagsText} placeholder="用逗号分隔，最多 4 个" onChange={(event) => setEdit({ ...edit, tagsText: event.target.value })} />
                <span className="field-hint">每个标签最多 12 字。</span>
              </div>
              <div className="field">
                <label htmlFor="edit-keypoints">关键点</label>
                <textarea id="edit-keypoints" rows={3} value={edit.keyPointsText} placeholder="每行一条，最多 3 条" onChange={(event) => setEdit({ ...edit, keyPointsText: event.target.value })} />
                <span className="field-hint">每行一条，最多 3 条；没有可以留空。</span>
              </div>

              <div className="edit-section-head">
                <h3>待办</h3>
                <button type="button" className="link-action" disabled={edit.tasks.length >= 5} onClick={() => setEdit({ ...edit, tasks: [...edit.tasks, { text: '', dueAt: '', dueDate: '', dueText: null }] })}>＋ 添加待办</button>
              </div>
              {edit.tasks.length === 0 && <p className="field-hint">没有待办。</p>}
              {edit.tasks.map((task, index) => (
                <div className="edit-item" key={task.id ?? `new-task-${index}`}>
                  <div className="edit-item-head">
                    <span>待办 {index + 1}</span>
                    <button type="button" className="link-action danger-text" onClick={() => setEdit({ ...edit, tasks: edit.tasks.filter((_item, i) => i !== index) })}>移除</button>
                  </div>
                  <input aria-label={`待办 ${index + 1} 内容`} value={task.text} placeholder="要做什么" maxLength={80} onChange={(event) => updateEditTask(index, { text: event.target.value })} />
                  <div className="edit-two">
                    <label><span>截止日期</span><input type="date" value={task.dueDate} disabled={Boolean(task.dueAt)} onChange={(event) => updateEditTask(index, { dueDate: event.target.value })} /></label>
                    <label><span>具体时间</span><input type="datetime-local" value={task.dueAt} onChange={(event) => updateEditTask(index, { dueAt: event.target.value, dueDate: event.target.value ? '' : task.dueDate })} /></label>
                  </div>
                </div>
              ))}

              <div className="edit-section-head">
                <h3>日程</h3>
                <button type="button" className="link-action" disabled={edit.events.length >= 3} onClick={() => setEdit({ ...edit, events: [...edit.events, { title: '', startAt: '', endAt: '', location: '', allDay: false }] })}>＋ 添加日程</button>
              </div>
              {edit.events.length === 0 && <p className="field-hint">没有日程。</p>}
              {edit.events.map((item, index) => (
                <div className="edit-item" key={item.id ?? `new-event-${index}`}>
                  <div className="edit-item-head">
                    <span>日程 {index + 1}</span>
                    <button type="button" className="link-action danger-text" onClick={() => setEdit({ ...edit, events: edit.events.filter((_entry, i) => i !== index) })}>移除</button>
                  </div>
                  <input aria-label={`日程 ${index + 1} 标题`} value={item.title} placeholder="日程标题" maxLength={60} onChange={(event) => updateEditEvent(index, { title: event.target.value })} />
                  <div className="edit-two">
                    <label><span>开始</span><input type="datetime-local" value={item.startAt} onChange={(event) => updateEditEvent(index, { startAt: event.target.value })} /></label>
                    <label><span>结束（可空）</span><input type="datetime-local" value={item.endAt} onChange={(event) => updateEditEvent(index, { endAt: event.target.value })} /></label>
                  </div>
                  <input aria-label={`日程 ${index + 1} 地点`} value={item.location} placeholder="地点（可空）" maxLength={80} onChange={(event) => updateEditEvent(index, { location: event.target.value })} />
                  <label className="check-row compact"><input type="checkbox" checked={item.allDay} onChange={(event) => updateEditEvent(index, { allDay: event.target.checked })} /><span>全天</span></label>
                </div>
              ))}

              <div className="edit-actions">
                <button type="button" className="btn" disabled={saving} onClick={cancelEdit}>取消</button>
                <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? '正在保存…' : '保存'}</button>
              </div>
            </form>
          ) : (
            <div className="detail-read">
              {detail.state === 'generating' && (
                <div className="state-note generating" role="status"><span className="status-dot breathing" />原文已保存，正在生成标题、摘要与结构件…</div>
              )}
              {detail.state === 'failed' && (
                <div className="state-note failed" role="alert">
                  <div><strong>整理没有完成</strong><br />原文仍然完整保留。{detail.errorMessage ? `原因：${detail.errorMessage}` : ''}</div>
                  <button type="button" className="btn btn-small" disabled={busyKey === 'retry'} onClick={handleRetry}>{busyKey === 'retry' ? '正在重试…' : '重试整理'}</button>
                </div>
              )}

              <div className="detail-title-row">
                <h2 className="sheet-title" id="detail-title">{detail.title}</h2>
                {detail.state === 'organized' || detail.state === 'needs_decision' ? (
                  <button type="button" className="btn btn-small btn-primary" onClick={beginEdit}><EditIcon width={16} height={16} />编辑</button>
                ) : null}
              </div>
              {detail.lockedFields.includes('title') && (
                <div className="edited-row"><span>标题已手动修改</span><button type="button" onClick={() => handleReset('title', '标题')}>恢复 AI 建议</button></div>
              )}
              <p className="sheet-summary">{detail.summary}</p>
              {detail.lockedFields.includes('summary') && (
                <div className="edited-row"><span>摘要已手动修改</span><button type="button" onClick={() => handleReset('summary', '摘要')}>恢复 AI 建议</button></div>
              )}
              {detail.tags.length > 0 && (
                <div className="tags sheet-tags">
                  {detail.tags.map((tag) => (
                    <button className="tag tag-btn" type="button" key={tag} onClick={() => onTagClick(tag)}>#{tag}</button>
                  ))}
                </div>
              )}
              {detail.lockedFields.includes('tags') && (
                <div className="edited-row"><span>标签已手动修改</span><button type="button" onClick={() => handleReset('tags', '标签')}>恢复 AI 建议</button></div>
              )}

              {detail.decision && detail.decision.status === 'pending' && (
                <div className="sheet-decision">
                  <h3 className="decision-question">{detail.decision.question}</h3>
                  <p className="decision-reason">{detail.decision.reason}</p>
                  <div className="options">
                    {detail.decision.options.map((option, index) => (
                      <button
                        key={`${option.value}-${index}`}
                        type="button"
                        className={`option-btn ${option.value === 'ignore' ? 'quiet' : ''}`}
                        disabled={busyKey !== null}
                        onClick={() => handleResolve(detail.decision!, index)}
                      >
                        <span>{busyKey === `decision:${index}` ? '正在处理…' : option.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(detail.events.length > 0 || detail.tasks.length > 0) && (
                <div className="facets detail-facets">
                  {detail.events.map((event) => {
                    const evidence = detail.evidenceByEvent[event.id]?.evidence ?? null;
                    const key = `event:${event.id}`;
                    return (
                      <div className="facet" key={event.id}>
                        <span className="facet-label">日程</span>
                        <div className="facet-body">
                          {event.title && event.title !== detail.title ? <div className="event-title">{event.title}</div> : null}
                          <div className="facet-line">
                            <span className="facet-time">{event.startAt ? formatEventWhen(event.startAt, { timezone, nowKey, allDay: event.allDay }) : '时间未定'}</span>
                            {event.location && <span className="facet-sub"> · {event.location}</span>}
                          </div>
                          <div className="evidence-area">
                            <EvidenceToggle evidence={evidence} active={evidenceKey === key} onToggle={() => evidence && toggleEvidence(key, evidence)} />
                            {evidenceKey === key && evidence && <blockquote className="evidence-quote">{evidence}</blockquote>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {detail.tasks.map((task) => {
                    const evidence = detail.evidenceByTask[task.id]?.evidence ?? null;
                    const key = `task:${task.id}`;
                    const due = dueLabel(task, timezone, nowKey);
                    return (
                      <div className="facet" key={task.id}>
                        <span className="facet-label task">待办</span>
                        <div className="facet-body">
                          <div className="task-line">
                            <button
                              type="button"
                              className="check"
                              aria-pressed={task.done}
                              aria-label={`${task.done ? '恢复待办' : '完成待办'}：${task.text}`}
                              disabled={busyKey === `task:${task.id}`}
                              onClick={() => handleToggleTask(task)}
                            >
                              {task.done && <CheckIcon width={12} height={12} />}
                            </button>
                            <span className={`task-text ${task.done ? 'done' : ''}`}>
                              {task.text}
                              {due && <span className="task-due">{due}</span>}
                            </span>
                          </div>
                          <div className="evidence-area">
                            <EvidenceToggle evidence={evidence} active={evidenceKey === key} onToggle={() => evidence && toggleEvidence(key, evidence)} />
                            {evidenceKey === key && evidence && <blockquote className="evidence-quote">{evidence}</blockquote>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {detail.keyPoints.length > 0 && (
                <>
                  <div className="sheet-section-label">
                    <span>关键点</span>
                    {detail.lockedFields.includes('key_points') && <button type="button" className="reset-inline" onClick={() => handleReset('key_points', '关键点')}>已手动修改 · 恢复 AI 建议</button>}
                  </div>
                  <ul className="key-points">
                    {detail.keyPoints.map((point, index) => <li key={index}>{point}</li>)}
                  </ul>
                </>
              )}

              <div className="raw-block" ref={rawRef}>
                <div className="raw-label">原文</div>
                <p className="raw-text"><HighlightedText text={detail.raw.text} highlight={highlight} /></p>
                <div className="raw-meta">来源：{sourceLabel(detail.raw.sourceChannel)} · {formatLocalStamp(detail.raw.capturedAt, timezone)}</div>
                <div className="raw-meta">
                  {detail.revision
                    ? `整理：${providerLabel(detail.revision.provider)} · ${formatLocalStamp(detail.revision.createdAt, timezone)}`
                    : '这张卡片还没有生成整理结果。'}
                  {detail.revision ? '。原文与整理分开保留，修改整理结果不会改动原文。' : ''}
                </div>
              </div>

              {rawVersions.length > 0 && (
                <details className="history-box">
                  <summary>历史版本（{rawVersions.length}）</summary>
                  <div className="history-list">
                    {rawVersions.map((revision) => (
                      <div className="history-row" key={revision.id}>
                        <div>
                          <div className="history-title">第 {revision.revisionNo} 版 · {providerLabel(revision.provider)}</div>
                          <div className="history-meta">{formatLocalStamp(revision.createdAt, timezone)}{revision.active ? ' · 当前使用' : ''}</div>
                        </div>
                        {!revision.active && (
                          <button type="button" className="btn btn-small" disabled={busyKey === `restore:${revision.id}`} onClick={() => handleRestoreRevision(revision.id)}>
                            {busyKey === `restore:${revision.id}` ? '恢复中…' : '恢复此版'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <p className="field-hint">恢复版本只更换 AI 元数据；原文、你的修改以及待办/日程状态不受影响。</p>
                </details>
              )}

              <div className="sheet-actions detail-actions">
                {detail.state === 'trashed' ? (
                  <span className="field-hint">这张卡片在回收站中，可在回收站恢复；原文与版本仍然保留。</span>
                ) : (detail.state === 'organized' || detail.state === 'needs_decision') ? (
                  <>
                    <button type="button" className="text-action" disabled={busyKey === 'reprocess'} onClick={handleReprocess}>
                      <RefreshIcon width={15} height={15} />{busyKey === 'reprocess' ? '正在生成候选…' : '重新整理'}
                    </button>
                    <button type="button" className="text-action danger-text" disabled={busyKey === 'delete'} onClick={handleDelete}>
                      {busyKey === 'delete' ? '正在移入回收站…' : '移至回收站'}
                    </button>
                  </>
                ) : (
                  <>
                    <span />
                    <button type="button" className="text-action danger-text" disabled={busyKey === 'delete'} onClick={handleDelete}>
                      {busyKey === 'delete' ? '正在移入回收站…' : '移至回收站'}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
