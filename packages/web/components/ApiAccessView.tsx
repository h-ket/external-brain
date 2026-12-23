'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage, formatLocalStamp } from '@/lib/client';

interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export default function ApiAccessView({
  timezone,
  onNotice,
}: {
  timezone: string;
  onNotice: (message: string) => void;
}) {
  const [tokens, setTokens] = useState<ApiTokenSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('DSH 快速捕获');
  const [creating, setCreating] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [newTokenName, setNewTokenName] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  async function loadTokens() {
    setLoading(true);
    try {
      const response = await api<{ tokens: ApiTokenSummary[] }>('/api/v1/tokens');
      setTokens(response.tokens);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadTokens();
  }, []);

  async function createToken(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    setError('');
    setCopyError('');
    try {
      const response = await api<{ token: string; apiToken: ApiTokenSummary }>('/api/v1/tokens', {
        method: 'POST',
        json: { name },
      });
      setNewToken(response.token);
      setNewTokenName(response.apiToken.name);
      setTokens((previous) => [response.apiToken, ...previous]);
      setCopied(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  }

  async function copyToken() {
    if (!newToken) return;
    setCopyError('');
    try {
      await navigator.clipboard.writeText(newToken);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyError('浏览器不允许自动复制，请手动选中上面的 Token。');
    }
  }

  async function revokeToken(id: string) {
    if (revoking) return;
    setRevoking(id);
    setError('');
    try {
      const response = await api<{ apiToken: ApiTokenSummary }>(`/api/v1/tokens/${id}`, { method: 'DELETE' });
      setTokens((previous) => previous.map((token) => (token.id === id ? response.apiToken : token)));
      setConfirmRevoke(null);
      if (newTokenName === response.apiToken.name) {
        // Keep the already-shown token visible so the user can see which one was revoked;
        // its status is now also visible in the list below.
      }
      onNotice(`API Token「${response.apiToken.name}」已撤销`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRevoking(null);
    }
  }

  const activeCount = tokens.filter((token) => !token.revokedAt).length;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const curlExample = newToken
    ? [
        `curl -X POST '${origin}/api/v1/capture' \\`,
        `  -H 'Authorization: Bearer ${newToken}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '{"text":"随手记一条","source_channel":"dsh_plugin"}'`,
      ].join('\n')
    : '';

  return (
    <section className="api-view" aria-label="API 访问">
      <div className="view-head">
        <p className="view-kicker">给 DSH、脚本或快捷指令的一把钥匙</p>
        <p className="view-sub">
          API Token 可以调用捕获、读取、搜索等全部 API，权限等同于登录。它只在生成时完整显示一次；请只放在可信设备，不要贴到公开场合。
        </p>
      </div>

      {error && <div className="inline-error" role="alert">{error}<button type="button" className="inline-retry" onClick={() => void loadTokens()}>重试</button></div>}

      <form className="token-create" onSubmit={createToken}>
        <label htmlFor="token-name">Token 名称</label>
        <div className="token-create-row">
          <input
            id="token-name"
            value={name}
            maxLength={48}
            placeholder="例如：DSH 快速捕获"
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || creating}>
            {creating ? '正在生成…' : '生成 API Token'}
          </button>
        </div>
        <span className="field-hint">名称只用于你自己辨认，例如“电脑上的 DSH”或“手机快捷指令”。</span>
      </form>

      {newToken && (
        <div className="token-reveal" role="status">
          <div className="token-reveal-head">
            <div>
              <strong>已生成「{newTokenName}」</strong>
              <span>只显示这一次。离开或刷新页面后无法再次查看完整 Token。</span>
            </div>
            <button type="button" className="btn btn-small" onClick={() => void copyToken()}>
              {copied ? '已复制' : '复制 Token'}
            </button>
          </div>
          <code className="token-value">{newToken}</code>
          {copyError && <p className="inline-error" role="alert">{copyError}</p>}
          <details className="api-example">
            <summary>用 curl 试一次快速捕获</summary>
            <pre>{curlExample}</pre>
          </details>
          <button type="button" className="link-action" onClick={() => { setNewToken(null); setCopied(false); setCopyError(''); }}>我已保存，收起 Token</button>
        </div>
      )}

      <div className="token-section-head">
        <h2>已有 Token</h2>
        <span>{activeCount} 个有效</span>
      </div>
      {loading && tokens.length === 0 ? (
        <div className="view-loading" role="status">正在读取 Token…</div>
      ) : tokens.length === 0 && !error ? (
        <div className="empty compact api-empty">
          <div className="empty-mark" />
          <h2>还没有 API Token</h2>
          <p>生成一个，就可以让 DSH 或脚本把内容直接丢进外置大脑，不用打开网页。</p>
        </div>
      ) : (
        <ul className="token-list">
          {tokens.map((token) => (
            <li className={`token-item ${token.revokedAt ? 'is-revoked' : ''}`} key={token.id}>
              <div className="token-info">
                <strong>{token.name}</strong>
                <code>{token.prefix}…</code>
                <span>
                  创建于 {formatLocalStamp(token.createdAt, timezone)}
                  {' · '}
                  {token.lastUsedAt ? `最近使用 ${formatLocalStamp(token.lastUsedAt, timezone)}` : '尚未使用'}
                </span>
              </div>
              {token.revokedAt ? (
                <span className="token-revoked">已撤销</span>
              ) : confirmRevoke === token.id ? (
                <div className="token-confirm" role="group" aria-label="确认撤销 Token">
                  <span>撤销后立即失效</span>
                  <div>
                    <button type="button" className="btn btn-small danger-solid" disabled={revoking === token.id} onClick={() => void revokeToken(token.id)}>
                      {revoking === token.id ? '撤销中…' : '确认撤销'}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setConfirmRevoke(null)}>取消</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="btn btn-small danger-text" onClick={() => setConfirmRevoke(token.id)}>撤销</button>
              )}
            </li>
          ))}
        </ul>
      )}

      <details className="api-help">
        <summary>API 可以做什么</summary>
        <div className="api-help-body">
          <p>在请求头中带上 <code>Authorization: Bearer &lt;你的 Token&gt;</code>，即可调用：</p>
          <ul>
            <li><code>POST /api/v1/capture</code> 或 <code>POST /api/v1/raw-items</code>：收下文字/链接；可传 <code>source_channel</code>，如 <code>dsh_plugin</code>。</li>
            <li><code>GET /api/v1/cards</code>、<code>GET /api/v1/cards/:id</code>：读信息流与卡片详情。</li>
            <li><code>GET /api/v1/search?q=…</code>、<code>GET /api/v1/agenda</code>：搜索与安排。</li>
            <li><code>PATCH /api/v1/tasks/:id</code>、<code>PATCH /api/v1/decisions/:id</code>：完成待办与处理待决定。</li>
          </ul>
          <p>完整说明见项目文档 <code>docs/05-v0.1.1.md</code>。Token 管理接口只能从已登录的浏览器会话调用，不能用一个 Token 再生成新 Token。</p>
        </div>
      </details>
    </section>
  );
}
