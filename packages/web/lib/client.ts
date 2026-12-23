'use client';

export class ApiClientError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = 'error') {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(url: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = options;
  const headers = new Headers(rest.headers);
  let body = rest.body;
  if (json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(json);
  }
  let response: Response;
  try {
    response = await fetch(url, { ...rest, body, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiClientError('连接不上服务，请检查网络后重试。内容还在输入框里，没有丢。', 0, 'network');
  }
  let data: any = null;
  const text = await response.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent('eb:unauthorized'));
    }
    throw new ApiClientError(
      data?.error?.message || (response.status === 401 ? '登录已失效，请重新登录' : '请求没有成功，请稍后再试'),
      response.status,
      data?.error?.code || 'error',
    );
  }
  return data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  if (error instanceof Error) return error.message;
  return '操作没有成功，请稍后再试';
}

export function formatLocalStamp(iso: string | null | undefined, timezone: string, withTime = true): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const day = `${Number(parts.month)}月${Number(parts.day)}日`;
  return withTime ? `${parts.year}年${day} ${parts.hour}:${parts.minute}` : `${parts.year}年${day}`;
}
