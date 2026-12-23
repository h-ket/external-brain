export const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const WEEKDAY_CN = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAY_SHORT_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export const pad2 = (value: number) => String(value).padStart(2, '0');

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function formatterFor(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

export function getTzParts(date: Date, tz: string): ZonedParts {
  const values: Record<string, number> = {};
  for (const part of formatterFor(tz).formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour === 24 ? 0 : values.hour,
    minute: values.minute,
    second: values.second,
  };
}

export function dateKeyFromParts(parts: Pick<ZonedParts, 'year' | 'month' | 'day'>): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function dateKeyInTz(value: Date | string, tz: string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return dateKeyFromParts(getTzParts(date, tz));
}

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function weekdayOfKey(key: string): number {
  return new Date(`${key}T00:00:00Z`).getUTCDay();
}

export function cnWeekday(weekday: number): string {
  return WEEKDAY_CN[((weekday % 7) + 7) % 7];
}

export function cnWeekdayShort(weekday: number): string {
  return WEEKDAY_SHORT_CN[((weekday % 7) + 7) % 7];
}

export function addDaysKey(key: string, amount: number): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function diffDays(fromKey: string, toKey: string): number {
  return Math.round(
    (new Date(`${toKey}T00:00:00Z`).getTime() - new Date(`${fromKey}T00:00:00Z`).getTime()) / 86400000,
  );
}

export function getOffsetMinutes(date: Date, tz: string): number {
  const parts = getTzParts(date, tz);
  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const actual = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((wallAsUtc - actual) / 60000);
}

function offsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/** Formats a real instant as an ISO-8601 string carrying the app timezone offset. */
export function formatIsoWithOffset(dateInput: Date | string, tz: string): string {
  const date = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  const parts = getTzParts(date, tz);
  return `${dateKeyFromParts(parts)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}${offsetLabel(getOffsetMinutes(date, tz))}`;
}

/** Converts a wall-clock time in `tz` to an ISO string with the correct offset. */
export function zonedWallToIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): string {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = getOffsetMinutes(new Date(wallAsUtc), tz);
  let instant = wallAsUtc - offset * 60000;
  const refined = getOffsetMinutes(new Date(instant), tz);
  if (refined !== offset) {
    offset = refined;
    instant = wallAsUtc - offset * 60000;
  }
  return formatIsoWithOffset(new Date(instant), tz);
}

export function dateKeyToLocalIso(key: string, tz: string): string {
  const [year, month, day] = key.split('-').map(Number);
  return zonedWallToIso(year, month, day, 0, 0, tz);
}

/** Accepts datetime-local or a full ISO string and returns a normalized instant ISO. */
export function normalizeDateTimeInput(value: string | null | undefined, tz: string): string | null {
  const text = (value ?? '').trim();
  if (!text) return null;
  const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (local) {
    return zonedWallToIso(Number(local[1]), Number(local[2]), Number(local[3]), Number(local[4]), Number(local[5]), tz);
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error('无效的日期时间');
  return formatIsoWithOffset(date, tz);
}

/** Converts an instant ISO to a value accepted by <input type="datetime-local">. */
export function isoToDateTimeLocal(iso: string | null | undefined, tz: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = getTzParts(date, tz);
  return `${dateKeyFromParts(parts)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function timeHM(iso: string | null | undefined, tz: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = getTzParts(date, tz);
  return `${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function currentNow(): Date {
  const fixed = process.env.EB_FIXED_NOW;
  if (fixed) {
    const parsed = new Date(fixed);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

export function todayKey(tz: string, now: Date = new Date()): string {
  return dateKeyInTz(now, tz);
}

export function monthDayLabel(key: string): string {
  const [, month, day] = key.split('-').map(Number);
  return `${month}月${day}日`;
}

export function relativeDayLabel(isoOrKey: string, nowKey: string, tz: string, keyOnly = false): string {
  if (!isoOrKey) return '';
  const key = keyOnly || /^\d{4}-\d{2}-\d{2}$/.test(isoOrKey) ? isoOrKey : dateKeyInTz(isoOrKey, tz);
  const delta = diffDays(nowKey, key);
  if (delta === 0) return '今天';
  if (delta === 1) return '明天';
  if (delta === -1) return '昨天';
  const wd = cnWeekdayShort(weekdayOfKey(key));
  return `${monthDayLabel(key)} ${wd}`;
}

export function formatEventWhen(
  iso: string | null | undefined,
  options: { allDay?: boolean; nowKey?: string; timezone: string; now?: Date },
): string {
  if (!iso) return '';
  const { allDay = false, timezone } = options;
  const nowKey = options.nowKey ?? dateKeyInTz(options.now ?? new Date(), timezone);
  const key = dateKeyInTz(iso, timezone);
  const label = relativeDayLabel(key, nowKey, timezone, true);
  if (allDay) return label;
  return `${label} ${timeHM(iso, timezone)}`;
}

export function formatFullDate(key: string): string {
  return `${monthDayLabel(key)} · ${cnWeekday(weekdayOfKey(key))}`;
}

/** Parses only calendar-time phrases used by the deterministic local organizer. */
export interface ParsedChineseWhen {
  dateKey: string | null;
  hour: number | null;
  minute: number | null;
  vague: boolean;
  matched: string;
}

const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function parseSmallNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  if (text === '十') return 10;
  if (text.includes('十')) {
    const [left, right] = text.split('十');
    return (left ? CN_NUM[left] ?? 0 : 1) * 10 + (right ? CN_NUM[right] ?? 0 : 0);
  }
  return CN_NUM[text] ?? null;
}

function parseClock(text: string): { hour: number; minute: number } | null {
  const colon = /(上午|早上|下午|晚上|中午|凌晨)?\s*(\d{1,2})[:：](\d{2})/.exec(text);
  if (colon) {
    let hour = Number(colon[2]);
    const minute = Number(colon[3]);
    if ((colon[1] === '下午' || colon[1] === '晚上') && hour < 12) hour += 12;
    return hour >= 0 && hour < 24 && minute >= 0 && minute < 60 ? { hour, minute } : null;
  }
  const dotted = /(上午|早上|下午|晚上|中午|凌晨)?\s*(\d{1,2})[点时](?:(\d{1,2})分?|(半))?/.exec(text);
  if (!dotted) return null;
  const word = dotted[1] ?? '';
  let hour = parseSmallNumber(dotted[2]);
  if (hour === null) return null;
  const minute = dotted[4] === '半' ? 30 : dotted[3] ? Number(dotted[3]) : 0;
  if ((word === '下午' || word === '晚上') && hour < 12) hour += 12;
  if (word === '中午' && hour < 11) hour += 12;
  if (hour >= 0 && hour < 24 && minute >= 0 && minute < 60) return { hour, minute };
  return null;
}

/**
 * Small deterministic date reader for the no-key local provider. It returns
 * null when nothing calendar-like is present; it never invents a time for
 * expressions such as “周末” or “以后”.
 */
export function parseChineseWhen(text: string, now: Date, tz: string): ParsedChineseWhen {
  const today = todayKey(tz, now);
  const nowParts = getTzParts(now, tz);
  let dateKey: string | null = null;
  let matched = '';
  const setDate = (key: string, token: string) => {
    dateKey = key;
    matched = token;
  };

  const ymd = /(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?/.exec(text);
  const md = /(?:(\d{1,2})月(\d{1,2})[日号]?)/.exec(text);
  const absYmd = ymd && !/(\d{1,2}[:：]\d{2})/.test(ymd[0]);
  if (absYmd) {
    const rawKey = `${ymd[1]}-${pad2(Number(ymd[2]))}-${pad2(Number(ymd[3]))}`;
    if (isValidDateKey(rawKey)) setDate(rawKey, ymd[0]);
  } else if (md) {
    let y = nowParts.year;
    let key = `${y}-${pad2(Number(md[1]))}-${pad2(Number(md[2]))}`;
    if (!isValidDateKey(key)) key = '';
    if (key && key < today) {
      y += 1;
      key = `${y}-${pad2(Number(md[1]))}-${pad2(Number(md[2]))}`;
    }
    if (key) setDate(key, md[0]);
  }

  if (!dateKey) {
    const rel = /(今天|明天|后天|大后天)/.exec(text);
    if (rel) setDate(addDaysKey(today, { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[rel[1]] ?? 0), rel[1]);
  }
  if (!dateKey) {
    const days = /(\d+|[一二两三四五六七八九十]+)\s*天后/.exec(text);
    if (days) {
      const n = parseSmallNumber(days[1]);
      if (n !== null) setDate(addDaysKey(today, n), days[0]);
    }
  }
  if (!dateKey) {
    const week = /(下下|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(text);
    if (week) {
      const target = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }[week[2]] as number;
      const prefix = week[1] ?? '';
      const todayWeekday = weekdayOfKey(today);
      const mondayDelta = todayWeekday === 0 ? -6 : 1 - todayWeekday;
      const thisMonday = addDaysKey(today, mondayDelta);
      let candidate: string;
      if (prefix === '下' || prefix === '下下') {
        candidate = addDaysKey(thisMonday, (prefix === '下下' ? 14 : 7) + (target === 0 ? 6 : target - 1));
      } else if (prefix === '本周' || prefix === '这周' || prefix === '本' || prefix === '这') {
        candidate = addDaysKey(thisMonday, target === 0 ? 6 : target - 1);
      } else {
        const delta = (target - todayWeekday + 7) % 7;
        candidate = addDaysKey(today, delta);
      }
      setDate(candidate, week[0]);
    }
  }

  const clock = parseClock(text);
  let hour = clock?.hour ?? null;
  let minute = clock?.minute ?? null;

  // Resolve "下午3点" / weekdays without a date against the closest upcoming occurrence.
  if (!dateKey && clock && /(下午|晚上|上午|早上|中午|凌晨)\s*[\d一二两三四五六七八九十]/.test(text)) {
    const candidate = hour !== null && hour < nowParts.hour ? addDaysKey(today, 1) : today;
    dateKey = candidate;
    matched = `今天${clock ? `${hour}点` : ''}`;
  }
  if (!dateKey && clock) {
    // "3点开评审会" is still a concrete clock phrase; put it on today unless it has passed.
    dateKey = hour !== null && hour < nowParts.hour ? addDaysKey(today, 1) : today;
    matched = matched || '今天';
  }

  if (clock && dateKey === today && hour !== null) {
    const minuteOfDay = hour * 60 + (minute ?? 0);
    const nowMinute = nowParts.hour * 60 + nowParts.minute;
    if (minuteOfDay < nowMinute && /(今天|下午|晚上|上午|早上|\d{1,2}[:：点])/.test(text)) {
      // An explicitly past clock expression today is not a future appointment.
      if (/^今天/.test(matched) || matched.startsWith('今天')) dateKey = null;
    }
  }

  if (!dateKey) {
    const vagueExpr = /(周末|下周|过两天|月底前?|找时间|尽快|改天|回头|以后|晚点|有空的时候|下次)/.exec(text);
    if (vagueExpr) {
      return { dateKey: null, hour, minute, vague: true, matched: vagueExpr[0] };
    }
  }

  return { dateKey, hour, minute, vague: false, matched };
}

/** Parses a concrete Chinese date/time phrase into an ISO instant, or null if incomplete. */
export function chineseWhenToIso(
  text: string,
  now: Date,
  tz: string,
): { iso: string; dateKey: string; allDay: boolean; matched: string } | null {
  const parsed = parseChineseWhen(text, now, tz);
  if (!parsed.dateKey || parsed.hour === null) return null;
  const [y, m, d] = parsed.dateKey.split('-').map(Number);
  return {
    iso: zonedWallToIso(y, m, d, parsed.hour, parsed.minute ?? 0, tz),
    dateKey: parsed.dateKey,
    allDay: false,
    matched: parsed.matched,
  };
}
