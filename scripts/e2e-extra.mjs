import { chromium, request as apiRequest } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createServer } from 'node:http';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
const passcode = process.env.E2E_PASSCODE || 'external-brain';
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const outDir = resolve(import.meta.dirname, '..', 'test-results', 'e2e');
mkdirSync(outDir, { recursive: true });

const providerRequests = [];
const modelTestPayload = {
  schema_version: '0.1',
  title: '模型设置测试',
  summary: '通过网页选择提供商和 API Key 的测试记录。',
  soft_label: 'idea',
  tags: ['测试'],
  key_points: ['网页模型设置生效'],
  tasks: [],
  events: [],
  decision: null,
};
const mockProvider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try { body = JSON.parse(raw || '{}'); } catch { /* keep empty body for a clear failure */ }
  providerRequests.push({ url: req.url, headers: req.headers, body });
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'not found' } }));
    return;
  }
  if (req.headers.authorization !== 'Bearer sk-e2e-gui-key') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'bad test key' } }));
    return;
  }
  const isTest = Array.isArray(body.messages) && body.messages.some((message) => message.content === 'Reply with OK.');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: isTest ? 'OK' : JSON.stringify(modelTestPayload) } }] }));
});
await new Promise((resolveListen) => mockProvider.listen(0, '127.0.0.1', resolveListen));
const mockProviderPort = mockProvider.address().port;

function check(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
  console.log(`PASS  ${message}`);
}

async function waitFor(fn, message, timeout = 10000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      const result = await fn();
      if (result) {
        console.log(`PASS  ${message}`);
        return result;
      }
    } catch (error) {
      last = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw new Error(`WAIT FAILED: ${message}${last ? ` (${last.message})` : ''}`);
}

const browser = await chromium.launch({ executablePath: edgePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
const shot = async (name) => page.screenshot({ path: join(outDir, name) });

try {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.locator('#passcode').fill(passcode);
  await page.getByRole('button', { name: '进入', exact: true }).click();
  await page.locator('.card').first().waitFor();

  check((await page.locator('.topbar a[aria-label="打开安排页面"]').count()) === 1, '主界面提供独立安排页面入口');

  // Agenda with upcoming items reachable from the conditional feed strip.
  const strip = page.locator('.strips .strip.today').first();
  await strip.waitFor();
  await strip.click();
  await page.locator('.timeline-row').first().waitFor();
  await waitFor(async () => (await page.locator('.timeline-row.event').count()) >= 2, '安排页列出具体日程（即使今天没有事项）');
  check((await page.locator('.section-title').allTextContents()).some((text) => text.includes('接下来')), '安排页按接下来分组，不把未来事项硬塞进今天');
  await page.waitForTimeout(260);
  await shot('14-mobile-agenda.png');

  // Standalone /agenda page: week strip, date filtering, grouped sections, and card deep link.
  await page.locator('.agenda-inline-link a').click();
  await page.waitForURL('**/agenda');
  await page.locator('.agenda-page').waitFor();
  check((await page.locator('#agenda-page-title').textContent()).includes('接下来'), '独立安排页展示标题与时间概览');
  check((await page.locator('.agenda-week .agenda-day').count()) === 7, '安排页显示未来七天的日期条');
  check((await page.locator('.agenda-page .agenda-row-link').count()) >= 2, '独立安排页展示所有日程与期限');
  check((await page.locator('.agenda-group-heading').count()) >= 1, '接下来事项按日期分组');
  const dayWithItems = page.locator('.agenda-day').filter({ has: page.locator('.agenda-day-count:not(.is-empty)') }).first();
  await dayWithItems.click();
  await page.locator('.agenda-filter-row').waitFor();
  check((await page.locator('.agenda-selected .timeline-row').count()) > 0, '点击日期后只显示当天安排');
  check((await dayWithItems.getAttribute('aria-pressed')) === 'true', '选中的日期有明确状态');
  await page.locator('.agenda-filter-row .agenda-clear').click();
  await waitFor(async () => (await page.locator('.agenda-week .agenda-day.is-selected').count()) === 0, '查看全部后清除日期筛选');
  await shot('14b-mobile-agenda-page.png');
  await page.locator('.agenda-page .agenda-row-link').first().click();
  await page.locator('#detail-title').waitFor();
  check(new URL(page.url()).searchParams.get('card') !== null, '从安排页打开卡片详情并保留卡片 ID 深链接');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'Escape 关闭深链接卡片详情');
  check(new URL(page.url()).searchParams.get('card') === null, '关闭详情后清理深链接参数');
  await page.locator('.card').first().waitFor();

  // Edit modal: add a task, save, then undo the save without closing the modal.
  await page.locator('.card').filter({ hasText: '周末想去看展' }).locator('.card-title-btn').first().click();
  await page.locator('#detail-title').waitFor();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: /添加待办/ }).click();
  await page.locator('.edit-item input[aria-label^="待办"]').last().fill('手动添加的测试待办');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await waitFor(async () => (await page.locator('.detail-read').textContent()).includes('手动添加的测试待办'), '编辑弹层可新增待办并立即回显');
  await page.locator('.undo-bar button').click();
  await waitFor(async () => !(await page.locator('.detail-read').textContent()).includes('手动添加的测试待办'), '在详情内撤销编辑会恢复编辑前状态');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '撤销后关闭详情');

  // Complete a dated task directly from the standalone agenda page, then undo.
  const agendaTaskText = `安排页待办-${Date.now()}`;
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  const todayDate = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  await page.locator('.card').filter({ hasText: '周末想去看展' }).locator('.card-title-btn').first().click();
  await page.locator('#detail-title').waitFor();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: /添加待办/ }).click();
  const newTaskItem = page.locator('.edit-item').filter({ has: page.locator('input[aria-label^="待办"]') }).last();
  await newTaskItem.locator('input[aria-label^="待办"]').fill(agendaTaskText);
  await newTaskItem.locator('input[type="date"]').fill(todayDate);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await waitFor(async () => (await page.locator('.detail-read').textContent()).includes(agendaTaskText), '可在编辑弹层给待办设置截止日期');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '关闭已保存的详情');
  await page.locator('.topbar a[aria-label="打开安排页面"]').click();
  await page.waitForURL('**/agenda');
  const agendaTaskButton = page.getByRole('button', { name: `完成待办：${agendaTaskText}` });
  await agendaTaskButton.waitFor();
  await agendaTaskButton.click();
  await page.locator('.undo-bar').waitFor();
  check((await page.locator('.undo-bar').textContent()).includes(`已完成：${agendaTaskText}`), '安排页可直接完成到期待办并显示撤销');
  await waitFor(async () => (await agendaTaskButton.count()) === 0, '完成后待办从安排列表安静移除');
  await page.locator('.undo-bar button').click();
  await waitFor(async () => (await page.getByRole('button', { name: `完成待办：${agendaTaskText}` }).count()) > 0, '安排页撤销会恢复待办与日期');
  await shot('14c-agenda-task-undo.png');
  await page.locator('.topbar a[aria-label="返回信息流"]').click();
  await page.waitForURL(`${baseURL}/`);
  await page.locator('.card').first().waitFor();

  // Create a disposable note, trash it, permanently delete with inline confirm.
  const marker = `TEMP-PURGE-${Date.now()}`;
  const capture = page.getByLabel('把信息丢进外置大脑');
  await capture.fill(`临时记录永久删除测试 ${marker}`);
  await capture.press('Enter');
  await page.locator('.status.generating').waitFor({ timeout: 600 }).catch(() => {});
  await waitFor(async () => {
    const cards = page.locator('.card');
    return (await cards.first().locator('.status').count()) === 0 && (await cards.first().textContent()).includes('临时记录永久删除测试');
  }, '临时卡片整理完成');
  await page.locator('.card').first().locator('.card-title-btn').click();
  await page.locator('#detail-title').waitFor();
  await page.getByRole('button', { name: '移至回收站' }).click();
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '临时卡片移入回收站');
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: /回收站/ }).click();
  const targetTrash = page.locator('.trash-item').filter({ hasText: marker });
  await targetTrash.waitFor();
  await targetTrash.getByRole('button', { name: '永久删除', exact: true }).click();
  check(await targetTrash.locator('.purge-confirm').isVisible(), '永久删除前出现行内二次确认，不使用浏览器原生弹窗');
  await shot('15-mobile-purge-confirm.png');
  await targetTrash.getByRole('button', { name: '取消', exact: true }).click();
  check((await targetTrash.locator('.purge-confirm').count()) === 0, '取消永久删除不改变数据');
  await targetTrash.getByRole('button', { name: '永久删除', exact: true }).click();
  await targetTrash.getByRole('button', { name: '确认永久删除' }).click();
  await waitFor(async () => (await page.locator('.trash-item').filter({ hasText: marker }).count()) === 0, '确认后临时卡片被永久删除');

  const exported = await (await context.request.get(`${baseURL}/api/v1/export`)).json();
  check(!JSON.stringify(exported).includes(marker), '永久删除后导出文件不再包含它的原文与任何状态');
  const remaining = exported.raw_items.length;
  check(remaining >= 2, '其他卡片未受永久删除影响');

  // PWA manifest and icon are actually served.
  const manifestResponse = await context.request.get(`${baseURL}/manifest.webmanifest`);
  const manifest = await manifestResponse.json();
  check(manifestResponse.status() === 200 && manifest.display === 'standalone' && manifest.name === '外置大脑', 'Web App Manifest 可访问且可安装为独立窗口');
  check((await context.request.get(`${baseURL}/icon.svg`)).status() === 200, '应用图标可访问');

  // API access: generate a token in the browser, use it without cookies, then revoke it.
  const health = await (await context.request.get(`${baseURL}/api/v1/health`)).json();
  check(health.version === '0.3.0', '健康检查返回 External Brain v0.3.0');
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: /API 访问/ }).click();
  await page.locator('.api-view').waitFor();
  await page.locator('#token-name').fill('DSH 快速捕获');
  await page.getByRole('button', { name: '生成 API Token' }).click();
  await page.locator('.token-value').waitFor();
  const token = (await page.locator('.token-value').textContent()).trim();
  check(token.startsWith('eb_') && token.length > 40, 'API 访问界面生成只显示一次的 Token');
  await shot('16-mobile-api-access.png');
  const bearerHeaders = { Authorization: `Bearer ${token}` };
  const tokenClient = await apiRequest.newContext({ baseURL });
  try {
    const apiText = '通过 API 丢进来的想法：工具应该安静地帮人，而不是抢注意力。';
    const captureResponse = await tokenClient.post('/api/v1/capture', {
      headers: bearerHeaders,
      data: { text: apiText, source_channel: 'dsh_plugin' },
    });
    check(captureResponse.status() === 201, '无 Cookie 的 Bearer Token 可调用 /api/v1/capture');
    const captured = await captureResponse.json();
    check(captured.ok === true && Boolean(captured.cardId), '快速捕获 API 返回 cardId');
    let apiDetail = null;
    await waitFor(async () => {
      const response = await tokenClient.get(`/api/v1/cards/${captured.cardId}`, { headers: bearerHeaders });
      if (response.status() !== 200) return false;
      apiDetail = (await response.json()).card;
      return apiDetail.state !== 'generating';
    }, 'Bearer Token 捕获的内容由后台整理完成');
    check(apiDetail.state === 'organized' && apiDetail.rawText === apiText, 'API 捕获保留逐字原文并生成元数据');
    check(apiDetail.raw.sourceChannel === 'dsh_plugin', 'source_channel 被记录为 dsh_plugin');
    const searchResponse = await tokenClient.get(`/api/v1/search?q=${encodeURIComponent('安静地帮人')}`, { headers: bearerHeaders });
    const searchData = await searchResponse.json();
    check(searchResponse.status() === 200 && searchData.results.some((result) => result.card.id === captured.cardId), 'Bearer Token 可搜索到 API 捕获的内容');
    const tokenManageResponse = await tokenClient.get('/api/v1/tokens', { headers: bearerHeaders });
    const tokenManageData = await tokenManageResponse.json();
    check(tokenManageResponse.status() === 401 && tokenManageData.error.code === 'session_required', 'Bearer Token 不能管理或生成其他 Token');
    const settingsAsToken = await tokenClient.get('/api/v1/settings/model', { headers: bearerHeaders });
    const settingsAsTokenData = await settingsAsToken.json();
    check(settingsAsToken.status() === 401 && settingsAsTokenData.error.code === 'session_required', 'Bearer Token 不能读取或修改模型设置');

    const tokenItem = page.locator('.token-item').filter({ hasText: 'DSH 快速捕获' }).first();
    await tokenItem.getByRole('button', { name: '撤销', exact: true }).click();
    await tokenItem.getByRole('button', { name: '确认撤销' }).click();
    await waitFor(async () => (await tokenItem.locator('.token-revoked').count()) === 1, 'Web 界面撤销 API Token');
    const revokedResponse = await tokenClient.post('/api/v1/capture', { headers: bearerHeaders, data: { text: '撤销后不应成功' } });
    check(revokedResponse.status() === 401, '撤销后的 Token 立即无法调用 API');
  } finally {
    await tokenClient.dispose();
  }

  // Model settings: choose a provider, enter a draft key, test it, save it, and use it for a new card.
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: /模型设置/ }).click();
  await page.locator('.model-view').waitFor();
  await page.getByRole('radio', { name: /DeepSeek/ }).click();
  await page.locator('#model-api-key').fill('sk-e2e-gui-key');
  await page.locator('#model-name').fill('deepseek-e2e');
  await page.locator('#model-base-url').fill(`http://127.0.0.1:${mockProviderPort}/v1`);
  await page.locator('#model-extra-headers').fill('{"X-E2E-Header":"from-gui"}');
  await page.getByRole('button', { name: '测试连接' }).click();
  await page.locator('.model-test-result.ok').waitFor();
  check((await page.locator('.model-test-result.ok').textContent()).includes('连接成功'), '模型设置可以用尚未保存的提供商、Key、模型和请求头测试连接');
  const testRequest = providerRequests.at(-1);
  check(testRequest?.url === '/v1/chat/completions' && testRequest.headers.authorization === 'Bearer sk-e2e-gui-key', '测试连接请求带上了表单中的 API Key');
  check(testRequest.headers['x-e2e-header'] === 'from-gui' && testRequest.body.model === 'deepseek-e2e', '测试连接请求带上了自定义请求头和模型名');
  const testRequestCount = providerRequests.length;
  await page.getByRole('button', { name: '保存并启用' }).click();
  await waitFor(async () => (await page.locator('.model-current strong').textContent()).includes('DeepSeek · deepseek-e2e'), '保存模型设置后界面立即显示新的当前提供商和模型');
  const meAfterSave = await (await context.request.get(`${baseURL}/api/v1/auth/me`)).json();
  check(meAfterSave.provider === 'deepseek' && meAfterSave.model === 'deepseek-e2e', '/auth/me 反映网页保存的提供商与模型');
  const savedSettings = await (await context.request.get(`${baseURL}/api/v1/settings/model`)).json();
  check(savedSettings.providers.deepseek.apiKey.source === 'settings' && savedSettings.providers.deepseek.apiKey.hint === '-key', '设置接口只返回已保存 Key 的来源与尾号');
  check(!JSON.stringify(savedSettings).includes('sk-e2e-gui-key') && !JSON.stringify(savedSettings).includes('from-gui'), '设置接口不回显完整 API Key 或额外请求头值');
  check(savedSettings.providers.deepseek.extraHeaders.names.includes('X-E2E-Header'), '设置接口只返回额外请求头名称');
  await shot('17-mobile-model-settings.png');
  await page.getByRole('button', { name: '返回信息流' }).click();
  await page.locator('.capture textarea').fill('模型设置测试：通过网页选择 DeepSeek 并保存。');
  await page.locator('.capture textarea').press('Enter');
  await waitFor(async () => {
    const first = page.locator('.card').first();
    return (await first.locator('.status').count()) === 0 && (await first.textContent()).includes('模型设置测试');
  }, '新捕获的卡片使用网页设置的提供商完成整理');
  const organizeRequest = providerRequests.at(-1);
  check(providerRequests.length === testRequestCount + 1 && organizeRequest.body.model === 'deepseek-e2e', '后台整理任务调用保存的 DeepSeek 模型');
  check(organizeRequest.headers.authorization === 'Bearer sk-e2e-gui-key' && organizeRequest.headers['x-e2e-header'] === 'from-gui', '后台整理任务使用保存的 Key 与额外请求头');

  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: /模型设置/ }).click();
  await page.locator('.model-view').waitFor();
  await page.getByRole('radio', { name: /本地规则/ }).click();
  await page.getByRole('button', { name: '保存并启用' }).click();
  await waitFor(async () => (await page.locator('.model-current strong').textContent()).includes('本地规则'), '可以切回本地规则整理器');
  const meAfterLocal = await (await context.request.get(`${baseURL}/api/v1/auth/me`)).json();
  check(meAfterLocal.provider === 'local', '切回本地后 /auth/me 返回 local');

  // Logout really ends the session in this browser.
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: '退出登录' }).click();
  await page.locator('#passcode').waitFor();
  const afterLogout = await context.request.get(`${baseURL}/api/v1/cards`);
  check(afterLogout.status() === 401, '退出登录后当前浏览器会话不能继续读取卡片 API');
  check(errors.length === 0, `扩展流程没有浏览器运行时错误${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  console.log('\nExtra E2E passed.');
} catch (error) {
  console.error('\nExtra E2E failed:', error.stack || error.message);
  await shot('zz-extra-failure.png').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((resolveClose) => mockProvider.close(resolveClose));
}
