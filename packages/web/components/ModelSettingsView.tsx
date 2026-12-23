'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';

type Provider = 'local' | 'deepseek' | 'opencode-go';
type RemoteProvider = Exclude<Provider, 'local'>;

interface PublicProvider {
  provider: RemoteProvider;
  label: string;
  model: string;
  baseUrl: string;
  apiKey: {
    configured: boolean;
    source: 'settings' | 'environment' | 'none';
    hint: string | null;
    stored: boolean;
    readable: boolean;
  };
  extraHeaders: {
    configured: boolean;
    source: 'settings' | 'environment' | 'none';
    names: string[];
    readable: boolean;
  };
  updatedAt: string | null;
}

interface ModelSettingsData {
  activeProvider: Provider;
  activeSource: 'settings' | 'environment';
  local: { label: string; model: string };
  providers: Record<RemoteProvider, PublicProvider>;
}

const PROVIDER_OPTIONS: Array<{ id: Provider; label: string; hint: string }> = [
  { id: 'local', label: '本地规则', hint: '不联网，无需 Key' },
  { id: 'deepseek', label: 'DeepSeek', hint: '官方 API' },
  { id: 'opencode-go', label: 'OpenCode Go', hint: 'DSH 同款路由' },
];

function providerName(provider: Provider): string {
  if (provider === 'opencode-go') return 'OpenCode Go';
  if (provider === 'deepseek') return 'DeepSeek';
  return '本地规则';
}

export default function ModelSettingsView({
  onNotice,
  onSaved,
}: {
  onNotice: (message: string) => void;
  onSaved: (provider: Provider, model: string) => void;
}) {
  const [data, setData] = useState<ModelSettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Provider>('local');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [extraHeaders, setExtraHeaders] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [clearExtraHeaders, setClearExtraHeaders] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  function applyProvider(view: ModelSettingsData, provider: Provider) {
    setSelected(provider);
    setApiKey('');
    setExtraHeaders('');
    setClearApiKey(false);
    setClearExtraHeaders(false);
    setTestResult(null);
    setError('');
    if (provider === 'local') {
      setModel(view.local.model);
      setBaseUrl('');
    } else {
      setModel(view.providers[provider].model);
      setBaseUrl(view.providers[provider].baseUrl);
    }
  }

  async function loadSettings(preserveSelection = false) {
    setLoading(true);
    try {
      const response = await api<ModelSettingsData>('/api/v1/settings/model');
      setData(response);
      if (!preserveSelection) applyProvider(response, response.activeProvider);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSettings();
  }, []);

  function selectProvider(provider: Provider) {
    if (!data || provider === selected) return;
    applyProvider(data, provider);
  }

  function draftPayload() {
    const payload: Record<string, unknown> = { provider: selected };
    if (selected === 'local') return payload;
    if (apiKey.trim()) payload.apiKey = apiKey.trim();
    if (clearApiKey) payload.clearApiKey = true;
    payload.model = model;
    payload.baseUrl = baseUrl;
    if (clearExtraHeaders) payload.clearExtraHeaders = true;
    else if (extraHeaders.trim()) payload.extraHeaders = extraHeaders;
    return payload;
  }

  async function testConnection() {
    if (!data || selected === 'local' || testing) return;
    setTesting(true);
    setError('');
    setTestResult(null);
    try {
      const response = await api<{ ok: true; provider: RemoteProvider; model: string; latencyMs: number }>(
        '/api/v1/settings/model/test',
        { method: 'POST', json: draftPayload() },
      );
      setTestResult({ ok: true, message: `连接成功 · ${providerName(response.provider)} · ${response.model} · ${response.latencyMs} ms` });
    } catch (err) {
      setTestResult({ ok: false, message: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!data || saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await api<ModelSettingsData>('/api/v1/settings/model', {
        method: 'PUT',
        json: draftPayload(),
      });
      setData(response);
      applyProvider(response, response.activeProvider);
      const activeModel = response.activeProvider === 'local'
        ? response.local.model
        : response.providers[response.activeProvider].model;
      onSaved(response.activeProvider, activeModel);
      onNotice(`模型设置已保存，当前使用 ${providerName(response.activeProvider)}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) {
    return <section className="model-view" aria-label="模型设置"><div className="view-loading" role="status">正在读取模型设置…</div></section>;
  }

  if (!data) {
    return (
      <section className="model-view" aria-label="模型设置">
        <div className="inline-error" role="alert">
          {error || '模型设置读取失败'}
          <button type="button" className="inline-retry" onClick={() => void loadSettings()}>重试</button>
        </div>
      </section>
    );
  }

  const provider = selected === 'local' ? null : data.providers[selected];
  const currentModel = data.activeProvider === 'local' ? data.local.model : data.providers[data.activeProvider].model;
  const headerNames = provider?.extraHeaders.names ?? [];

  return (
    <section className="model-view" aria-label="模型设置">
      <div className="view-head">
        <p className="view-kicker">选择由谁来整理你丢进来的内容</p>
        <p className="view-sub">
          网页设置会覆盖环境变量。API Key 只保存在服务端并加密存储；完整 Key 不会回显，也不会进入导出或浏览器存储。
        </p>
      </div>

      <div className="model-current" role="status">
        <span className="model-current-dot" aria-hidden="true" />
        <div>
          <strong>当前使用：{providerName(data.activeProvider)} · {currentModel}</strong>
          <span>{data.activeSource === 'settings' ? '来自网页模型设置' : '来自环境变量或自动选择'}</span>
        </div>
      </div>

      <details className="api-help model-advanced">
        <summary>高级：加密与密钥恢复说明</summary>
        <div className="api-help-body">
          <p>网页保存的 API Key 与额外请求头值使用 AES-256-GCM 加密。加密密钥由服务端 <code>SESSION_SECRET</code> 派生；运维可以另设稳定的 <code>MODEL_SETTINGS_SECRET</code> 作为独立加密密钥。</p>
          <p>如果更换了加密所用的密钥，原 Key 会无法解密；在页面重新填写即可，原始卡片与版本不受影响。备份与恢复时请一并保留对应的服务端密钥。</p>
        </div>
      </details>

      {error && <div className="inline-error" role="alert">{error}</div>}

      <div className="provider-options" role="radiogroup" aria-label="整理服务提供商">
        {PROVIDER_OPTIONS.map((option) => {
          const active = selected === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`provider-option ${active ? 'is-selected' : ''}`}
              onClick={() => selectProvider(option.id)}
            >
              <span className="provider-radio" aria-hidden="true" />
              <span>
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </span>
              {data.activeProvider === option.id && <em>当前</em>}
            </button>
          );
        })}
      </div>

      <form className="model-form" onSubmit={saveSettings} autoComplete="off">
        {selected === 'local' ? (
          <div className="model-local-note">
            <strong>本地规则整理器</strong>
            <p>不需要 API Key，也不会发出网络请求。它按确定性规则解析时间和待办，适合离线体验或作为远程模型失败时的备用方式。</p>
          </div>
        ) : (
          <>
            <div className="model-field">
              <label htmlFor="model-api-key">API Key</label>
              <input
                id="model-api-key"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                placeholder={provider?.apiKey.configured
                  ? `已${provider.apiKey.source === 'settings' ? '保存' : '配置'}（尾号 ${provider.apiKey.hint ?? '••••'}），留空保持不变`
                  : '粘贴 API Key'}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  if (event.target.value) setClearApiKey(false);
                  setTestResult(null);
                }}
              />
              {provider && !provider.apiKey.readable ? (
                <p className="field-status warn" role="alert">已保存的 Key 无法解密。请确认 SESSION_SECRET 未变化，然后在这里重新填写并保存。</p>
              ) : clearApiKey ? (
                <p className="field-status warn">
                  保存后会清除网页中保存的 Key，并尝试使用环境变量中的 Key。
                  <button type="button" className="link-action" onClick={() => setClearApiKey(false)}>撤销清除</button>
                </p>
              ) : provider?.apiKey.source === 'settings' ? (
                <p className="field-status ok">
                  已加密保存，尾号 {provider.apiKey.hint ?? '••••'}。留空保持现有 Key。
                  <button type="button" className="link-action" onClick={() => { setClearApiKey(true); setApiKey(''); }}>清除已保存的 Key</button>
                </p>
              ) : provider?.apiKey.source === 'environment' ? (
                <p className="field-status ok">当前使用环境变量中的 Key（尾号 {provider.apiKey.hint ?? '••••'}）；填写新 Key 并保存会覆盖它。</p>
              ) : (
                <p className="field-status warn">还没有配置 API Key。填写后才能测试连接或保存这个提供商。</p>
              )}
              <span className="field-hint">只以密码框提交，不会写入 localStorage；服务端日志与导出也不包含它。</span>
            </div>

            <div className="model-field">
              <label htmlFor="model-name">模型</label>
              <input
                id="model-name"
                value={model}
                maxLength={160}
                spellCheck={false}
                onChange={(event) => { setModel(event.target.value); setTestResult(null); }}
              />
              <span className="field-hint">
                {selected === 'opencode-go'
                  ? '默认 deepseek-v4.1-flash（与 DSH 一致），也可以填 OpenCode Go 的其他模型名。'
                  : '默认 deepseek-chat，可按需要改成 deepseek-reasoner 等。'}
              </span>
            </div>

            <div className="model-field">
              <label htmlFor="model-base-url">Base URL</label>
              <input
                id="model-base-url"
                value={baseUrl}
                spellCheck={false}
                onChange={(event) => { setBaseUrl(event.target.value); setTestResult(null); }}
              />
              <span className="field-hint">
                {selected === 'opencode-go'
                  ? '默认 https://opencode.ai/inference/go/openai/v1；会自动补 /chat/completions 并带 x-opencode-session。'
                  : '默认 https://api.deepseek.com；也可以填兼容的代理或网关地址。'}
              </span>
            </div>

            <div className="model-field">
              <label htmlFor="model-extra-headers">额外请求头（可选）</label>
              <textarea
                id="model-extra-headers"
                rows={3}
                value={extraHeaders}
                spellCheck={false}
                placeholder={provider?.extraHeaders.configured
                  ? `已配置：${headerNames.join('、') || '（空）'}。值不会回显；留空保持，填写 JSON 可替换。`
                  : '例如 {"X-Trace":"external-brain"}'}
                onChange={(event) => { setExtraHeaders(event.target.value); setTestResult(null); }}
              />
              {provider?.extraHeaders.configured && (
                <div className="field-status">
                  <span>
                    {provider.extraHeaders.readable
                      ? `${provider.extraHeaders.source === 'environment' ? '环境变量中' : '已加密保存'}的额外请求头：${headerNames.join('、') || '（已禁用）'}`
                      : '已保存的额外请求头无法解密，请重新填写或清除。'}
                  </span>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={clearExtraHeaders}
                      onChange={(event) => { setClearExtraHeaders(event.target.checked); setTestResult(null); }}
                    />
                    保存时清除额外请求头
                  </label>
                </div>
              )}
              <span className="field-hint">
                {selected === 'opencode-go'
                  ? 'OpenCode Go 所需的认证、会话和客户端请求头已自动设置，无需在这里填写；这里只用于额外网关或自定义认证。'
                  : '值会加密保存且不回显；额外请求头可以覆盖默认请求头，适合网关或自定义认证。'}
              </span>
            </div>

            {selected === 'opencode-go' && (
              <div className="auto-headers" aria-label="自动设置的 OpenCode Go 请求头">
                <strong>OpenCode Go 自动设置的请求头</strong>
                <ul>
                  <li><code>Authorization</code><span>Bearer &lt;已保存的 API Key&gt;</span></li>
                  <li><code>x-opencode-session</code><span>每次请求自动生成 <code>ses_…</code></span></li>
                  <li><code>x-opencode-client</code><span>external-brain</span></li>
                  <li><code>Content-Type</code><span>application/json</span></li>
                  <li><code>Accept</code><span>application/json</span></li>
                  <li><code>User-Agent</code><span>external-brain/&lt;version&gt;</span></li>
                </ul>
                <p>无需手动填写或复制会话 ID；测试连接和正式整理任务都会自动带上。</p>
              </div>
            )}

            {testResult && (
              <div className={`model-test-result ${testResult.ok ? 'ok' : 'fail'}`} role={testResult.ok ? 'status' : 'alert'}>
                {testResult.message}
              </div>
            )}
          </>
        )}

        <div className="model-actions">
          {selected !== 'local' && (
            <button type="button" className="btn" onClick={() => void testConnection()} disabled={testing || saving}>
              {testing ? '正在测试…' : '测试连接'}
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving || testing}>
            {saving ? '正在保存…' : '保存并启用'}
          </button>
        </div>
      </form>

      <div className="model-note">
        <strong>切换规则</strong>
        <p>保存后，新进入或重新整理的任务会使用新设置；已经发出请求的任务不会被中途切换。所有原始记录和旧版本都会保留，可随时切回本地或其他提供商。</p>
      </div>
    </section>
  );
}
