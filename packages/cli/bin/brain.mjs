#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const DEFAULT_URL = process.env.BRAIN_URL || 'http://127.0.0.1:4100';
const HELP = `外置大脑 CLI v${VERSION}

用法：
  brain health [--json]                         检查 Core 服务
  brain capture <文字...> [--stdin] [--wait]    丢进外置大脑（source_channel=cli）
  brain list [--limit 20]                       最近卡片
  brain search <关键词...>                      搜索原文与元数据
  brain show <cardId>                           查看卡片
  brain agenda                                  查看安排（过期 / 今天 / 接下来）
  brain task done <taskId>                      完成待办
  brain task reopen <taskId>                    恢复待办
  brain export [--output 文件]                  导出 JSON

全局选项：
  --url <地址>      默认 $BRAIN_URL 或 http://127.0.0.1:4100
  --token <Token>   默认 $BRAIN_TOKEN；建议使用环境变量
  --json            输出原始 JSON（适合脚本）

示例：
  $env:BRAIN_TOKEN='eb_...'; brain capture "周五下午三点开评审会"
  brain search 评审
  brain task done task_...

首次使用：在 Web 的“更多 → API 访问”生成 Token，然后：
  $env:BRAIN_URL='http://127.0.0.1:4100'
  $env:BRAIN_TOKEN='eb_...'
  npm run cli -- health
`;

function parseArgs(argv) {
  const opts = { json: false, stdin: false, limit: 20, output: null, url: DEFAULT_URL, token: process.env.BRAIN_TOKEN || '' };
  const positional = [];
  let stopFlags = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (stopFlags) { positional.push(arg); continue; }
    if (arg === '--') { stopFlags = true; continue; }
    if (arg === '--json') opts.json = true;
    else if (arg === '--stdin') opts.stdin = true;
    else if (arg === '--wait') opts.wait = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--version' || arg === '-v') opts.version = true;
    else if (arg === '--url') { opts.url = argv[++i] || opts.url; }
    else if (arg === '--token') { opts.token = argv[++i] || ''; }
    else if (arg === '--limit') { opts.limit = Number(argv[++i]); }
    else if (arg === '--output' || arg === '-o') { opts.output = argv[++i] || null; }
    else positional.push(arg);
  }
  return { opts, positional };
}

class CliError extends Error {
  constructor(message, status = 1) { super(message); this.status = status; }
}

function apiBase(url) {
  return String(url || DEFAULT_URL).replace(/\/+$/, '');
}

async function request(opts, method, path, body) {
  const url = `${apiBase(opts.url)}/api/v1${path}`;
  const headers = { Accept: 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new CliError(`无法连接 Core 服务：${url}\n请先运行 npm run open，或设置 BRAIN_URL。`);
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const message = data?.error?.message || text.slice(0, 200) || `HTTP ${response.status}`;
    if (response.status === 401 && !opts.token) {
      throw new CliError('缺少 API Token。请在 Web 的“更多 → API 访问”生成，并设置 BRAIN_TOKEN，或使用 --token。');
    }
    throw new CliError(`Core 返回 ${response.status}：${message}`);
  }
  return data;
}

function requireToken(opts) {
  if (!opts.token) throw new CliError('缺少 API Token。请在 Web 的“更多 → API 访问”生成，并设置 BRAIN_TOKEN，或使用 --token。');
}

function printJson(data) { process.stdout.write(`${JSON.stringify(data, null, 2)}\n`); }

function printCardLine(card, index) {
  const labels = { generating: '整理中', needs_decision: '待决定', failed: '整理失败', trashed: '回收站' };
  const state = labels[card.state] || '已整理';
  process.stdout.write(`${index ? `${index}. ` : ''}${card.title || '（无标题）'}  [${state}]  ${card.id}\n`);
}

function formatAgendaSection(title, items) {
  process.stdout.write(`\n${title}（${items.length}）\n`);
  for (const item of items) {
    process.stdout.write(`  ${item.timeLabel || '—'}  ${item.kind === 'task' ? '待办' : '日程'}  ${item.title}  ${item.cardId}\n`);
  }
}

async function readStdin() {
  return new Promise((resolveText, reject) => {
    let value = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { value += chunk; });
    process.stdin.on('end', () => resolveText(value));
    process.stdin.on('error', reject);
  });
}

const handlers = {
  async health(opts) {
    const data = await request(opts, 'GET', '/health');
    if (opts.json) return printJson(data);
    console.log(`外置大脑 Core 正常 · 版本 ${data.version} · ${data.time}`);
  },

  async capture(opts, rest) {
    requireToken(opts);
    let text;
    if (opts.stdin || rest[0] === '-') text = await readStdin();
    else text = rest.join(' ');
    text = text.trim();
    if (!text) throw new CliError('请提供要捕获的文字，或使用 --stdin 从标准输入读取。');
    const data = await request(opts, 'POST', '/capture', { text, source_channel: 'cli' });
    let finalCard = data.card;
    let finalState = data.state || data.card?.state || 'generating';
    if (opts.wait) {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        const detail = await request(opts, 'GET', `/cards/${encodeURIComponent(data.cardId)}`);
        finalCard = detail.card;
        finalState = detail.card?.state || finalState;
        if (finalState !== 'generating') break;
      }
      data.card = finalCard;
      data.state = finalState;
    }
    if (opts.json) return printJson(data);
    console.log(`已收下 ${data.cardId} · 状态 ${finalState}`);
    if (opts.wait) {
      console.log(`整理结果：${finalCard?.title || '（无标题）'} · 状态 ${finalState}`);
    }
  },

  async list(opts) {
    requireToken(opts);
    const limit = Number.isFinite(opts.limit) ? Math.min(100, Math.max(1, Math.floor(opts.limit))) : 20;
    const data = await request(opts, 'GET', `/cards?limit=${limit}`);
    if (opts.json) return printJson(data);
    if (!data.cards?.length) { console.log('还没有卡片。'); return; }
    data.cards.forEach((card, index) => printCardLine(card, index + 1));
  },

  async search(opts, rest) {
    requireToken(opts);
    const query = rest.join(' ').trim();
    if (!query) throw new CliError('请提供搜索关键词。');
    const data = await request(opts, 'GET', `/search?q=${encodeURIComponent(query)}`);
    if (opts.json) return printJson(data);
    if (!data.results?.length) { console.log('没有找到匹配的卡片。'); return; }
    for (const result of data.results) {
      const card = result.card;
      console.log(`${card.title || '（无标题）'}  · ${card.id}`);
      for (const match of (result.matches || []).slice(0, 2)) {
        console.log(`  [${match.fieldLabel}] ${match.snippet.replace(/\s+/g, ' ').slice(0, 180)}`);
      }
    }
    if (data.limited) console.log('（结果有上限，仅显示前面的匹配）');
  },

  async show(opts, rest) {
    requireToken(opts);
    const cardId = rest[0];
    if (!cardId) throw new CliError('用法：brain show <cardId>');
    const data = await request(opts, 'GET', `/cards/${encodeURIComponent(cardId)}`);
    if (opts.json) return printJson(data);
    const card = data.card;
    console.log(`${card.title || '（无标题）'}  [${card.state}]`);
    console.log(`ID：${card.id}`);
    if (card.summary) console.log(`摘要：${card.summary}`);
    if (card.tags?.length) console.log(`标签：${card.tags.join('、')}`);
    for (const task of card.tasks || []) console.log(`待办：${task.done ? '[x]' : '[ ]'} ${task.text}  ${task.id}`);
    for (const event of card.events || []) console.log(`日程：${event.title}${event.startAt ? `  ${event.startAt}` : ''}`);
    if (card.decision) console.log(`待决定：${card.decision.question}  ${card.decision.id}`);
    console.log(`\n原文：\n${card.rawText || card.raw?.text || ''}`);
  },

  async agenda(opts) {
    requireToken(opts);
    const data = await request(opts, 'GET', '/agenda');
    if (opts.json) return printJson(data);
    formatAgendaSection('已过期', data.overdue || []);
    formatAgendaSection('今天', data.todayItems || []);
    formatAgendaSection('接下来', data.upcoming || []);
  },

  async task(opts, rest) {
    requireToken(opts);
    const [action, taskId] = rest;
    if (!taskId || !['done', 'reopen'].includes(action)) throw new CliError('用法：brain task done <taskId> 或 brain task reopen <taskId>');
    const data = await request(opts, 'PATCH', `/tasks/${encodeURIComponent(taskId)}`, { done: action === 'done' });
    if (opts.json) return printJson(data);
    console.log(`${action === 'done' ? '已完成' : '已恢复'}：${data.task?.text || taskId}`);
  },

  async export(opts) {
    requireToken(opts);
    const data = await request(opts, 'GET', '/export');
    if (opts.output) {
      await writeFile(opts.output, JSON.stringify(data, null, 2), 'utf8');
      console.log(`已导出到 ${opts.output}`);
    } else {
      printJson(data);
    }
  },
};

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  if (opts.version) { console.log(VERSION); return; }
  if (opts.help || positional.length === 0) { console.log(HELP); return; }
  const [command, ...rest] = positional;
  const handler = handlers[command];
  if (typeof handler === 'function') {
    await handler(opts, rest);
    return;
  }
  throw new CliError(`未知命令：${command}\n运行 brain --help 查看用法。`);
}

main().catch((error) => {
  console.error(error instanceof CliError ? error.message : `命令失败：${error.message}`);
  process.exitCode = typeof error?.status === 'number' ? error.status : 1;
});
