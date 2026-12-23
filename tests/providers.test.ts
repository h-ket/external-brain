import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localOrganize } from '@/lib/local-organizer';
import { resetDbForTests } from '@/lib/db';
import {
  OrganizerError,
  activeProviderModel,
  activeProviderName,
  openCodeSessionId,
  organizeWithProvider,
} from '@/lib/organizer';
import { APP_VERSION } from '@/lib/version';

const TZ = 'Asia/Shanghai';
const NOW = new Date('2026-12-18T10:00:00+08:00');
const RAW = '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。';
const originalEnv = { ...process.env };

function validPayload() {
  return localOrganize(RAW, NOW, TZ);
}

beforeEach(() => {
  resetDbForTests();
  process.env.DATABASE_PATH = ':memory:';
  process.env.SESSION_SECRET = 'provider-tests-secret';
  delete process.env.MODEL_SETTINGS_SECRET;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDbForTests();
  process.env = { ...originalEnv };
});

describe('remote AI providers', () => {
  it('calls DeepSeek with JSON mode, bearer auth, model and extra headers', async () => {
    process.env.AI_PROVIDER = 'deepseek';
    process.env.DEEPSEEK_API_KEY = 'sk-deepseek-test';
    process.env.DEEPSEEK_MODEL = 'deepseek-chat';
    process.env.DEEPSEEK_BASE_URL = 'https://api.deepseek.test/v1';
    process.env.DEEPSEEK_EXTRA_HEADERS = '{"X-Trace":"eb-test"}';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(validPayload()) } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await organizeWithProvider(RAW, NOW, TZ);
    expect(result.provider).toBe('deepseek');
    expect(result.model).toBe('deepseek-chat');
    expect(result.payload.events).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.deepseek.test/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-deepseek-test');
    expect(headers['X-Trace']).toBe('eb-test');
    expect(headers['x-opencode-session']).toBeUndefined();
    expect(headers['User-Agent']).toBe(`external-brain/${APP_VERSION}`);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('deepseek-chat');
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(2000);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].content).toContain(RAW);
  });

  it('calls OpenCode Go with x-opencode-session and OpenAI-compatible path', async () => {
    process.env.AI_PROVIDER = 'opencode-go';
    process.env.OPENCODE_GO_API_KEY = 'og-test-key';
    process.env.OPENCODE_GO_BASE_URL = 'https://opencode.test/inference/go/openai/v1';
    process.env.OPENCODE_GO_MODEL = 'deepseek-v4.1-flash';
    process.env.OPENCODE_GO_EXTRA_HEADERS = '{"X-Gateway-Trace":"gateway-test"}';
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.OPENCODE_GO_JSON_MODE;
    delete process.env.OPENCODE_GO_TEMPERATURE;
    const fenced = `\`\`\`json\n${JSON.stringify(validPayload())}\n\`\`\``;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: fenced } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const sessionId = openCodeSessionId('card_test');
    expect(sessionId).toMatch(/^ses_[a-f0-9]{24}$/);
    const result = await organizeWithProvider(RAW, NOW, TZ, { sessionId });
    expect(result.provider).toBe('opencode-go');
    expect(result.model).toBe('deepseek-v4.1-flash');
    expect(result.payload.tasks).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://opencode.test/inference/go/openai/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer og-test-key');
    expect(headers['x-opencode-session']).toBe(sessionId);
    expect(headers['x-opencode-client']).toBe('external-brain');
    expect(headers['X-Gateway-Trace']).toBe('gateway-test');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('deepseek-v4.1-flash');
    expect(body.max_tokens).toBe(4000);
    expect(body.temperature).toBeUndefined();
    expect(body.response_format).toBeUndefined();
  });

  it('generates a fresh valid OpenCode session id when no seed is provided and supports env JSON mode', async () => {
    process.env.AI_PROVIDER = 'opencode-go';
    process.env.OPENCODE_GO_API_KEY = 'og-test-key';
    process.env.OPENCODE_GO_BASE_URL = 'https://opencode.test/v1';
    process.env.OPENCODE_GO_JSON_MODE = '1';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(validPayload()) } }],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await organizeWithProvider(RAW, NOW, TZ);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['x-opencode-session']).toMatch(/^ses_[a-f0-9]{32}$/);
    const body = JSON.parse(String(init.body));
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('supports OPENCODE_API_KEY as the pi-ai-compatible fallback env name', () => {
    delete process.env.AI_PROVIDER;
    delete process.env.DEEPSEEK_API_KEY;
    delete process.env.OPENCODE_GO_API_KEY;
    process.env.OPENCODE_API_KEY = 'opencode-fallback-key';
    expect(activeProviderName()).toBe('opencode-go');
    expect(activeProviderModel()).toBe('deepseek-v4.1-flash');
    process.env.OPENCODE_GO_MODEL = 'glm-5.3';
    expect(activeProviderModel()).toBe('glm-5.3');
  });

  it('prefers DeepSeek in auto mode and uses local when no key is present', () => {
    delete process.env.AI_PROVIDER;
    process.env.DEEPSEEK_API_KEY = 'sk-test';
    process.env.OPENCODE_GO_API_KEY = 'og-test';
    expect(activeProviderName()).toBe('deepseek');
    delete process.env.DEEPSEEK_API_KEY;
    expect(activeProviderName()).toBe('opencode-go');
    delete process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    expect(activeProviderName()).toBe('local');
    expect(activeProviderModel()).toBe('local-rules-v0');
  });

  it('fails clearly on missing OpenCode key or malformed extra headers', async () => {
    process.env.AI_PROVIDER = 'opencode-go';
    delete process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENCODE_API_KEY;
    await expect(organizeWithProvider(RAW, NOW, TZ)).rejects.toMatchObject({ kind: 'config', fatal: true });

    process.env.OPENCODE_GO_API_KEY = 'og-test';
    process.env.OPENCODE_GO_EXTRA_HEADERS = 'not-json';
    try {
      await organizeWithProvider(RAW, NOW, TZ);
      throw new Error('expected OrganizerError');
    } catch (error) {
      expect(error).toBeInstanceOf(OrganizerError);
      expect((error as OrganizerError).kind).toBe('config');
      expect((error as OrganizerError).fatal).toBe(true);
    }
  });
});
