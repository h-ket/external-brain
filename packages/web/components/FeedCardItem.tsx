'use client';

import { formatEventWhen, relativeDayLabel } from '@external-brain/core/time';
import type { FeedCard, FeedTask } from '@external-brain/core/types';
import { CheckIcon, ChevronRightIcon } from './Icons';

function normalizeForCompare(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function shouldShowSummary(card: FeedCard): boolean {
  if (card.state === 'generating' || card.state === 'failed') return false;
  const raw = card.summary.trim();
  if (!raw) return false;
  if (!card.events.length && !card.tasks.length) return true;
  let rest = normalizeForCompare(raw);
  const remove = (token: string | null | undefined) => {
    if (!token) return;
    const normalized = normalizeForCompare(token);
    if (normalized.length >= 2) rest = rest.split(normalized).join('');
  };
  remove(card.title);
  for (const event of card.events) {
    remove(event.title);
    remove(event.location);
  }
  for (const task of card.tasks) remove(task.text);
  for (const filler of ['需要处理', '需要', '记得', '安排', '今天', '明天', '日程', '待办', '截止', '进行', '处理', '已完成']) {
    rest = rest.split(normalizeForCompare(filler)).join('');
  }
  return rest.length > 0;
}

function taskDue(task: FeedTask, timezone: string, nowKey: string): string {
  if (task.dueAt) return formatEventWhen(task.dueAt, { timezone, nowKey });
  if (task.dueDate) return `${relativeDayLabel(task.dueDate, nowKey, timezone, true)} 截止`;
  return '';
}

export default function FeedCardItem({
  card,
  timezone,
  nowKey,
  onOpen,
  onTag,
  onToggleTask,
  onRetry,
  busyTaskId,
}: {
  card: FeedCard;
  timezone: string;
  nowKey: string;
  onOpen: (id: string) => void;
  onTag: (tag: string) => void;
  onToggleTask: (task: FeedTask) => void;
  onRetry: (id: string) => void;
  busyTaskId: string | null;
}) {
  const ready = card.state === 'organized' || card.state === 'needs_decision';
  const openUndoneTasks = card.tasks.filter((task) => !task.done);
  const shownTasks = openUndoneTasks.slice(0, 2);
  const extraTasks = openUndoneTasks.length - shownTasks.length;
  const events = card.events.filter((event) => Boolean(event.startAt));
  const handleOpen = () => onOpen(card.id);

  return (
    <article
      className={`card ${ready ? '' : 'card-unready'}`}
      data-card-id={card.id}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest('button, a, input, textarea')) return;
        handleOpen();
      }}
    >
      {(card.state === 'needs_decision' || card.state === 'generating' || card.state === 'failed') && (
        <div className="card-head">
          {card.state === 'needs_decision' && <span className="status amber"><span className="status-dot" />待决定</span>}
          {card.state === 'generating' && <span className="status generating"><span className="status-dot breathing" />整理中…</span>}
          {card.state === 'failed' && (
            <>
              <span className="status error"><span className="status-dot" />整理失败</span>
              <button
                type="button"
                className="card-retry"
                onClick={(event) => {
                  event.stopPropagation();
                  onRetry(card.id);
                }}
              >
                重试
              </button>
            </>
          )}
        </div>
      )}
      {!ready ? (
        <h2 className="card-title">
          <button type="button" className="card-title-btn card-raw-title" onClick={handleOpen} aria-label="打开卡片查看原文">
            <span className="clamp-two">{card.rawPreview}</span>
            <ChevronRightIcon className="card-chevron" width={18} height={18} />
          </button>
        </h2>
      ) : (
        <>
          <h2 className="card-title">
            <button type="button" className="card-title-btn" onClick={handleOpen} aria-label={`打开卡片：${card.title}`}>
              <span>{card.title}</span>
              <ChevronRightIcon className="card-chevron" width={18} height={18} />
            </button>
          </h2>
          {(events.length > 0 || shownTasks.length > 0) && (
            <div className="card-structs">
              {events.map((event) => (
                <div className="struct-row event-row" key={event.id}>
                  <span className="struct-kicker">日程</span>
                  <span className="struct-main">
                    <span className="facet-time">{formatEventWhen(event.startAt, { timezone, nowKey, allDay: event.allDay })}</span>
                    {event.title && event.title !== card.title ? <span className="struct-title"> {event.title}</span> : null}
                    {event.location ? <span className="facet-sub"> · {event.location}</span> : null}
                  </span>
                </div>
              ))}
              {shownTasks.map((task) => {
                const due = taskDue(task, timezone, nowKey);
                return (
                  <div className="struct-row task-struct" key={task.id}>
                    <button
                      type="button"
                      className={`check ${task.done ? 'checked' : ''}`}
                      aria-pressed={task.done}
                      aria-label={`完成待办：${task.text}`}
                      disabled={busyTaskId === task.id}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleTask(task);
                      }}
                    >
                      {task.done && <CheckIcon width={12} height={12} />}
                    </button>
                    <span className={`task-text ${task.done ? 'done' : ''}`}>
                      {task.text}
                      {due && <span className="task-due">{due}</span>}
                    </span>
                  </div>
                );
              })}
              {extraTasks > 0 && <div className="extra-tasks">还有 {extraTasks} 项待办，点开查看</div>}
            </div>
          )}
          {shouldShowSummary(card) && <p className="card-summary">{card.summary}</p>}
          {card.tags.length > 0 && (
            <div className="tags">
              {card.tags.map((tag) => (
                <button
                  className="tag tag-btn"
                  type="button"
                  key={tag}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTag(tag);
                  }}
                  aria-label={`搜索标签：${tag}`}
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </article>
  );
}
