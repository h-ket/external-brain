import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, resetDbForTests } from '@/lib/db';
import { localOrganize } from '@/lib/local-organizer';
import {
  ModelSettingsError,
  activeProviderModel,
  activeProviderName,
  decryptSecret,
  encryptSecret,
  getModelSettingsView,
  resolveRemoteConfig,
  saveModelSettings,
} from '@/lib/model-settings';
import { OrganizerError, organizeWithProvider, testProviderConnection } from '@/lib/organizer';
import { captureRawItem, projectCard } from '@/lib/store';
import { processNextJob } from '@/lib/worker';
import type { DatabaseSync } from 'node:sqlite';

const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-12-18T10:00:00+08:00');
const RAW = '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。';
const originalEnv = { ...process.env };
let db: DatabaseSync;

function payloadResponse() {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(localOrganize(RAW, NOW, TZ)) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  process.env = {
    ...originalEnv,
    NODE_ENV: 'test',
    SESSION_SECRET: 'model-settings-test-secret',
    APP_TIMEZONE: TZ,
    EB_FIXED_NOW: NOW.toISOString(),
    EB_DISABLE_WORKER: '1',
    DATABASE_PATH: ':memory:',
  };
  delete process.env.MODEL_SETTINGS_SECRET;
  delete process.env.AI_PROVIDER;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.OPENCODE_GO_API_KEY;
  delete process.env.OPENCODE_API_KEY;
  delete process.env.DEEPSEEK_EXTRA_HEADERS;
  delete process.env.OPENCODE_GO_EXTRA_HEADERS;
  resetDbForTests();
  db = getDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  try { db.close(); } catch { /* noop */ }
  resetDbForTests();
  process.env = { ...originalEnv };
});

describe('encrypted model settings', () => {
  it('re-runs idempotent schema initialization on a cached connection after a hot reload', () => {
    const first = getDb();
    first.exec('DROP TABLE ai_provider_settings');
    (globalThis as typeof globalThis & { __externalBrainSchemaVersion?: number }).__externalBrainSchemaVersion = 1;
    const again = getDb();
    const table = again.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_provider_settings'").get() as { name?: string } | undefined;
    expect(table?.name).toBe('ai_provider_settings');
    expect((again.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('2');
  });

  it('round-trips AES-GCM secrets, uses a unique IV and binds context', () => {
    const first = encryptSecret('sk-super-secret', 'deepseek:api-key');
    const second = encryptSecret('sk-super-secret', 'deepseek:api-key');
    expect(first).not.toBe(second);
    expect(first).not.toContain('sk-super-secret');
    expect(first.split('.')[0]).toBe('v1');
    expect(decryptSecret(first, 'deepseek:api-key')).toBe('sk-super-secret');
    expect(() => decryptSecret(first, 'opencode-go:api-key')).toThrow(ModelSettingsError);
    expect(() => decryptSecret(`${first.slice(0, -2)}xx`, 'deepseek:api-key')).toThrow(ModelSettingsError);
  });

  it('saves a provider key encrypted, returns only a hint and preserves values across partial saves', () => {
    const view = saveModelSettings(db, {
      provider: 'deepseek',
      apiKey: 'sk-settings-secret-1234',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.test/v1/',
      extraHeaders: '{"X-Trace":"gui-secret-header-value"}',
    });
    expect(view.activeProvider).toBe('deepseek');
    expect(view.activeSource).toBe('settings');
    expect(view.providers.deepseek.apiKey).toMatchObject({
      configured: true, source: 'settings', hint: '1234', stored: true, readable: true,
    });
    expect(view.providers.deepseek.extraHeaders).toMatchObject({
      configured: true, source: 'settings', names: ['X-Trace'], readable: true,
    });
    expect(view.providers.deepseek.baseUrl).toBe('https://api.deepseek.test/v1');
    const row = db.prepare("SELECT * FROM ai_provider_settings WHERE provider = 'deepseek'").get() as Record<string, any>;
    expect(row.api_key_encrypted).not.toContain('sk-settings-secret-1234');
    expect(row.extra_headers_encrypted).not.toContain('gui-secret-header-value');
    expect(row.api_key_hint).toBe('1234');
    expect(row.extra_header_names_json).toBe('["X-Trace"]');
    expect(JSON.stringify(view)).not.toContain('sk-settings-secret-1234');
    expect(JSON.stringify(view)).not.toContain('gui-secret-header-value');

    const config = resolveRemoteConfig(db, 'deepseek');
    expect(config.apiKey).toBe('sk-settings-secret-1234');
    expect(config.extraHeaders).toEqual({ 'X-Trace': 'gui-secret-header-value' });
    expect(config.endpoint).toBe('https://api.deepseek.test/v1/chat/completions');

    const updated = saveModelSettings(db, { provider: 'deepseek', model: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.test/v1' });
    expect(updated.providers.deepseek.model).toBe('deepseek-reasoner');
    expect(updated.providers.deepseek.apiKey.hint).toBe('1234');
    expect(updated.providers.deepseek.extraHeaders.names).toEqual(['X-Trace']);
    expect(resolveRemoteConfig(db, 'deepseek').apiKey).toBe('sk-settings-secret-1234');
    expect(resolveRemoteConfig(db, 'deepseek').extraHeaders['X-Trace']).toBe('gui-secret-header-value');
  });

  it('can clear stored key/headers to fall back to env or explicitly disable env headers', () => {
    process.env.DEEPSEEK_API_KEY = 'sk-env-fallback-9876';
    process.env.DEEPSEEK_EXTRA_HEADERS = '{"X-Env":"env-value"}';
    saveModelSettings(db, { provider: 'deepseek', apiKey: 'sk-settings-1234', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.test' });
    const cleared = saveModelSettings(db, { provider: 'deepseek', clearApiKey: true, clearExtraHeaders: true, model: 'deepseek-chat', baseUrl: 'https://api.deepseek.test' });
    expect(cleared.providers.deepseek.apiKey).toMatchObject({ configured: true, source: 'environment', hint: '9876', stored: false });
    expect(cleared.providers.deepseek.extraHeaders.names).toEqual([]);
    expect(cleared.providers.deepseek.extraHeaders.source).toBe('settings');
    const config = resolveRemoteConfig(db, 'deepseek');
    expect(config.apiKey).toBe('sk-env-fallback-9876');
    expect(config.extraHeaders).toEqual({});
  });

  it('validates base URLs, headers, empty keys and provider names without corrupting previous settings', () => {
    saveModelSettings(db, { provider: 'deepseek', apiKey: 'sk-keep-me', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.test' });
    expect(() => saveModelSettings(db, { provider: 'deepseek', model: 'x', baseUrl: 'file:///etc/passwd' })).toThrow(/http/);
    expect(() => saveModelSettings(db, { provider: 'deepseek', extraHeaders: 'not-json' })).toThrow(/JSON 对象/);
    expect(() => saveModelSettings(db, { provider: 'deepseek', extraHeaders: '{"Bad Header":"x"}' })).toThrow(/字段名/);
    expect(() => saveModelSettings(db, { provider: 'deepseek', model: '   ' })).toThrow(/模型名/);
    expect(() => saveModelSettings(db, { provider: 'unknown' as any, apiKey: 'x' })).toThrow(/请选择/);
    expect(getModelSettingsView(db).providers.deepseek.apiKey.hint).toBe('p-me');
    expect(resolveRemoteConfig(db, 'deepseek').model).toBe('deepseek-chat');
    expect(() => saveModelSettings(db, { provider: 'opencode-go', model: 'glm-5.3' })).toThrow(/API Key/);
  });

  it('lets web settings override env selection and falls back to env when no web setting exists', () => {
    process.env.AI_PROVIDER = 'local';
    process.env.OPENCODE_GO_API_KEY = 'og-env-key';
    expect(activeProviderName(db)).toBe('local');
    saveModelSettings(db, {
      provider: 'opencode-go',
      model: 'glm-5.3',
      baseUrl: 'https://opencode.test/v1',
    });
    expect(activeProviderName(db)).toBe('opencode-go');
    expect(activeProviderModel(db)).toBe('glm-5.3');
    expect(resolveRemoteConfig(db, 'opencode-go').apiKey).toBe('og-env-key');
    saveModelSettings(db, { provider: 'local' });
    expect(activeProviderName(db)).toBe('local');
    expect(activeProviderModel(db)).toBe('local-rules-v0');
  });
});

describe('settings-aware organizing and connection tests', () => {
  it('uses the saved provider/key/model/extra headers for a new job', async () => {
    process.env.AI_PROVIDER = 'local';
    process.env.DEEPSEEK_API_KEY = 'sk-env-not-active';
    saveModelSettings(db, {
      provider: 'opencode-go',
      apiKey: 'og-saved-key',
      model: 'glm-5.3',
      baseUrl: 'https://opencode.test/v1',
      extraHeaders: '{"X-From-Settings":"yes"}',
    });
    const fetchMock = vi.fn(async () => payloadResponse());
    vi.stubGlobal('fetch', fetchMock);
    const captured = captureRawItem({ text: RAW });
    expect(await processNextJob(db)).toBe(true);
    const card = projectCard(db, captured.cardId);
    expect(card.state).toBe('organized');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://opencode.test/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer og-saved-key');
    expect(headers['X-From-Settings']).toBe('yes');
    expect(headers['x-opencode-session']).toMatch(/^ses_/);
    expect(JSON.parse(String(init.body)).model).toBe('glm-5.3');
    const run = db.prepare('SELECT provider, model FROM ai_runs WHERE card_id = ?').get(captured.cardId) as { provider: string; model: string };
    expect(run).toEqual({ provider: 'opencode-go', model: 'glm-5.3' });
  });

  it('tests an unsaved draft without persisting it, including OpenCode session header', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await testProviderConnection(db, {
      provider: 'opencode-go',
      apiKey: 'og-draft-key',
      model: 'deepseek-v4.1-flash',
      baseUrl: 'https://opencode.test/v1',
      extraHeaders: '{"X-Draft":"yes"}',
    });
    expect(result).toMatchObject({ ok: true, provider: 'opencode-go', model: 'deepseek-v4.1-flash' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://opencode.test/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer og-draft-key');
    expect(headers['x-opencode-session']).toMatch(/^ses_/);
    expect(headers['x-opencode-client']).toBe('external-brain');
    expect(headers['X-Draft']).toBe('yes');
    const body = JSON.parse(String(init.body));
    expect(body.max_tokens).toBe(16);
    expect(body.messages).toEqual([{ role: 'user', content: 'Reply with OK.' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_provider_settings').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'ai_provider'").get()).toBeUndefined();
  });

  it('redacts an API key echoed by a failing provider', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: { message: 'Invalid API key: sk-should-not-leak; header=header-secret-value' },
    }), { status: 401 })));
    try {
      await testProviderConnection(db, {
        provider: 'deepseek',
        apiKey: 'sk-should-not-leak',
        model: 'deepseek-chat',
        baseUrl: 'https://deepseek.test',
        extraHeaders: '{"X-Header":"header-secret-value"}',
      });
      throw new Error('expected auth failure');
    } catch (error) {
      expect(error).toBeInstanceOf(OrganizerError);
      expect((error as OrganizerError).kind).toBe('auth');
      expect((error as OrganizerError).message).not.toContain('sk-should-not-leak');
      expect((error as OrganizerError).message).not.toContain('header-secret-value');
      expect((error as OrganizerError).message).toContain('[redacted]');
    }
  });

  it('uses the saved settings for a direct organize call even when env says local', async () => {
    process.env.AI_PROVIDER = 'local';
    saveModelSettings(db, { provider: 'deepseek', apiKey: 'sk-direct', model: 'deepseek-chat', baseUrl: 'https://deepseek.test/v1' });
    const fetchMock = vi.fn(async () => payloadResponse());
    vi.stubGlobal('fetch', fetchMock);
    const result = await organizeWithProvider(RAW, NOW, TZ, { db, sessionId: 'ses_unit' });
    expect(result.provider).toBe('deepseek');
    expect(result.model).toBe('deepseek-chat');
    expect(result.payload.events).toHaveLength(1);
  });
});
