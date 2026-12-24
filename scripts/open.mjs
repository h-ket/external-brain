#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

function loadEnvFiles(directory) {
  const explicitKeys = new Set(Object.keys(process.env));
  for (const filename of ['.env', '.env.local']) {
    const file = join(directory, filename);
    if (!existsSync(file)) continue;
    for (const rawLine of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('export ')) line = line.slice(7).trim();
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || explicitKeys.has(key)) continue;
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        const quote = value[0];
        value = value.slice(1, -1);
        if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      } else {
        value = value.replace(/\s+#.*$/, '').trim();
      }
      process.env[key] = value;
    }
  }
}

loadEnvFiles(process.env.EB_ENV_DIR ? resolve(process.env.EB_ENV_DIR) : root);
const webRoot = join(root, 'packages', 'web');
const production = process.argv.includes('--production');
const noBrowser = process.argv.includes('--no-browser') || process.env.EB_OPEN_NO_BROWSER === '1';
const webPort = Number(process.env.EB_PORT || process.env.PORT || 3000);
const corePort = Number(process.env.CORE_PORT || 4100);
if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535 || !Number.isInteger(corePort) || corePort < 1 || corePort > 65535) {
  console.error('端口无效：请检查 EB_PORT / CORE_PORT。');
  process.exit(1);
}
const webHost = process.env.EB_HOST || '127.0.0.1';
const coreUrl = (process.env.CORE_URL || `http://127.0.0.1:${corePort}`).replace(/\/+$/, '');
const webUrl = `http://localhost:${webPort}`;
const coreHealth = `${coreUrl}/api/v1/health`;
const webHealth = `http://127.0.0.1:${webPort}/api/v1/health`;
const coreEntry = join(root, 'packages', 'core', 'dist', 'server-cli.js');
const nextBin = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const children = [];

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return { reachable: true, ours: false };
    const data = await response.json().catch(() => null);
    return { reachable: true, ours: data?.name === 'external-brain' };
  } catch {
    return { reachable: false, ours: false };
  }
}

async function probeWeb() {
  try {
    const response = await fetch(`http://127.0.0.1:${webPort}/`, { signal: AbortSignal.timeout(800) });
    const html = await response.text();
    return { reachable: true, ours: response.ok && html.includes('外置大脑') };
  } catch {
    return { reachable: false, ours: false };
  }
}

function openBrowser(url) {
  if (noBrowser) {
    console.log(`浏览器未自动打开（--no-browser）。请访问：${url}`);
    return;
  }
  let command;
  let args;
  if (process.platform === 'win32') { command = 'cmd'; args = ['/c', 'start', '', url]; }
  else if (process.platform === 'darwin') { command = 'open'; args = [url]; }
  else { command = 'xdg-open'; args = [url]; }
  const opener = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
  opener.on('error', () => console.log(`无法自动打开浏览器，请手动访问：${url}`));
  opener.unref();
}

function newestMtime(directory) {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    const stat = statSync(full);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(full) : stat.mtimeMs);
  }
  return newest;
}

function ensureCoreBuilt() {
  const srcRoot = join(root, 'packages', 'core', 'src');
  if (production) {
    if (!existsSync(coreEntry)) {
      console.error('Core 尚未构建。请先运行 npm run build。');
      process.exit(1);
    }
    return;
  }
  if (existsSync(coreEntry) && statSync(coreEntry).mtimeMs >= newestMtime(srcRoot)) return;
  console.log('正在构建 Core…');
  const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const result = spawnSync(process.execPath, [tscBin, '-p', join(root, 'packages', 'core', 'tsconfig.json')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('Core 构建失败。');
    process.exit(result.status || 1);
  }
}

function startChild(label, command, args, cwd, env) {
  const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code) => {
    if (!stopping) console.error(`[${label}] 已退出（${code ?? 'unknown'}）`);
  });
  child.on('error', (error) => console.error(`[${label}] 启动失败：${error.message}`));
  return child;
}

function runDailyBackup() {
  if (process.env.EB_DISABLE_AUTO_BACKUP === '1') return;
  const configured = process.env.DATABASE_PATH || './data/brain.db';
  if (configured === ':memory:') return;
  const databasePath = isAbsolute(configured) ? configured : resolve(root, configured);
  if (!existsSync(databasePath)) return;
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'backup.mjs'), '--daily'], {
    cwd: root,
    env: process.env,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim().split(/\r?\n/).at(-1) || `退出码 ${result.status}`;
    console.error(`[backup] 自动备份失败（不影响本次启动）：${detail}`);
    return;
  }
  const output = (result.stdout || '').trim();
  if (output.includes('已生成')) console.log(output);
}

async function waitUntil(url, timeoutMs, child) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.killed)) return 'exited';
    const status = await probe(url);
    if (status.ours) return 'ready';
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  return 'timeout';
}

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      try { child.kill(signal); } catch { /* noop */ }
    }
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

const webStatus = await probeWeb();
if (webStatus.reachable && !webStatus.ours) {
  console.error(`Web 端口 ${webPort} 已被其他程序占用。可设置 EB_PORT 换一个端口。`);
  process.exit(1);
}

ensureCoreBuilt();
if (production && !existsSync(join(webRoot, '.next', 'BUILD_ID'))) {
  console.error('Web 尚未构建。请先运行 npm run build。');
  process.exit(1);
}

const coreStatus = await probe(coreHealth);
if (coreStatus.reachable && !coreStatus.ours) {
  console.error(`Core 端口 ${corePort} 已被其他程序占用。可设置 CORE_PORT 换一个端口。`);
  process.exit(1);
}
if (webStatus.ours && coreStatus.ours) {
  console.log(`外置大脑已经在运行：${webUrl}`);
  openBrowser(webUrl);
  process.exit(0);
}
if (!coreStatus.ours) {
  runDailyBackup();
  console.log('正在启动 Core…');
  const coreChild = startChild('core', process.execPath, [coreEntry], root, {
    ...process.env,
    NODE_ENV: production ? 'production' : 'development',
    CORE_HOST: '127.0.0.1',
    CORE_PORT: String(corePort),
  });
  const coreStart = await waitUntil(coreHealth, 30_000, coreChild);
  if (coreStart !== 'ready') {
    console.error(coreStart === 'exited'
      ? 'Core 启动失败，请查看上方的配置检查或错误日志。'
      : '等待 Core 启动超时。请查看上面的日志。');
    shutdown('SIGTERM');
    process.exit(1);
  }
}

if (!webStatus.ours) {
  console.log(`正在启动 Web${production ? '（生产模式）' : '（开发模式）'}…`);
  const webArgs = production
    ? [nextBin, 'start', '-H', webHost, '-p', String(webPort)]
    : [nextBin, 'dev', '-H', webHost, '-p', String(webPort)];
  const webChild = startChild('web', process.execPath, webArgs, webRoot, {
    ...process.env,
    NODE_ENV: production ? 'production' : 'development',
    CORE_URL: coreUrl,
  });
  const webStart = await waitUntil(webHealth, 120_000, webChild);
  if (webStart !== 'ready') {
    console.error(webStart === 'exited'
      ? 'Web 启动失败，请查看上方错误日志。'
      : '等待 Web 启动超时。请查看上面的日志。');
    shutdown('SIGTERM');
    process.exit(1);
  }
}

console.log(`\n外置大脑已就绪：${webUrl}（Core：${coreUrl}）`);
openBrowser(webUrl);
if (noBrowser) {
  // Keep the dev/start process attached like a normal server process.
}
