import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { getDb } from './db';
import { localOrganize } from './local-organizer';
import {
  ModelSettingsError,
  activeProviderModel,
  activeProviderName,
  resolveRemoteConfig,
  type ProviderDraftInput,
  type RemoteProvider,
  type RemoteRuntimeConfig,
} from './model-settings';
import { cnWeekday, formatIsoWithOffset, getTzParts, weekdayOfKey, dateKeyFromParts } from './time';
import type { AiDecision, AiEvent, AiProvider, AiTask, OrganizePayload } from './types';
import { APP_VERSION } from './version';

export { activeProviderModel, activeProviderName } from './model-settings';

export const PROMPT_VERSION = 'organize.v0';
export const LOCAL_PROMPT_VERSION = 'local-rules-v0';
export const SCHEMA_VERSION = '0.1';
function defaultAssetsRoot(): string {
  try {
    return join(__dirname, '..', '..', 'assets');
  } catch {
    return join(process.cwd(), 'packages', 'core', 'assets');
  }
}
const ASSETS_ROOT = process.env.EB_CORE_ASSETS_DIR || defaultAssetsRoot();

export class OrganizerError extends Error {
  kind: string;
  rawOutput: string | null;
  parsedJson: string | null;
  fatal: boolean;

  constructor(kind: string, message: string, opts: { rawOutput?: string | null; parsedJson?: string | null; fatal?: boolean } = {}) {
    super(message);
    this.name = 'OrganizerError';
    this.kind = kind;
    this.rawOutput = opts.rawOutput ?? null;
    this.parsedJson = opts.parsedJson ?? null;
    this.fatal = opts.fatal ?? false;
  }
}

let validator: ValidateFunction | null = null;

function getValidator(): ValidateFunction {
  if (validator) return validator;
  const schemaPath = join(ASSETS_ROOT, 'spec', 'organize.schema.json');
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  validator = ajv.compile(schema);
  return validator;
}

function normalizeForEvidence(value: string): string {
  return value
    .replace(/\s+/g, '')
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[，,]/g, ',')
    .replace(/[。．]/g, '.')
    .toLowerCase();
}

function evidenceExists(raw: string, evidence: string): boolean {
  const needle = normalizeForEvidence(evidence);
  if (!needle) return false;
  return normalizeForEvidence(raw).includes(needle);
}

function isIsoWithZone(value: string): boolean {
  return !Number.isNaN(new Date(value).getTime()) && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
}

function sanitizeDecision(decision: AiDecision | null, raw: string): AiDecision | null {
  if (!decision) return null;
  if (!['ambiguous_time', 'unclear_intent', 'conflict', 'duplicate'].includes(decision.type)) return null;
  const options = decision.options
    .map((option) => ({ label: option.label.trim(), value: option.value.trim() }))
    .filter((option) => option.label && option.value);
  if (options.length < 2 || options.length > 3) return null;
  if (decision.type === 'ambiguous_time') {
    for (const option of options) {
      if (option.value !== 'ignore' && !isIsoWithZone(option.value)) return null;
    }
  }
  if (decision.type === 'unclear_intent') {
    for (const option of options) {
      const ok = ['task', 'reference', 'ignore'].includes(option.value) || /^event:.+/.test(option.value);
      if (!ok) return null;
    }
  }
  return {
    type: decision.type,
    question: decision.question.trim(),
    reason: decision.reason.trim() || '原文没有给出足够确定的信息',
    options,
  };
}

/**
 * Validates model output against the v0.1 schema, drops structural items
 * whose evidence is not a verbatim trace of the original, and applies the
 * "at most one of due_date / due_at" rule.
 */
export function validatePayload(candidate: unknown, rawText: string): OrganizePayload {
  const validate = getValidator();
  if (!validate(candidate)) {
    const first = validate.errors?.[0];
    const where = first?.instancePath || first?.schemaPath || 'root';
    throw new OrganizerError('schema', `整理结果不符合约定格式（${where} ${first?.message ?? ''}）`.trim(), {
      parsedJson: safeStringify(candidate),
    });
  }
  const source = candidate as OrganizePayload;
  const tags = Array.from(new Set(source.tags.map((tag) => tag.trim()).filter(Boolean))).slice(0, 4);
  const keyPoints = source.key_points.map((point) => point.trim()).filter(Boolean).slice(0, 3);

  const tasks: AiTask[] = [];
  for (const task of source.tasks) {
    if (!evidenceExists(rawText, task.evidence)) continue;
    const dueDate = task.due_at ? null : task.due_date;
    tasks.push({
      ...task,
      text: task.text.trim(),
      evidence: task.evidence.trim(),
      due_date: dueDate,
      due_at: task.due_at ?? null,
      due_text: task.due_text?.trim() || null,
    });
    if (tasks.length >= 5) break;
  }

  const events: AiEvent[] = [];
  for (const event of source.events) {
    if (!evidenceExists(rawText, event.evidence)) continue;
    if (!event.start_at) continue;
    events.push({
      ...event,
      title: event.title.trim(),
      evidence: event.evidence.trim(),
      start_at: event.start_at,
      end_at: event.end_at ?? null,
      location: event.location?.trim() || null,
      participants: event.participants.map((p) => p.trim()).filter(Boolean).slice(0, 8),
      all_day: event.all_day === true,
      confidence: Math.min(1, Math.max(0, event.confidence)),
    });
    if (events.length >= 3) break;
  }

  const payload: OrganizePayload = {
    schema_version: '0.1',
    title: source.title.trim(),
    summary: source.summary.trim(),
    soft_label: source.soft_label,
    tags,
    key_points: keyPoints,
    tasks,
    events,
    decision: sanitizeDecision(source.decision, rawText),
  };
  if (!payload.title || !payload.summary) {
    throw new OrganizerError('schema', '整理结果缺少标题或摘要', { parsedJson: safeStringify(candidate) });
  }
  return payload;
}

function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

export interface OrganizeResult {
  payload: OrganizePayload;
  provider: AiProvider;
  model: string;
  promptVersion: string;
  schemaVersion: string;
  rawOutput: string;
  latencyMs: number;
}

function renderPrompt(rawText: string, now: Date, tz: string): string {
  const template = readFileSync(join(ASSETS_ROOT, 'prompts', 'organize.v0.md'), 'utf8');
  const schemaText = readFileSync(join(ASSETS_ROOT, 'spec', 'organize.schema.json'), 'utf8');
  const parts = getTzParts(now, tz);
  const key = dateKeyFromParts(parts);
  const replacements: Record<string, string> = {
    schema_json: schemaText,
    now: formatIsoWithOffset(now, tz),
    weekday: cnWeekday(weekdayOfKey(key)),
    timezone: tz,
    raw_text_json: JSON.stringify(rawText),
  };
  return template.replace(/\{\{(schema_json|now|weekday|timezone|raw_text_json)\}\}/g, (_match, name: string) => replacements[name] ?? '');
}

/**
 * OpenCode Go requires a per-conversation routing header. DSH's pi-ai adapter
 * sends it as `x-opencode-session`; this app uses the same header, with a
 * stable `ses_<hash>` identifier derived from the card when available.
 */
export function openCodeSessionId(seed?: string): string {
  const value = seed
    ? createHash('sha256').update(seed).digest('hex').slice(0, 24)
    : randomUUID().replaceAll('-', '');
  return `ses_${value}`;
}

function extractJsonObject(rawOutput: string): unknown {
  let text = rawOutput.trim().replace(/^\uFEFF/, '');
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        // fall through to the stable error below
      }
    }
    throw new OrganizerError('invalid_json', '模型输出不是合法 JSON', { rawOutput });
  }
}

function responseText(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const choices = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
    return joined || null;
  }
  return null;
}

function buildRemoteHeaders(config: RemoteRuntimeConfig, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${config.apiKey}`,
    'User-Agent': `external-brain/${APP_VERSION}`,
  };
  if (config.id === 'opencode-go') {
    headers['x-opencode-session'] = sessionId || openCodeSessionId();
    headers['x-opencode-client'] = 'external-brain';
  }
  Object.assign(headers, config.extraHeaders);
  return headers;
}

function resolveConfigOrThrow(db: DatabaseSync, provider: unknown, draft?: Partial<ProviderDraftInput>): RemoteRuntimeConfig {
  try {
    return resolveRemoteConfig(db, provider, draft);
  } catch (error) {
    if (error instanceof ModelSettingsError) {
      throw new OrganizerError('config', error.message, { fatal: true });
    }
    throw error;
  }
}

function redactSecret(text: string, secret: string): string {
  return secret ? text.replaceAll(secret, '[redacted]') : text;
}

async function callRemoteProvider(
  provider: RemoteProvider,
  rawText: string,
  now: Date,
  tz: string,
  db: DatabaseSync,
  options: { sessionId?: string } = {},
): Promise<{ rawOutput: string; model: string; provider: RemoteProvider }> {
  const config = resolveConfigOrThrow(db, provider);
  const prompt = renderPrompt(rawText, now, tz);
  const headers = buildRemoteHeaders(config, options.sessionId);

  const body: Record<string, unknown> = {
    model: config.model,
    messages: [
      { role: 'system', content: prompt },
      { role: 'user', content: '只输出整理后的 JSON 对象。' },
    ],
    max_tokens: config.maxTokens,
    stream: false,
  };
  if (config.temperature !== undefined) body.temperature = config.temperature;
  if (config.useJsonMode) body.response_format = { type: 'json_object' };

  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    const isAbort = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new OrganizerError(isAbort ? 'timeout' : 'network', isAbort ? `${config.label} 请求超时` : `无法连接 ${config.label}`);
  }
  const bodyText = await response.text();
  if (!response.ok) {
    let message = bodyText.slice(0, 300);
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
      const parsedError = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
      message = parsedError || parsed.message || message;
    } catch {
      // Keep the short raw body; it never includes our API key.
    }
    const kind = response.status === 429 ? 'rate_limit' : response.status === 401 || response.status === 403 ? 'auth' : 'network';
    throw new OrganizerError(kind, `${config.label} 返回 ${response.status}：${redactSecret(message, config.apiKey)}`, {
      rawOutput: redactSecret(bodyText, config.apiKey),
      fatal: response.status === 401 || response.status === 403,
    });
  }
  let data: unknown;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new OrganizerError('invalid_json', `${config.label} 响应不是合法 JSON`, { rawOutput: bodyText });
  }
  const content = responseText(data);
  if (!content || !content.trim()) {
    throw new OrganizerError('empty_response', `${config.label} 没有返回内容`, { rawOutput: bodyText });
  }
  return { rawOutput: content, model: config.model, provider };
}

export async function organizeWithProvider(
  rawText: string,
  now: Date,
  tz: string,
  options: { sessionId?: string; db?: DatabaseSync } = {},
): Promise<OrganizeResult> {
  const started = Date.now();
  const db = options.db ?? getDb();
  const provider = activeProviderName(db);
  if (provider === 'local') {
    const candidate = localOrganize(rawText, now, tz);
    const payload = validatePayload(candidate, rawText);
    const rawOutput = JSON.stringify(payload);
    return {
      payload,
      provider: 'local',
      model: 'local-rules-v0',
      promptVersion: LOCAL_PROMPT_VERSION,
      schemaVersion: SCHEMA_VERSION,
      rawOutput,
      latencyMs: Date.now() - started,
    };
  }

  const { rawOutput, model } = await callRemoteProvider(provider, rawText, now, tz, db, { sessionId: options.sessionId });
  let candidate: unknown;
  try {
    candidate = extractJsonObject(rawOutput);
  } catch (error) {
    if (error instanceof OrganizerError) error.rawOutput = rawOutput;
    throw error;
  }
  let payload: OrganizePayload;
  try {
    payload = validatePayload(candidate, rawText);
  } catch (error) {
    if (error instanceof OrganizerError) {
      error.rawOutput = rawOutput;
      error.parsedJson = safeStringify(candidate);
    }
    throw error;
  }
  return {
    payload,
    provider,
    model,
    promptVersion: PROMPT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    rawOutput,
    latencyMs: Date.now() - started,
  };
}

export interface ConnectionTestResult {
  ok: true;
  provider: RemoteProvider;
  model: string;
  latencyMs: number;
  endpoint: string;
}

/** Test an unsaved form draft (or the saved config when a field is omitted) without storing it. */
export async function testProviderConnection(
  db: DatabaseSync,
  draft: Partial<ProviderDraftInput>,
): Promise<ConnectionTestResult> {
  const started = Date.now();
  const config = resolveConfigOrThrow(db, draft.provider, draft);
  const headers = buildRemoteHeaders(config);
  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        max_tokens: 16,
        stream: false,
      }),
      signal: AbortSignal.timeout(Math.min(config.timeoutMs, 15000)),
    });
  } catch (error) {
    const isAbort = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new OrganizerError(isAbort ? 'timeout' : 'network', isAbort ? `${config.label} 连接超时` : `无法连接 ${config.label}`);
  }
  const bodyText = await response.text();
  if (!response.ok) {
    let message = bodyText.slice(0, 300);
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string } | string; message?: string };
      const parsedError = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
      message = parsedError || parsed.message || message;
    } catch {
      // Keep a short raw body.
    }
    const kind = response.status === 429 ? 'rate_limit' : response.status === 401 || response.status === 403 ? 'auth' : 'network';
    const hint = response.status === 401 || response.status === 403 ? '请检查 API Key 是否正确、是否有该模型权限。' : '';
    throw new OrganizerError(kind, `${config.label} 返回 ${response.status}：${redactSecret(message, config.apiKey)}${hint ? ` ${hint}` : ''}`, {
      rawOutput: redactSecret(bodyText, config.apiKey),
      fatal: response.status === 401 || response.status === 403,
    });
  }
  let data: unknown;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new OrganizerError('invalid_json', `${config.label} 返回了 200，但响应不是 OpenAI 兼容的 JSON`);
  }
  const choices = (data as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices)) {
    throw new OrganizerError('invalid_json', `${config.label} 的响应格式不符合 OpenAI 兼容接口（缺少 choices）`);
  }
  return {
    ok: true,
    provider: config.id,
    model: config.model,
    latencyMs: Date.now() - started,
    endpoint: config.endpoint,
  };
}
