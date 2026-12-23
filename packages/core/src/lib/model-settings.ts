import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, withTransaction } from './db';
import type { AiProvider } from './types';

export type RemoteProvider = Exclude<AiProvider, 'local'>;
export type KeySource = 'settings' | 'environment' | 'none';

export class ModelSettingsError extends Error {
  kind = 'config';
  fatal = true;

  constructor(message: string) {
    super(message);
    this.name = 'ModelSettingsError';
  }
}

export const REMOTE_PROVIDERS: RemoteProvider[] = ['deepseek', 'opencode-go'];

export const PROVIDER_DEFAULTS: Record<RemoteProvider, {
  label: string;
  model: string;
  baseUrl: string;
  apiKeyEnvs: string[];
  extraHeadersEnv: string;
}> = {
  deepseek: {
    label: 'DeepSeek',
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com',
    apiKeyEnvs: ['DEEPSEEK_API_KEY'],
    extraHeadersEnv: 'DEEPSEEK_EXTRA_HEADERS',
  },
  'opencode-go': {
    label: 'OpenCode Go',
    model: 'deepseek-v4.1-flash',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKeyEnvs: ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'],
    extraHeadersEnv: 'OPENCODE_GO_EXTRA_HEADERS',
  },
};

export interface StoredProviderRow {
  provider: RemoteProvider;
  api_key_encrypted: string | null;
  api_key_hint: string | null;
  model: string;
  base_url: string;
  extra_headers_encrypted: string | null;
  extra_header_names_json: string;
  updated_at: string;
}

export interface ProviderDraftInput {
  provider: AiProvider;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  baseUrl?: string;
  extraHeaders?: string;
  clearExtraHeaders?: boolean;
}

export interface RemoteRuntimeConfig {
  id: RemoteProvider;
  label: string;
  apiKey: string;
  baseUrl: string;
  endpoint: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
  temperature?: number;
  useJsonMode: boolean;
  extraHeaders: Record<string, string>;
}

export interface PublicRemoteProvider {
  provider: RemoteProvider;
  label: string;
  model: string;
  baseUrl: string;
  apiKey: {
    configured: boolean;
    source: KeySource;
    hint: string | null;
    stored: boolean;
    readable: boolean;
  };
  extraHeaders: {
    configured: boolean;
    source: KeySource;
    names: string[];
    readable: boolean;
  };
  updatedAt: string | null;
}

export interface ModelSettingsView {
  activeProvider: AiProvider;
  activeSource: 'settings' | 'environment';
  local: { label: string; model: string };
  providers: Record<RemoteProvider, PublicRemoteProvider>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function settingsSecret(): string {
  const secret = process.env.MODEL_SETTINGS_SECRET || process.env.SESSION_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new ModelSettingsError('未配置 SESSION_SECRET，无法加密保存模型 API Key');
  }
  return 'external-brain-development-session-secret';
}

function encryptionKey(): Buffer {
  return createHash('sha256').update(`external-brain:model-settings:v1:${settingsSecret()}`).digest();
}

export function encryptSecret(plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(`external-brain:model-settings:v1:${context}`));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptSecret(payload: string, context: string): string {
  try {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('bad format');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(parts[1], 'base64url'));
    decipher.setAAD(Buffer.from(`external-brain:model-settings:v1:${context}`));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof ModelSettingsError) throw error;
    throw new ModelSettingsError('无法解密已保存的模型配置。请确认 SESSION_SECRET 未变化，并在“模型设置”中重新填写 API Key。');
  }
}

export function apiKeyHint(apiKey: string): string {
  return apiKey.length <= 4 ? '••••' : apiKey.slice(-4);
}

export function getEnvApiKey(provider: RemoteProvider): string {
  for (const name of PROVIDER_DEFAULTS[provider].apiKeyEnvs) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return '';
}

function envModel(provider: RemoteProvider): string {
  const name = provider === 'deepseek' ? 'DEEPSEEK_MODEL' : 'OPENCODE_GO_MODEL';
  return process.env[name]?.trim() || PROVIDER_DEFAULTS[provider].model;
}

function envBaseUrl(provider: RemoteProvider): string {
  const name = provider === 'deepseek' ? 'DEEPSEEK_BASE_URL' : 'OPENCODE_GO_BASE_URL';
  return process.env[name]?.trim() || PROVIDER_DEFAULTS[provider].baseUrl;
}

export function parseExtraHeaders(raw: string | undefined, label = '额外请求头'): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  if (raw.length > 16 * 1024) throw new ModelSettingsError(`${label} 内容过长（最多 16 KB）`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ModelSettingsError(`${label} 必须是 JSON 对象，例如 {"X-Trace":"external-brain"}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ModelSettingsError(`${label} 必须是 JSON 对象`);
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length > 20) throw new ModelSettingsError(`${label} 最多 20 项`);
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
      throw new ModelSettingsError(`${label} 的字段名不合法：${key.slice(0, 40) || '（空）'}`);
    }
    if (rawValue === null || rawValue === undefined) continue;
    if (!['string', 'number', 'boolean'].includes(typeof rawValue)) {
      throw new ModelSettingsError(`${label} 的值必须是字符串、数字或布尔值`);
    }
    const value = String(rawValue);
    if (/[\r\n]/.test(value)) throw new ModelSettingsError(`${label} 的值不能包含换行`);
    if (value.length > 4096) throw new ModelSettingsError(`${label} 的值过长`);
    result[key] = value;
  }
  return result;
}

function envExtraHeaders(provider: RemoteProvider): Record<string, string> {
  return parseExtraHeaders(process.env[PROVIDER_DEFAULTS[provider].extraHeadersEnv], PROVIDER_DEFAULTS[provider].extraHeadersEnv);
}

function validateBaseUrl(raw: string): string {
  const value = raw.trim().replace(/\/+$/, '');
  if (!value) throw new ModelSettingsError('Base URL 不能为空');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ModelSettingsError('Base URL 不是合法地址');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ModelSettingsError('Base URL 只支持 http 或 https');
  if (url.username || url.password) throw new ModelSettingsError('Base URL 不能包含用户名或密码');
  if (value.length > 1000) throw new ModelSettingsError('Base URL 过长');
  return value;
}

function validateModel(raw: string): string {
  const value = raw.trim();
  if (!value) throw new ModelSettingsError('模型名不能为空');
  if (value.length > 160) throw new ModelSettingsError('模型名过长');
  return value;
}

export function getStoredActiveProvider(db: DatabaseSync): AiProvider | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'ai_provider'").get() as { value: string } | undefined;
  const value = row?.value;
  if (value === 'local' || value === 'deepseek' || value === 'opencode-go') return value;
  return null;
}

export function activeProviderName(db: DatabaseSync = getDb()): AiProvider {
  const stored = getStoredActiveProvider(db);
  if (stored) return stored;
  const configured = (process.env.AI_PROVIDER || '').trim().toLowerCase().replaceAll('_', '-');
  if (configured === 'local') return 'local';
  if (configured === 'deepseek') return 'deepseek';
  if (configured === 'opencode-go') return 'opencode-go';
  return process.env.DEEPSEEK_API_KEY ? 'deepseek' : getEnvApiKey('opencode-go') ? 'opencode-go' : 'local';
}

function getProviderRow(db: DatabaseSync, provider: RemoteProvider): StoredProviderRow | undefined {
  return db.prepare('SELECT * FROM ai_provider_settings WHERE provider = ?').get(provider) as StoredProviderRow | undefined;
}

function effectiveModel(db: DatabaseSync, provider: RemoteProvider): string {
  return getProviderRow(db, provider)?.model || envModel(provider);
}

export function activeProviderModel(db: DatabaseSync = getDb()): string {
  const provider = activeProviderName(db);
  if (provider === 'local') return 'local-rules-v0';
  return effectiveModel(db, provider);
}

function publicProvider(db: DatabaseSync, provider: RemoteProvider): PublicRemoteProvider {
  const row = getProviderRow(db, provider);
  const defaults = PROVIDER_DEFAULTS[provider];
  let keySource: KeySource = 'none';
  let hint: string | null = null;
  let readable = true;
  if (row?.api_key_encrypted) {
    keySource = 'settings';
    hint = row.api_key_hint;
    try {
      decryptSecret(row.api_key_encrypted, `${provider}:api-key`);
    } catch {
      readable = false;
    }
  } else {
    const envKey = getEnvApiKey(provider);
    if (envKey) {
      keySource = 'environment';
      hint = apiKeyHint(envKey);
    }
  }

  let headerSource: KeySource = 'none';
  let names: string[] = [];
  let headersReadable = true;
  if (row?.extra_headers_encrypted) {
    headerSource = 'settings';
    try {
      const decrypted = JSON.parse(decryptSecret(row.extra_headers_encrypted, `${provider}:extra-headers`));
      names = decrypted && typeof decrypted === 'object' ? Object.keys(decrypted) : [];
    } catch {
      headersReadable = false;
      try {
        const storedNames = JSON.parse(row.extra_header_names_json);
        names = Array.isArray(storedNames) ? storedNames.filter((name): name is string => typeof name === 'string') : [];
      } catch {
        names = [];
      }
    }
  } else {
    try {
      const envHeaders = envExtraHeaders(provider);
      if (Object.keys(envHeaders).length > 0) {
        headerSource = 'environment';
        names = Object.keys(envHeaders);
      }
    } catch {
      headerSource = 'environment';
      headersReadable = false;
    }
  }

  return {
    provider,
    label: defaults.label,
    model: effectiveModel(db, provider),
    baseUrl: row?.base_url || envBaseUrl(provider),
    apiKey: {
      configured: keySource !== 'none',
      source: keySource,
      hint,
      stored: Boolean(row?.api_key_encrypted),
      readable,
    },
    extraHeaders: {
      configured: names.length > 0 || !headersReadable,
      source: headerSource,
      names,
      readable: headersReadable,
    },
    updatedAt: row?.updated_at ?? null,
  };
}

export function getModelSettingsView(db: DatabaseSync): ModelSettingsView {
  const storedActive = getStoredActiveProvider(db);
  return {
    activeProvider: activeProviderName(db),
    activeSource: storedActive ? 'settings' : 'environment',
    local: { label: '本地整理器', model: 'local-rules-v0' },
    providers: {
      deepseek: publicProvider(db, 'deepseek'),
      'opencode-go': publicProvider(db, 'opencode-go'),
    },
  };
}

function requireRemoteProvider(provider: unknown): RemoteProvider {
  if (provider === 'deepseek' || provider === 'opencode-go') return provider;
  throw new ModelSettingsError('请选择 DeepSeek 或 OpenCode Go');
}

function chatCompletionsEndpoint(base: string): string {
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
}

function numberFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Resolve the runtime config for a remote provider. A draft (unsaved form
 * values) may override fields for a connection test. With no draft this is the
 * single source of truth used by real organizing jobs.
 */
export function resolveRemoteConfig(
  db: DatabaseSync,
  providerInput: unknown,
  draft?: Partial<ProviderDraftInput>,
): RemoteRuntimeConfig {
  const provider = requireRemoteProvider(providerInput);
  const defaults = PROVIDER_DEFAULTS[provider];
  const row = getProviderRow(db, provider);

  const draftKey = typeof draft?.apiKey === 'string' ? draft.apiKey.trim() : '';
  if (draft?.clearApiKey && draftKey) throw new ModelSettingsError('不能同时填写并清除 API Key');
  let apiKey: string;
  if (draftKey) apiKey = draftKey;
  else if (draft?.clearApiKey) apiKey = getEnvApiKey(provider);
  else if (row?.api_key_encrypted) apiKey = decryptSecret(row.api_key_encrypted, `${provider}:api-key`);
  else apiKey = getEnvApiKey(provider);
  if (!apiKey) throw new ModelSettingsError(`请填写 ${defaults.label} 的 API Key`);

  const modelInput = draft && draft.model !== undefined
    ? String(draft.model)
    : row?.model || envModel(provider);
  const model = validateModel(modelInput);
  const baseInput = draft && draft.baseUrl !== undefined
    ? String(draft.baseUrl)
    : row?.base_url || envBaseUrl(provider);
  const baseUrl = validateBaseUrl(baseInput);

  let extraHeaders: Record<string, string>;
  if (draft?.clearExtraHeaders) {
    extraHeaders = {};
  } else if (draft && draft.extraHeaders !== undefined && String(draft.extraHeaders).trim() !== '') {
    extraHeaders = parseExtraHeaders(String(draft.extraHeaders));
  } else if (row?.extra_headers_encrypted) {
    extraHeaders = parseExtraHeaders(decryptSecret(row.extra_headers_encrypted, `${provider}:extra-headers`));
  } else {
    extraHeaders = envExtraHeaders(provider);
  }

  if (provider === 'deepseek') {
    const temperatureRaw = process.env.DEEPSEEK_TEMPERATURE;
    const temperature = temperatureRaw === undefined || temperatureRaw === '' ? 0.1 : Number(temperatureRaw);
    return {
      id: provider,
      label: defaults.label,
      apiKey,
      baseUrl,
      endpoint: chatCompletionsEndpoint(baseUrl),
      model,
      maxTokens: numberFromEnv('DEEPSEEK_MAX_TOKENS', 2000),
      timeoutMs: numberFromEnv('DEEPSEEK_TIMEOUT_MS', 45000),
      temperature: Number.isFinite(temperature) ? temperature : 0.1,
      useJsonMode: process.env.DEEPSEEK_JSON_MODE !== '0',
      extraHeaders,
    };
  }

  const temperatureRaw = process.env.OPENCODE_GO_TEMPERATURE;
  const temperature = temperatureRaw === undefined || temperatureRaw === '' ? undefined : Number(temperatureRaw);
  return {
    id: provider,
    label: defaults.label,
    apiKey,
    baseUrl,
    endpoint: chatCompletionsEndpoint(baseUrl),
    model,
    maxTokens: numberFromEnv('OPENCODE_GO_MAX_TOKENS', 4000),
    timeoutMs: numberFromEnv('OPENCODE_GO_TIMEOUT_MS', 60000),
    temperature: temperature !== undefined && Number.isFinite(temperature) ? temperature : undefined,
    useJsonMode: process.env.OPENCODE_GO_JSON_MODE === '1',
    extraHeaders,
  };
}

function setActiveProvider(db: DatabaseSync, provider: AiProvider): void {
  db.prepare("INSERT INTO meta(key, value) VALUES ('ai_provider', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(provider);
}

export function saveModelSettings(db: DatabaseSync, input: Partial<ProviderDraftInput>): ModelSettingsView {
  const provider = input.provider;
  if (provider !== 'local' && provider !== 'deepseek' && provider !== 'opencode-go') {
    throw new ModelSettingsError('请选择整理服务：本地、DeepSeek 或 OpenCode Go');
  }
  if (provider === 'local') {
    setActiveProvider(db, 'local');
    return getModelSettingsView(db);
  }

  // Validate the full effective config before writing anything.
  const runtime = resolveRemoteConfig(db, provider, input);
  const row = getProviderRow(db, provider);
  const draftKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (draftKey && input.clearApiKey) throw new ModelSettingsError('不能同时填写并清除 API Key');

  let apiKeyEncrypted = row?.api_key_encrypted ?? null;
  let apiKeyHintValue = row?.api_key_hint ?? null;
  if (draftKey) {
    apiKeyEncrypted = encryptSecret(draftKey, `${provider}:api-key`);
    apiKeyHintValue = apiKeyHint(draftKey);
  } else if (input.clearApiKey) {
    apiKeyEncrypted = null;
    apiKeyHintValue = null;
  }

  let headersEncrypted = row?.extra_headers_encrypted ?? null;
  let headerNamesJson = row?.extra_header_names_json ?? '[]';
  if (input.clearExtraHeaders) {
    headersEncrypted = encryptSecret('{}', `${provider}:extra-headers`);
    headerNamesJson = '[]';
  } else if (typeof input.extraHeaders === 'string' && input.extraHeaders.trim() !== '') {
    headersEncrypted = encryptSecret(JSON.stringify(runtime.extraHeaders), `${provider}:extra-headers`);
    headerNamesJson = JSON.stringify(Object.keys(runtime.extraHeaders));
  }

  const updatedAt = nowIso();
  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO ai_provider_settings(
        provider, api_key_encrypted, api_key_hint, model, base_url,
        extra_headers_encrypted, extra_header_names_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        api_key_encrypted = excluded.api_key_encrypted,
        api_key_hint = excluded.api_key_hint,
        model = excluded.model,
        base_url = excluded.base_url,
        extra_headers_encrypted = excluded.extra_headers_encrypted,
        extra_header_names_json = excluded.extra_header_names_json,
        updated_at = excluded.updated_at`,
    ).run(
      provider,
      apiKeyEncrypted,
      apiKeyHintValue,
      runtime.model,
      runtime.baseUrl,
      headersEncrypted,
      headerNamesJson,
      updatedAt,
    );
    setActiveProvider(db, provider);
  });
  return getModelSettingsView(db);
}
