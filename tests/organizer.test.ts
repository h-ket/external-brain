import { describe, expect, it } from 'vitest';
import { localOrganize } from '@/lib/local-organizer';
import { OrganizerError, validatePayload } from '@/lib/organizer';

const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-12-18T10:00:00+08:00'); // Friday

describe('local organizer + payload validation', () => {
  it('extracts an explicit event, an evidence-backed task, and keeps evidence verbatim', () => {
    const raw = '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。';
    const payload = validatePayload(localOrganize(raw, NOW, TZ), raw);
    expect(payload.title).toBe('产品评审会');
    expect(payload.events).toHaveLength(1);
    expect(payload.events[0].title).toBe('产品评审会');
    expect(payload.events[0].location).toBe('三楼会议室');
    expect(new Date(payload.events[0].start_at!).toISOString()).toBe('2026-12-18T07:00:00.000Z');
    expect(payload.events[0].end_at).toBeNull();
    expect(payload.tasks).toHaveLength(1);
    expect(payload.tasks[0].text).toContain('带');
    expect(payload.tasks[0].evidence).toBe('记得带上原型和报价单');
    expect(payload.decision).toBeNull();
    expect(payload.tags.length).toBeGreaterThan(0);
    expect(payload.tags.length).toBeLessThanOrEqual(4);
  });

  it('does not invent a calendar time for a vague weekend plan; asks one decision instead', () => {
    const raw = '周末想去看展，帮我安排一下时间。';
    const payload = validatePayload(localOrganize(raw, NOW, TZ), raw);
    expect(payload.events).toEqual([]);
    expect(payload.decision?.type).toBe('ambiguous_time');
    expect(payload.decision?.options.length).toBeGreaterThanOrEqual(2);
    expect(payload.decision?.options.at(-1)?.value).toBe('ignore');
    const first = payload.decision!.options[0].value;
    expect(new Date(first).getTime()).toBeGreaterThan(NOW.getTime());
    expect(new Date(first).toISOString()).toBe('2026-12-19T06:00:00.000Z');
  });

  it('turns “下周三前” into a due_date, not a fake event or due time', () => {
    const raw = '下周三前把开题报告发给张老师。';
    const payload = validatePayload(localOrganize(raw, NOW, TZ), raw);
    expect(payload.events).toEqual([]);
    expect(payload.tasks).toHaveLength(1);
    expect(payload.tasks[0].due_date).toBe('2026-12-23');
    expect(payload.tasks[0].due_at).toBeNull();
    expect(payload.tasks[0].text).toContain('把开题报告发给张老师');
    expect(payload.tasks[0].text.startsWith('前')).toBe(false);
  });

  it('does not turn a third-party notice or pure idea into the user’s schedule', () => {
    const notice = '12月24日图书馆闭馆一天。';
    const noticePayload = validatePayload(localOrganize(notice, NOW, TZ), notice);
    expect(noticePayload.events).toEqual([]);
    expect(noticePayload.tasks).toEqual([]);
    expect(noticePayload.decision).toBeNull();

    const idea = '好的工具应该消失在习惯里。';
    const ideaPayload = validatePayload(localOrganize(idea, NOW, TZ), idea);
    expect(ideaPayload.title).toBe('好的工具应该消失在习惯里');
    expect(ideaPayload.events).toEqual([]);
    expect(ideaPayload.tasks).toEqual([]);
    expect(ideaPayload.decision).toBeNull();
  });

  it('rejects schema violations and drops structural items without verbatim evidence', () => {
    expect(() => validatePayload({ schema_version: '0.1', title: 'x' }, 'x')).toThrow(OrganizerError);
    const base = localOrganize('周五下午3点在三楼会议室开产品评审会。', NOW, TZ);
    base.tasks = [{
      text: '编造的待办', due_text: null, due_date: null, due_at: null,
      evidence: '原文里根本没有这句话', confidence: 0.9,
    }];
    const sanitized = validatePayload(base, '周五下午3点在三楼会议室开产品评审会。');
    expect(sanitized.tasks).toEqual([]);
    expect(sanitized.events).toHaveLength(1);
  });
});
