import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scryptSync, timingSafeEqual } from 'node:crypto';

/** Small dependency-free dotenv parser used by the headless Core process. */
export function parseEnvContent(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    values[key] = value;
  }
  return values;
}

/**
 * Load `.env` then `.env.local` from the project directory without replacing
 * variables explicitly supplied by the launching process. This gives Core the
 * same [.env.local] behavior Next.js has for Web.
 */
export function loadEnvFiles(cwd: string = process.env.EB_ENV_DIR || process.cwd()): string[] {
  const loaded: string[] = [];
  const explicitKeys = new Set(Object.keys(process.env));
  for (const filename of ['.env', '.env.local']) {
    const file = join(cwd, filename);
    if (!existsSync(file)) continue;
    const parsed = parseEnvContent(readFileSync(file, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (!explicitKeys.has(key)) process.env[key] = value;
    }
    loaded.push(file);
  }
  return loaded;
}

function looksLikeDefaultPasscodeHash(hash: string): boolean {
  const parts = hash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const derived = scryptSync('external-brain', parts[1], 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(parts[2], 'hex');
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** Fail fast instead of silently serving a production process with development defaults. */
export function validateProductionConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const problems: string[] = [];
  const hash = (env.BRAIN_PASSCODE_HASH || '').trim();
  const plain = (env.BRAIN_PASSCODE || '').trim();
  if (!hash && !plain) {
    problems.push('必须设置 BRAIN_PASSCODE_HASH（推荐）或至少 12 个字符的 BRAIN_PASSCODE。');
  }
  if (hash) {
    if (!/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(hash)) {
      problems.push('BRAIN_PASSCODE_HASH 格式无效，请用 npm run passcode -- "..." 重新生成。');
    } else if (looksLikeDefaultPasscodeHash(hash)) {
      problems.push('不能在生产环境使用默认开发口令 external-brain。');
    }
  } else if (plain) {
    if (plain === 'external-brain') problems.push('不能在生产环境使用默认开发口令 external-brain。');
    else if (plain.length < 12) problems.push('BRAIN_PASSCODE 至少需要 12 个字符，建议改用 BRAIN_PASSCODE_HASH。');
  }
  const session = (env.SESSION_SECRET || '').trim();
  if (!session) problems.push('必须设置 SESSION_SECRET。');
  else if (session.length < 32) problems.push('SESSION_SECRET 至少需要 32 个字符（推荐随机 32 字节以上）。');
  const modelSecret = (env.MODEL_SETTINGS_SECRET || '').trim();
  if (modelSecret && modelSecret.length < 32) {
    problems.push('MODEL_SETTINGS_SECRET 至少需要 32 个字符。');
  }
  if (problems.length) {
    throw new Error(`[external-brain core] 生产配置检查失败：\n- ${problems.join('\n- ')}\n请先配置 .env.local 或进程环境变量。`);
  }
  if (!hash && plain) {
    console.warn('[external-brain core] 正在使用明文 BRAIN_PASSCODE；生产环境建议改用 BRAIN_PASSCODE_HASH。');
  }
}
