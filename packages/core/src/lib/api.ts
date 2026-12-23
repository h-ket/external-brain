/**
 * Framework-free HTTP helpers. Core owns the API contract, so nothing in this
 * package imports Next.js request/response types.
 */
import { SESSION_COOKIE, createSessionToken, verifySessionToken } from './auth';
import { getDb } from './db';
import { DomainError } from './store';
import { OrganizerError } from './organizer';
import { ModelSettingsError } from './model-settings';
import { verifyApiToken } from './tokens';

export interface ApiRequest extends Request {
  nextUrl: URL;
  cookies: {
    get(name: string): { value: string } | undefined;
  };
}

export type RequestAuth =
  | { kind: 'session' }
  | { kind: 'token'; tokenId: string; tokenName: string };

function parseCookies(header: string | null): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      result.set(name, decodeURIComponent(part.slice(index + 1).trim()));
    } catch {
      result.set(name, part.slice(index + 1).trim());
    }
  }
  return result;
}

/** Attach the small `nextUrl`/`cookies` conveniences used by route handlers. */
export function attachRequestContext(request: Request, url: URL = new URL(request.url)): ApiRequest {
  const cookies = parseCookies(request.headers.get('cookie'));
  const apiRequest = request as ApiRequest;
  Object.defineProperties(apiRequest, {
    nextUrl: { value: url, configurable: true },
    cookies: {
      value: {
        get(name: string) {
          const value = cookies.get(name);
          return value === undefined ? undefined : { value };
        },
      },
      configurable: true,
    },
  });
  return apiRequest;
}

export function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers });
}

export function jsonError(code: string, message: string, status: number, extra?: Record<string, unknown>): Response {
  const response = jsonResponse({ error: { code, message } }, { status });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function getRequestAuth(request: ApiRequest): RequestAuth | null {
  if (verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return { kind: 'session' };
  const authorization = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (match) {
    try {
      const token = verifyApiToken(getDb(), match[1].trim());
      if (token) return { kind: 'token', tokenId: token.id, tokenName: token.name };
    } catch {
      return null;
    }
  }
  return null;
}

export function isAuthenticated(request: ApiRequest): boolean {
  return getRequestAuth(request) !== null;
}

function isSameOrigin(request: ApiRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) {
    // Non-browser clients should use Bearer tokens. Browser session mutations
    // must prove a same-origin Fetch Metadata / Origin value.
    return request.headers.get('sec-fetch-site') === 'same-origin';
  }
  try {
    const originHost = new URL(origin).host;
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    return !host || originHost === host;
  } catch {
    return false;
  }
}

/** Returns a ready-to-return error response, or null when the request may proceed. */
export function requireApiAuth(request: ApiRequest): Response | null {
  const auth = getRequestAuth(request);
  if (!auth) return jsonError('unauthorized', '请先登录，或提供有效的 API Token', 401);
  if (auth.kind === 'session' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !isSameOrigin(request)) {
    return jsonError('csrf', '请求来源无效', 403);
  }
  return null;
}

/** Token/model management is deliberately session-only: a leaked API token cannot change settings. */
export function requireSessionAuth(request: ApiRequest): Response | null {
  if (!verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return jsonError('session_required', '请先用浏览器登录后再修改此设置', 401);
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !isSameOrigin(request)) {
    return jsonError('csrf', '请求来源无效', 403);
  }
  return null;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 128 * 1024) throw new DomainError('too_large', '请求内容过大', 413);
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DomainError('bad_json', '请求格式无效', 400);
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError('bad_json', '请求格式无效', 400);
  }
}

export function routeError(error: unknown): Response {
  if (error instanceof DomainError) return jsonError(error.code, error.message, error.status);
  if (error instanceof ModelSettingsError) return jsonError('invalid_model_settings', error.message, 400);
  if (error instanceof OrganizerError) {
    return jsonError(error.kind, error.message.slice(0, 240) || '整理服务暂时不可用', error.kind === 'config' ? 503 : 502);
  }
  console.error('[external-brain] API error:', error instanceof Error ? `${error.name}: ${error.message}` : 'unknown');
  return jsonError('internal', '服务器暂时遇到问题，请稍后重试', 500);
}

export function noStoreJson(data: unknown, init: ResponseInit = {}): Response {
  const response = jsonResponse(data, init);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function sessionCookieHeader(maxAgeSeconds: number): string {
  const value = maxAgeSeconds > 0 ? createSessionToken() : '';
  const secure = process.env.NODE_ENV === 'production' && process.env.EB_SECURE_COOKIE !== '0';
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}
