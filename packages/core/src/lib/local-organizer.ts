import {
  addDaysKey,
  cnWeekdayShort,
  dateKeyInTz,
  monthDayLabel,
  parseChineseWhen,
  timeHM,
  todayKey,
  weekdayOfKey,
  zonedWallToIso,
} from './time';
import type { AiDecision, AiEvent, AiTask, DecisionOption, OrganizePayload, SoftLabel } from './types';

const TASK_CUE = /(记得|提醒我|别忘|不要忘|待办|截止|需要|务必|一定要|要去|得去)/;
const WEAK_TASK_CUE = /(要|得|准备|安排)/;
const EVENT_VERB = /(开会|会议|评审|约了|约饭|见面|参加|聚餐|吃饭|看展|上课|面试|出发|出发去|去医院|健身|跑步|打电话|看电影|演唱会|出差|赶飞机|坐车|培训|分享会|讨论会|复盘)/;
const ARRANGE_INTENT = /(安排|帮我|提醒|定个时间|找个时间|计划|预约|打算|想去|要去看)/;
const VAGUE = /(周末|下周|过两天|月底前?|找时间|尽快)/;
const OPEN_ENDED = /(改天|回头|以后|晚点|有空的时候|下次)/;
const EXTERNAL_NOISE = /(图书馆.*闭馆|发布了?一款|新闻报道|据悉|据报导|天气预报)/;
const CANCEL_OR_DONE = /(取消了|已经交了|已经完成|不用提醒|不用了|做完了)/;

function clampText(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(1, max - 1))}…`;
}

function cleanClauseEnd(value: string): string {
  return value.replace(/^[,，、\s]+|[,，、\s]+$/g, '').trim();
}

function stripLeadingTimeAndCue(clause: string): string {
  let text = clause;
  const prefixPatterns = [
    /^(请|麻烦|帮我|记得|提醒我|别忘了?|不要忘了?|待办[：:]\s*)/,
    /^(大后天|后天|明天|今天)/,
    /^(\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?|\d{1,2}月\d{1,2}[日号]?)/,
    /^(下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天](前|之前|以前)?/,
    /^(\d+|[一二两三四五六七八九十]+)天后/,
    /^(上午|早上|下午|晚上|中午|凌晨)?\s*(\d{1,2})[:：点时](\d{1,2}分?|半)?(前|之前|以前)?/,
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const pattern of prefixPatterns) {
      if (pattern.test(text)) {
        const next = text.replace(pattern, '').replace(/^[，,：:\s]+/, '').trim();
        if (next && next !== text) {
          text = next;
          changed = true;
        }
      }
    }
  }
  // Handle a date/time expression that is not at the very beginning.
  text = text
    .replace(/^在[^，,。]{1,24}?(?:前|之前)\s*/, '')
    .replace(/^(前|之前|以前)[，,\s]*/, '')
    .replace(/^(请|要|需要|得)\s*/, '')
    .replace(/^一定(要|得)?\s*/, '')
    .trim();
  return text || clause;
}

function extractLocation(clause: string): string | null {
  const match = /在([^，,。！？!?；;]{1,32}?(?:会议室|会议室里|办公室|公司|学校|医院|饭店|餐厅|酒店|门口|楼下|线上|教室|图书馆|咖啡馆|公园|家))/.exec(clause);
  if (!match) return null;
  return match[1].replace(/[里中]$/, '').slice(0, 80);
}

function makeEventTitle(clause: string, titleOfFallback: string): string {
  let title = clause;
  // Remove relative and absolute dates, weekdays, and clock expressions.
  title = title
    .replace(/(\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?|\d{1,2}月\d{1,2}[日号]?)/g, '')
    .replace(/(下下|下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]/g, '')
    .replace(/(今天|明天|后天|大后天|今晚|明晚|早上|上午|中午|下午|晚上|凌晨)/g, '')
    .replace(/(\d{1,2}[:：]\d{2}|\d{1,2}[点时](?:\d{1,2}分?|半)?)/g, '')
    .replace(/在[^，,。！？!?；;]{1,32}?(?:会议室|办公室|公司|学校|医院|饭店|餐厅|酒店|门口|楼下|线上|教室|图书馆|咖啡馆|公园|家)/g, '')
    .replace(/^[\s，,。:：-]+/, '')
    .replace(/^[去在到]+/, '')
    .replace(/^(开|举行|举办|召开|参加|有个|有一个|有场|有一场|一场|一次|一个)+/, '')
    .replace(/(开会|举行|举办|召开)$/, '')
    .replace(/^[，,。:：\s]+|[，,。:：\s]+$/g, '')
    .trim();
  if (!title) title = titleOfFallback;
  return clampText(title, 30);
}

function deriveTags(raw: string, hasTask: boolean, hasEvent: boolean, hasDecision: boolean): string[] {
  const out: string[] = [];
  const add = (tag: string) => {
    const clean = tag.replace(/[#\s]/g, '').slice(0, 12);
    if (clean && !out.includes(clean) && out.length < 4) out.push(clean);
  };
  for (const match of raw.matchAll(/#([^\s#，,。.!?！？]{1,12})/g)) add(match[1]);
  const rules: Array<[RegExp, string]> = [
    [/产品|需求|原型|评审/, '产品'],
    [/会议|开会|评审会|讨论会|分享会/, '会议'],
    [/想法|观点|原则|思考|觉得|思路/, '想法'],
    [/设计|交互|体验|界面|UI|UI\/UX/i, '设计'],
    [/文章|资料|读到|摘录|论文|课程|书里|书中/, '资料'],
    [/学习|课程|考试|报告|作业/, '学习'],
    [/项目|交付|排期|上线/, '项目'],
    [/工作|同事|客户|老板|公司/, '工作'],
    [/看展|展览|美术馆|博物馆/, '看展'],
    [/周末/, '周末'],
    [/健康|运动|跑步|健身|吃药|医院|睡眠/, '健康'],
    [/代码|开发|技术|程序|模型|AI|接口/i, '技术'],
    [/购物|买|猫|狗|家里|生活/, '生活'],
  ];
  for (const [pattern, tag] of rules) {
    if (pattern.test(raw)) add(tag);
  }
  if (hasEvent && !hasTask) add('日程');
  if (hasTask && !hasEvent) add('待办');
  if (!out.length) add(hasDecision ? '待决定' : '随手记');
  return out;
}

function optionsForWeekend(now: Date, tz: string): DecisionOption[] {
  const today = todayKey(tz, now);
  const weekday = weekdayOfKey(today);
  const satDelta = weekday === 6 ? 0 : (6 - weekday + 7) % 7;
  const sunday = addDaysKey(today, satDelta + 1);
  const saturday = addDaysKey(today, satDelta);
  const [sy, sm, sd] = saturday.split('-').map(Number);
  const [uy, um, ud] = sunday.split('-').map(Number);
  return [
    {
      label: `周六 ${monthDayLabel(saturday)} 14:00`,
      value: zonedWallToIso(sy, sm, sd, 14, 0, tz),
    },
    {
      label: `周日 ${monthDayLabel(sunday)} 10:00`,
      value: zonedWallToIso(uy, um, ud, 10, 0, tz),
    },
    { label: '暂不安排，只保留为想法', value: 'ignore' },
  ];
}

function optionsForNearVague(now: Date, tz: string): DecisionOption[] {
  const today = todayKey(tz, now);
  const tomorrow = addDaysKey(today, 1);
  const dayAfter = addDaysKey(today, 2);
  const [y1, m1, d1] = tomorrow.split('-').map(Number);
  const [y2, m2, d2] = dayAfter.split('-').map(Number);
  return [
    {
      label: `明天 ${monthDayLabel(tomorrow)} ${cnWeekdayShort(weekdayOfKey(tomorrow))} 10:00`,
      value: zonedWallToIso(y1, m1, d1, 10, 0, tz),
    },
    {
      label: `后天 ${monthDayLabel(dayAfter)} ${cnWeekdayShort(weekdayOfKey(dayAfter))} 15:00`,
      value: zonedWallToIso(y2, m2, d2, 15, 0, tz),
    },
    { label: '先不设时间，保留原文与卡片', value: 'ignore' },
  ];
}

/**
 * Deterministic no-key organizer. It covers the concrete, evidence-backed
 * cases in the seed set and deliberately leaves unclear language as a plain
 * card rather than guessing dates. Real DeepSeek output goes through the
 * exact same schema/evidence validation.
 */
export function localOrganize(rawText: string, now: Date, tz: string): OrganizePayload {
  const raw = rawText.trim();
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  const clauses = raw
    .split(/[，,。！？!?；;\n]+/)
    .map(cleanClauseEnd)
    .filter(Boolean);
  const firstClause = clauses[0] || oneLine;
  const urlOnly = /^https?:\/\/[^\s]+$/i.test(raw);

  if (urlOnly) {
    let host = '链接';
    try {
      host = new URL(raw).hostname.replace(/^www\./, '');
    } catch {
      // Keep the generic fallback label.
    }
    return {
      schema_version: '0.1',
      title: clampText(host, 32),
      summary: clampText(`保存的链接：${raw}`, 100),
      soft_label: 'reference',
      tags: ['链接'],
      key_points: [],
      tasks: [],
      events: [],
      decision: null,
    };
  }

  const tasks: AiTask[] = [];
  const events: AiEvent[] = [];
  const usedActionClauses = new Set<string>();

  // 1) Explicit, evidence-backed events.
  for (const clause of clauses) {
    if (EVENT_VERB.test(clause) === false) continue;
    if (CANCEL_OR_DONE.test(clause) || EXTERNAL_NOISE.test(clause)) continue;
    if (/^(如果|假如|假设|要是)/.test(clause)) continue;
    if (/提醒我|记得|别忘/.test(clause) && !EVENT_VERB.test(clause.replace(/吃药|买|交|提交|发/g, ''))) {
      // "提醒我下午三点吃药" is a reminder/task, not a meeting.
      if (/提醒我.*(吃药|买|交|提交|发)/.test(clause)) continue;
    }
    const parsed = parseChineseWhen(clause, now, tz);
    if (parsed.vague || !parsed.dateKey || parsed.hour === null) continue;
    const [y, m, d] = parsed.dateKey.split('-').map(Number);
    const startAt = zonedWallToIso(y, m, d, parsed.hour, parsed.minute ?? 0, tz);
    const location = extractLocation(clause);
    const title = makeEventTitle(clause, firstClause);
    events.push({
      title,
      start_text: parsed.matched || null,
      start_at: startAt,
      end_text: null,
      end_at: null,
      all_day: false,
      location,
      participants: [],
      evidence: clause.slice(0, 160),
      confidence: 0.78,
    });
    usedActionClauses.add(clause);
  }

  // 2) Explicit tasks / reminders.
  for (const clause of clauses) {
    if (usedActionClauses.has(clause)) continue;
    if (EXTERNAL_NOISE.test(clause) || CANCEL_OR_DONE.test(clause)) continue;
    if (/^(如果|假如|假设|要是)/.test(clause)) continue;
    const strongCue = TASK_CUE.test(clause);
    const deadlineTask = /前.*(把|将).*(交|发|提交|完成|准备|给)/.test(clause);
    const weakCue = WEAK_TASK_CUE.test(clause) && !/周末.*(想去|去).*(看展|玩)/.test(clause);
    const isExternalReference = /(这篇文章|资料|作者|研究表明|据说|新闻)/.test(clause);
    if (!(strongCue || deadlineTask || (weakCue && /(整理|完成|提交|发送|交给|买|准备|联系)/.test(clause)))) continue;
    if (isExternalReference && !/提醒我|记得|帮我/.test(clause)) continue;
    if (/准备.*(好看|一下)/.test(clause)) continue;
    let text = stripLeadingTimeAndCue(clause);
    text = text.replace(/[。.!！？?]+$/g, '').trim();
    if (!text) continue;
    if (events.length && /评审会|会议/.test(clause) && /带上|准备/.test(clause) === false) continue;
    const parsed = parseChineseWhen(clause, now, tz);
    let dueDate: string | null = null;
    let dueAt: string | null = null;
    let dueText: string | null = null;
    if (parsed.dateKey) {
      if (parsed.hour !== null) {
        const [y, m, d] = parsed.dateKey.split('-').map(Number);
        dueAt = zonedWallToIso(y, m, d, parsed.hour, parsed.minute ?? 0, tz);
        dueText = parsed.matched || null;
      } else {
        dueDate = parsed.dateKey;
        dueText = parsed.matched || null;
      }
    } else if (parsed.vague) {
      dueText = parsed.vague ? parsed.matched : null;
    }
    tasks.push({
      text: clampText(text, 80),
      due_text: dueText ? clampText(dueText, 40) : null,
      due_date: dueDate,
      due_at: dueAt,
      evidence: clause.slice(0, 160),
      confidence: 0.7,
    });
    usedActionClauses.add(clause);
  }

  // 3) Ambiguity decisions only when it really affects action.
  let decision: AiDecision | null = null;
  const vagueMatch = VAGUE.exec(raw);
  const openEndedMatch = OPEN_ENDED.exec(raw);
  const explicitEvent = events.length > 0;
  const explicitTimesInText = clauses.some((clause) => {
    const parsed = parseChineseWhen(clause, now, tz);
    return Boolean(parsed.dateKey && parsed.hour !== null && !parsed.vague);
  });

  if (vagueMatch && !explicitEvent && !explicitTimesInText && ARRANGE_INTENT.test(raw)) {
    const weekend = /周末/.test(raw);
    const hasTask = tasks.length > 0;
    decision = {
      type: 'ambiguous_time',
      question: hasTask ? '这条待办想什么时候提醒你？' : '想安排在什么时候？',
      reason: `原文只提到「${vagueMatch[0]}」，没有具体日期和时刻`,
      options: weekend ? optionsForWeekend(now, tz) : optionsForNearVague(now, tz),
    };
  } else if (!vagueMatch && !explicitEvent && !explicitTimesInText && /(要不要|该不该|是否要|需不需要)/.test(raw)) {
    decision = {
      type: 'unclear_intent',
      question: '这件事要不要当成待办？',
      reason: '原文在犹豫是否要去做，先由你决定',
      options: [
        { label: '记为待办', value: 'task' },
        { label: '只是想法或资料', value: 'reference' },
        { label: '暂不处理，只保留卡片', value: 'ignore' },
      ],
    };
  }

  // 4) Card metadata. For actionable cards keep summary short and avoid
  // repeating every time/location already shown in the structured row.
  const actionSummary = tasks.length
    ? `需要处理：${tasks[0].text}`
    : events.length
      ? `${events[0].title}${events[0].location ? ` · ${events[0].location}` : ''}`
      : null;
  const summary = clampText(actionSummary ?? oneLine, 100);
  let titleSource = events[0]?.title ?? tasks[0]?.text ?? firstClause;
  if (!events.length && !tasks.length) {
    titleSource = titleSource
      .replace(/^(突然想到|记一下|备忘|想法)[：:，,\s]*/, '')
      .replace(/[。.!！？?]+$/g, '')
      .trim() || firstClause;
  }
  const title = clampText(titleSource, 32) || '未命名记录';

  let softLabel: SoftLabel = 'unknown';
  if (events.length && tasks.length) softLabel = 'mixed';
  else if (events.length) softLabel = 'event';
  else if (tasks.length) softLabel = 'task';
  else if (/想法|觉得|应该|原则|观点|思考|想到/.test(raw)) softLabel = 'idea';
  else if (/文章|资料|摘录|来源|作者|读到/.test(raw) || raw.length > 120) softLabel = 'reference';
  else if (raw.length <= 3) softLabel = 'unknown';
  else softLabel = 'idea';

  const keyPoints =
    tasks.length || events.length || decision
      ? []
      : clauses
          .filter((clause) => clause !== firstClause || clauses.length === 1)
          .slice(0, 3)
          .map((clause) => clampText(clause, 80));

  return {
    schema_version: '0.1',
    title,
    summary,
    soft_label: softLabel,
    tags: deriveTags(raw, tasks.length > 0, events.length > 0, Boolean(decision)),
    key_points: keyPoints,
    tasks,
    events,
    decision,
  };
}
