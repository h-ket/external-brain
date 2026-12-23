import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3100';
const passcode = process.env.E2E_PASSCODE || 'external-brain';
const productionMode = process.env.E2E_PRODUCTION === '1';
const edgePath = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const outDir = resolve(import.meta.dirname, '..', 'test-results', 'e2e');
mkdirSync(outDir, { recursive: true });

function check(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
  console.log(`PASS  ${message}`);
}

async function waitFor(fn, message, timeout = 8000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) {
        console.log(`PASS  ${message}`);
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw new Error(`WAIT FAILED: ${message}${lastError ? ` (${lastError.message})` : ''}`);
}

const browser = await chromium.launch({
  executablePath: edgePath,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu'],
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
});
const page = await context.newPage();
const runtimeErrors = [];
page.on('pageerror', (error) => runtimeErrors.push(`pageerror: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') runtimeErrors.push(`console: ${message.text()}`);
});

async function shot(name) {
  const path = join(outDir, name);
  await page.screenshot({ path, fullPage: false });
  console.log(`SHOT  ${path}`);
}

async function openFirstCard(titled) {
  const card = page.locator('#viewStream, main .card').first();
  const opener = titled
    ? page.getByRole('button', { name: `打开卡片：${titled}` }).first()
    : page.locator('button.card-title-btn').first();
  await opener.click();
  await page.locator('.sheet').waitFor({ state: 'visible' });
}

try {
  // 1. Login
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.locator('#passcode').waitFor({ timeout: 15000 });
  if (!productionMode) check(await page.locator('.login-hint').isVisible(), '本地开发登录页显示默认口令提示');
  else check((await page.locator('.login-hint').count()) === 0, '生产登录页不暴露默认口令提示');
  await page.locator('#passcode').fill(passcode);
  await page.getByRole('button', { name: '进入', exact: true }).click();
  await page.getByRole('button', { name: '更多' }).waitFor();
  await waitFor(async () => (await page.locator('.empty h1').textContent())?.includes('把任何想记住的东西丢进来'), '空信息流只给一句邀请与输入条');
  check((await page.locator('.strip').count()) === 0, '空库不显示今天或待决定入口');
  await shot('01-mobile-empty.png');

  // 2. Capture an actionable note; raw is retained and card appears.
  const rawMeeting = '周五下午3点在三楼会议室开产品评审会，记得带上原型和报价单。';
  const capture = page.getByLabel('把信息丢进外置大脑');
  await capture.fill(rawMeeting);
  check(!(await page.getByRole('button', { name: '收下这条信息' }).isDisabled()), '有内容时发送按钮可用');
  await capture.press('Enter');
  await waitFor(async () => (await page.locator('.card').count()) === 1, '提交后信息流出现卡片');
  await page.locator('.card .event-row').first().waitFor({ timeout: 10000 });
  await waitFor(async () => (await page.locator('.card').first().locator('.status').count()) === 0, '元数据整理完成并原位替换整理中卡片');
  check((await page.locator('.card-title-btn').first().textContent()).includes('产品评审会'), '卡片显示 AI 生成的简洁标题');
  check((await capture.inputValue()) === '', '原文保存成功后输入框才清空');
  const firstCard = page.locator('.card').first();
  check((await firstCard.textContent()).includes('日程'), '有明确时间的日程出现在卡片上');
  check((await firstCard.textContent()).includes('带上原型和报价单'), '原文中的待办出现在卡片上');
  check(!(await firstCard.textContent()).includes('需要处理：'), '首页不重复展示与结构行相同的摘要');
  await shot('02-mobile-feed-actionable.png');

  // 3. Detail: raw + evidence are visible, focus is contained, close restores.
  await openFirstCard('产品评审会');
  await page.locator('#detail-title').waitFor();
  check((await page.locator('.raw-text').textContent()) === rawMeeting, '详情展示逐字原文');
  check((await page.locator('.sheet').getAttribute('role')) === 'dialog', '详情使用可访问的 dialog');
  check(await page.evaluate(() => document.querySelector('.sheet')?.contains(document.activeElement)), '打开详情后焦点移入弹层');
  await page.getByRole('button', { name: '看原文依据' }).first().click();
  check((await page.locator('.evidence-mark').count()) > 0, '展开结构件依据时在原文中高亮');
  await page.getByRole('button', { name: '看原文依据' }).first().click();
  await shot('03-mobile-detail.png');
  await page.keyboard.press('Escape');
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, 'Escape 关闭详情');

  // 4. Complete a task from the feed, then undo.
  const taskButton = page.getByRole('button', { name: /完成待办：带上原型和报价单/ }).first();
  await taskButton.click();
  await page.locator('.undo-bar').waitFor();
  check((await page.locator('.undo-bar').textContent()).includes('已完成待办'), '勾选后出现撤销条');
  check((await firstCard.locator('.task-struct').count()) === 0, '已完成的待办安静地从首页收起，详情仍可查');
  await shot('02b-mobile-task-completed.png');
  await page.locator('.undo-bar button').click();
  await waitFor(async () => {
    const button = page.locator('.card .check[aria-label*="完成待办：带上原型和报价单"]').first();
    return (await button.count()) > 0 && (await button.getAttribute('aria-pressed')) === 'false';
  }, '撤销会恢复待办未完成状态');

  // 5. Ambiguous note -> pending decision -> choose -> undo -> resolve again.
  const rawWeekend = '周末想去看展，帮我安排一下时间。';
  await capture.fill(rawWeekend);
  await capture.press('Enter');
  await waitFor(async () => (await page.locator('.card').count()) === 2, '第二条原文已收下');
  await waitFor(async () => (await page.locator('.strips .strip.pending').count()) === 1, '不确定时间进入待决定薄条');
  check((await page.locator('.card').first().textContent()).includes('待决定'), '新卡片显示待决定标记');
  check((await page.locator('.card').first().textContent()).includes('周末') === false || !(await page.locator('.card').first().locator('.struct-row.event-row').count()), '待决定前不自动生成日程');
  await page.locator('.strips .strip.pending').click();
  await page.locator('.decision-card').waitFor();
  await shot('04-mobile-pending.png');
  const optionButtons = page.locator('.decision-card .option-btn');
  check((await optionButtons.count()) === 3, '待决定给出三个可点提案');
  await optionButtons.first().click();
  await waitFor(async () => (await page.locator('.decision-card').count()) === 0, '选择提案后待决定消失');
  await page.locator('.undo-bar button').click();
  await waitFor(async () => (await page.locator('.decision-card').count()) === 1, '撤销选择会恢复待决定');
  await page.locator('.decision-card .option-btn').first().click();
  await waitFor(async () => (await page.locator('.decision-card').count()) === 0, '再次选择完成待决定');
  await page.locator('.empty button.btn').click();
  await page.locator('.card').first().waitFor();
  await waitFor(async () => (await page.locator('.card').first().textContent())?.includes('待决定') === false, '处理后的卡片回到普通状态');
  check((await page.locator('.card').first().textContent()).includes('日程'), '选择具体时间后卡片出现日程');
  await shot('05-mobile-feed-after-decision.png');

  // 6. Edit -> lock -> regenerate -> apply -> reset field.
  await page.getByRole('button', { name: '打开卡片：产品评审会' }).first().click();
  await page.locator('#detail-title').waitFor();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.locator('#edit-title').fill('产品评审会（改）');
  await page.locator('#edit-form, .edit-form').waitFor();
  await shot('06-mobile-edit.png');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await waitFor(async () => (await page.locator('#detail-title').textContent()) === '产品评审会（改）', '编辑保存后详情原位回显');
  check((await page.locator('.edited-row').first().textContent()).includes('标题已手动修改'), '手动修改的字段被标记并锁定');
  await page.getByRole('button', { name: '重新整理' }).click();
  await page.getByText('先看看有什么变化').waitFor({ timeout: 10000 });
  check((await page.locator('.preview-view').textContent()).includes('你改过，已保留'), '重新整理预览保留用户修改的字段');
  await shot('07-mobile-reprocess-preview.png');
  await page.getByRole('button', { name: '采用这一版' }).click();
  await waitFor(async () => (await page.locator('.preview-view').count()) === 0, '确认后候选版本生效');
  check((await page.locator('#detail-title').textContent()) === '产品评审会（改）', '重新整理不会覆盖用户修改的标题');
  await page.locator('.edited-row').first().getByRole('button').click();
  await waitFor(async () => (await page.locator('#detail-title').textContent()) === '产品评审会', '可恢复该字段的 AI 建议');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '详情关闭成功');

  // 7. Search raw text, highlight, tag filter, and empty state copy.
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await page.getByLabel('搜索卡片').waitFor();
  check(!(await page.locator('.search-empty').textContent()).includes('权限'), '搜索空状态没有开发备注');
  await page.getByLabel('搜索卡片').fill('带上原型和报价单');
  await waitFor(async () => (await page.locator('.result-card').count()) === 1, '搜索命中原文');
  check((await page.locator('.result-card mark').first().textContent()) === '带上原型和报价单', '搜索结果高亮命中片段');
  await shot('08-mobile-search.png');
  await page.getByLabel('搜索卡片').fill('蓝鲸邮局不存在');
  await waitFor(async () => (await page.locator('.search-empty').textContent())?.includes('没有找到相关记录'), '无结果时安静说明并给方法');
  await page.locator('.topbar button[aria-label="返回信息流"]').click();
  await page.getByRole('button', { name: '搜索标签：产品' }).first().click();
  await page.locator('.filter-chip').waitFor();
  await waitFor(async () => (await page.locator('.result-card').count()) >= 1, '点击标签进入带筛选的搜索');
  await shot('09-mobile-tag-search.png');
  await page.locator('.topbar button[aria-label="返回信息流"]').click();

  // 8. Trash -> undo -> trash -> restore.
  await page.getByRole('button', { name: '打开卡片：产品评审会' }).first().click();
  await page.locator('#detail-title').waitFor();
  await page.getByRole('button', { name: '移至回收站' }).click();
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '移至回收站后关闭详情');
  await waitFor(async () => (await page.locator('.card').count()) === 1, '移至回收站的卡片从信息流消失');
  check((await page.locator('.undo-bar').textContent()).includes('已移至回收站'), '删除后可立即撤销');
  await page.locator('.undo-bar button').click();
  await waitFor(async () => (await page.locator('.card').count()) === 2, '撤销删除恢复卡片');
  await page.getByRole('button', { name: '打开卡片：产品评审会' }).first().click();
  await page.getByRole('button', { name: '移至回收站' }).click();
  await waitFor(async () => (await page.locator('.sheet').count()) === 0, '再次移至回收站');
  await page.getByRole('button', { name: '更多' }).click();
  await page.getByRole('menuitem', { name: /回收站/ }).click();
  await page.locator('.trash-item').waitFor();
  check((await page.locator('.trash-item').count()) === 1, '回收站列出已删除卡片');
  await shot('10-mobile-trash.png');
  await page.locator('.trash-item').getByRole('button', { name: '恢复', exact: true }).click();
  await waitFor(async () => (await page.locator('.trash-item').count()) === 0, '从回收站恢复后列表清空');
  check((await page.locator('.empty h2').textContent()).includes('回收站是空的'), '回收站空状态安静明确');
  await page.locator('.empty.compact button.btn').click();
  await waitFor(async () => (await page.locator('.card').count()) === 2, '恢复的卡片回到信息流');

  // 9. Export through authenticated request context.
  const exportResponse = await context.request.get(`${baseURL}/api/v1/export`);
  check(exportResponse.status() === 200, '已登录请求可导出 JSON');
  const exported = await exportResponse.json();
  check(exported.raw_items.length === 2 && exported.raw_items.some((item) => item.content_text === rawMeeting), '导出包含原文');
  check(exported.metadata_revisions.length >= 3, '导出包含元数据版本');
  check(!JSON.stringify(exported).includes('DEEPSEEK_API_KEY'), '导出不包含服务端密钥');

  // 10. Desktop visual check.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(200);
  await shot('11-desktop-feed.png');
  await page.getByRole('button', { name: '打开卡片：产品评审会' }).first().click();
  await page.locator('#detail-title').waitFor();
  await page.waitForTimeout(320);
  await shot('12-desktop-detail.png');
  await page.keyboard.press('Escape');

  // 11. Unauthenticated API must be rejected.
  const fresh = await browser.newContext();
  const unauthorized = await fresh.request.get(`${baseURL}/api/v1/cards`);
  check(unauthorized.status() === 401, '未登录无法读取卡片 API');
  const unauthorizedExport = await fresh.request.get(`${baseURL}/api/v1/export`);
  check(unauthorizedExport.status() === 401, '未登录无法导出数据');
  await fresh.close();

  // 12. No silent horizontal overflow on the narrow phone.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    active: document.activeElement?.tagName,
  }));
  check(overflow.scrollWidth <= overflow.clientWidth, `360px 视口无横向溢出 (${overflow.scrollWidth}/${overflow.clientWidth})`);
  await shot('13-mobile-360-feed.png');

  const relevantErrors = runtimeErrors.filter((message) => !message.includes('Download the React DevTools'));
  check(relevantErrors.length === 0, `无浏览器运行时错误${relevantErrors.length ? `: ${relevantErrors.join(' | ')}` : ''}`);
  console.log('\nE2E smoke passed.');
} catch (error) {
  console.error('\nE2E FAILED:', error.message);
  console.error('Runtime errors:', runtimeErrors);
  await shot('zz-failure.png').catch(() => {});
  writeFileSync(join(outDir, 'failure.txt'), `${error.stack || error.message}\n\nRuntime:\n${runtimeErrors.join('\n')}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
