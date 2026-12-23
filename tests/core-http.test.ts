import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '@/lib/db';
import { handleCoreRequest } from '@/http/server';
import { processNextJob } from '@/lib/worker';
import { APP_VERSION } from '@/lib/version';

const originalEnv = { ...process.env };

function jsonRequest(url: string, init: RequestInit & { json?: unknown } = {}): Request {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) headers.set('Content-Type', 'application/json');
  return new Request(url, { ...rest, headers, body: json === undefined ? rest.body : JSON.stringify(json) });
}

beforeEach(() => {
  resetDbForTests();
  process.env = {
    ...originalEnv,
    NODE_ENV: 'test',
    DATABASE_PATH: ':memory:',
    SESSION_SECRET: 'core-http-test-secret',
    BRAIN_PASSCODE: 'core-http-passcode',
    EB_DISABLE_WORKER: '1',
    AI_PROVIDER: 'local',
    APP_TIMEZONE: 'Asia/Shanghai',
    EB_FIXED_NOW: '2026-12-18T10:00:00+08:00',
  };
});

afterEach(() => {
  resetDbForTests();
  process.env = { ...originalEnv };
});

describe('framework-free Core HTTP API', () => {
  it('serves health, session login, CSRF checks, token auth, capture and card routes', async () => {
    const health = await handleCoreRequest(new Request('http://localhost:3000/api/v1/health'));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, name: 'external-brain', version: APP_VERSION });

    const badLogin = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/auth/login', { method: 'POST', json: { passcode: 'wrong' } }));
    expect(badLogin.status).toBe(401);

    const login = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/auth/login', { method: 'POST', json: { passcode: 'core-http-passcode' } }));
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('set-cookie') || '';
    expect(setCookie).toContain('eb_session=');
    expect(setCookie).toContain('HttpOnly');
    const cookie = setCookie.split(';')[0];

    const me = await handleCoreRequest(new Request('http://localhost:3000/api/v1/auth/me', { headers: { cookie } }));
    expect(await me.json()).toMatchObject({ authenticated: true, provider: 'local', version: APP_VERSION });

    const csrfBad = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
      method: 'POST',
      headers: { cookie, origin: 'https://evil.example', 'x-forwarded-host': 'localhost:3000' },
      json: { name: 'csrf' },
    }));
    expect(csrfBad.status).toBe(403);

    const tokenResponse = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
      method: 'POST',
      headers: { cookie, origin: 'http://localhost:3000' },
      json: { name: 'Core HTTP test' },
    }));
    expect(tokenResponse.status).toBe(201);
    const created = await tokenResponse.json() as { token: string; apiToken: { id: string } };
    expect(created.token).toMatch(/^eb_/);
    const bearer = { authorization: `Bearer ${created.token}` };

    const capture = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/capture', {
      method: 'POST',
      headers: bearer,
      json: { text: '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。', source_channel: 'cli' },
    }));
    expect(capture.status).toBe(201);
    const captured = await capture.json() as { ok: boolean; cardId: string; state: string };
    expect(captured).toMatchObject({ ok: true, state: 'generating' });

    expect(await processNextJob()).toBe(true);
    const cardResponse = await handleCoreRequest(new Request(`http://localhost:3000/api/v1/cards/${captured.cardId}`, { headers: bearer }));
    expect(cardResponse.status).toBe(200);
    const card = (await cardResponse.json() as { card: { state: string; title: string; raw: { sourceChannel: string } } }).card;
    expect(card).toMatchObject({ state: 'organized', title: '产品评审会', raw: { sourceChannel: 'cli' } });

    const tokenOnlySettings = await handleCoreRequest(new Request('http://localhost:3000/api/v1/settings/model', { headers: bearer }));
    expect(tokenOnlySettings.status).toBe(401);
    expect(await tokenOnlySettings.json()).toMatchObject({ error: { code: 'session_required' } });

    const revoked = await handleCoreRequest(new Request(`http://localhost:3000/api/v1/tokens/${created.apiToken.id}`, {
      method: 'DELETE',
      headers: { cookie, origin: 'http://localhost:3000' },
    }));
    expect(revoked.status).toBe(200);
    const afterRevoke = await handleCoreRequest(new Request('http://localhost:3000/api/v1/cards', { headers: bearer }));
    expect(afterRevoke.status).toBe(401);
  });

  it('returns stable 404/405 errors for the standalone router', async () => {
    const notFound = await handleCoreRequest(new Request('http://localhost:4100/api/v1/nope'));
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toMatchObject({ error: { code: 'not_found' } });

    const methodNotAllowed = await handleCoreRequest(new Request('http://localhost:4100/api/v1/health', { method: 'POST' }));
    expect(methodNotAllowed.status).toBe(405);
    expect(methodNotAllowed.headers.get('allow')).toBe('GET');
  });
});
