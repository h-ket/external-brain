'use client';

import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '@/lib/client';

export default function LoginScreen({
  timezone,
  provider,
  showDefaultHint,
  onSuccess,
}: {
  timezone: string;
  provider: 'local' | 'deepseek' | 'opencode-go';
  showDefaultHint: boolean;
  onSuccess: () => void;
}) {
  const [passcode, setPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!passcode || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await api('/api/v1/auth/login', { method: 'POST', json: { passcode } });
      setPasscode('');
      onSuccess();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <div className="brand-lockup">
          <span className="mark" aria-hidden="true" />
          <span className="brand">外置大脑</span>
        </div>
        <h1 className="login-title">把任何想记住的东西丢进来。</h1>
        <p className="login-sub">原文先被接住，AI 再替你整理。安静、可信，随时能找回来。</p>
        <form onSubmit={submit} className="login-form">
          <label htmlFor="passcode">访问口令</label>
          <div className="login-row">
            <input
              id="passcode"
              name="passcode"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
              placeholder="输入你的口令"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'login-error' : undefined}
            />
            <button className="btn btn-primary" type="submit" disabled={!passcode || submitting}>
              {submitting ? '正在进入…' : '进入'}
            </button>
          </div>
          {error && <p className="inline-error" id="login-error" role="alert">{error}</p>}
          {showDefaultHint && (
            <p className="login-hint">本地开发尚未设置口令，默认口令是 <code>external-brain</code>。正式使用前请按 README 设置 <code>BRAIN_PASSCODE_HASH</code>。</p>
          )}
        </form>
        <p className="login-foot">
          {provider === 'deepseek'
            ? '整理元数据时会将原文发送给已配置的 DeepSeek 服务。'
            : provider === 'opencode-go'
              ? '整理元数据时会将原文发送给已配置的 OpenCode Go 服务。'
              : '当前使用本地规则整理器，不调用外部模型；配置 DeepSeek 或 OpenCode Go 后可切换。'}
          <span className="login-foot-sep">·</span>
          {timezone}
        </p>
      </div>
    </main>
  );
}
