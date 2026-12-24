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

async function login(): Promise<string> {
  const response = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/auth/login', {
    method: 'POST',
    json: { passcode: 'core-http-passcode' },
  }));
  expect(response.status).toBe(200);
  const setCookie = response.headers.get('set-cookie') || '';
  expect(setCookie).toContain('eb_session=');
  expect(setCookie).toContain('HttpOnly');
  return setCookie.split(';')[0];
}

async function createToken(cookie: string): Promise<{ token: string; apiToken: { id: string } }> {
  const response = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
    method: 'POST',
    headers: { cookie, origin: 'http://localhost:3000' },
    json: { name: 'Core HTTP test' },
  }));
  expect(response.status).toBe(201);
  return response.json() as Promise<{ token: string; apiToken: { id: string } }>;
}

beforeEach(() => {
  resetDbForTests();
  process.env = {
    ...originalEnv,
    NODE_ENV: 'test',
    DATABASE_PATH: ':memory:',
    SESSION_SECRET: 'core-http-test-secret-at-least-32-chars',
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
  it('serves health, login session, /me and CSRF-protected token creation', async () => {
    const health = await handleCoreRequest(new Request('http://localhost:3000/api/v1/health'));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, name: 'external-brain', version: APP_VERSION });
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('content-security-policy')).toContain("default-src 'none'");

    const badLogin = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/auth/login', { method: 'POST', json: { passcode: 'wrong' } }));
    expect(badLogin.status).toBe(401);

    const cookie = await login();
    const me = await handleCoreRequest(new Request('http://localhost:3000/api/v1/auth/me', { headers: { cookie } }));
    expect(await me.json()).toMatchObject({ authenticated: true, provider: 'local', version: APP_VERSION });

    const created = await createToken(cookie);
    expect(created.token).toMatch(/^eb_/);

    const noOrigin = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
      method: 'POST',
      headers: { cookie },
      json: { name: 'missing-origin' },
    }));
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toMatchObject({ error: { code: 'csrf' } });

    const sameOriginMetadata = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
      method: 'POST',
      headers: { cookie, 'sec-fetch-site': 'same-origin' },
      json: { name: 'fetch-metadata' },
    }));
    expect(sameOriginMetadata.status).toBe(201);

    const evil = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/tokens', {
      method: 'POST',
      headers: { cookie, origin: 'https://evil.example', 'x-forwarded-host': 'localhost:3000' },
      json: { name: 'evil' },
    }));
    expect(evil.status).toBe(403);
  });

  it('captures with a bearer token, runs the worker, reads the card and revokes access', async () => {
    const created = await createToken(await login());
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
  });

  it('revokes a token immediately and returns stable 404/405 errors', async () => {
    const cookie = await login();
    const created = await createToken(cookie);
    const bearer = { authorization: `Bearer ${created.token}` };
    const revoked = await handleCoreRequest(new Request(`http://localhost:3000/api/v1/tokens/${created.apiToken.id}`, {
      method: 'DELETE',
      headers: { cookie, origin: 'http://localhost:3000' },
    }));
    expect(revoked.status).toBe(200);
    const afterRevoke = await handleCoreRequest(new Request('http://localhost:3000/api/v1/cards', { headers: bearer }));
    expect(afterRevoke.status).toBe(401);

    const notFound = await handleCoreRequest(new Request('http://localhost:4100/api/v1/nope'));
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toMatchObject({ error: { code: 'not_found' } });

    const methodNotAllowed = await handleCoreRequest(new Request('http://localhost:4100/api/v1/health', { method: 'POST' }));
    expect(methodNotAllowed.status).toBe(405);
    expect(methodNotAllowed.headers.get('allow')).toBe('GET');
  });

  it('rate limits login with one global owner key even when forwarded IP headers change', async () => {
    let limited = false;
    for (let index = 0; index < 12; index += 1) {
      const response = await handleCoreRequest(jsonRequest('http://localhost:3000/api/v1/auth/login', {
        method: 'POST',
        headers: { 'x-forwarded-for': `198.51.100.${index}` },
        json: { passcode: 'wrong-passcode' },
      }));
      expect([401, 429]).toContain(response.status);
      if (response.status === 429) {
        expect(response.headers.get('retry-after')).toBeTruthy();
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
  });
});
