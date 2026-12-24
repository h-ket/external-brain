# 外置大脑（External Brain）— Core / CLI / Web（v0.3.0）

> 一个安静、可信的个人信息大脑：任何东西随手丢进去，AI 自动整理成卡片；需要时找得回、看得懂、能行动。

本目录包含 v0.1 的产品定义、AI 契约、评测材料、可点击原型，以及已经运行到 **v0.3.0 的 Core / CLI / Web 三部分实现**。

## v0.3.0：Core / CLI / Web

```text
packages/core   @external-brain/core   唯一的状态/规则/存储/worker + Core HTTP API（默认 127.0.0.1:4100）
packages/cli    @external-brain/cli    薄命令行客户端，只调用 Core API
packages/web    @external-brain/web    Next.js GUI + 薄 /api/v1 代理（默认 127.0.0.1:3000）
```

- **Core** 不依赖 Next.js/React。数据、SQLite 迁移、任务队列、模型 provider、Token、设置加密和全部 `/api/v1/*` 都在 Core；Web 复用的纯类型与时间工具也从 Core 导入，不再维护重复副本。
- **Web** 只保留界面与代理：浏览器请求 `/api/v1/*`，Web 转发给 `CORE_URL`（默认 `http://127.0.0.1:4100`），原有 URL、Cookie 和 API Token 全部保持兼容。
- **CLI** 只有 Node 内置模块；`capture`、`list`、`search`、`show`、`agenda`、`task done/reopen`、`export`。
- 保留全部已有产品能力：单用户口令登录、信息流与编辑、版本/撤销、待决定、安排、搜索、回收站、JSON 导出、个人 API Token、网页模型设置、DeepSeek / OpenCode Go（含自动请求头）。
- **一个数据库只能有一个 Core 运行时拥有写权限和 worker**；Web/CLI 不直接打开数据库。架构细节见 [docs/07-core-cli-web.md](docs/07-core-cli-web.md)。

### 双击打开（Windows 推荐）

需要 Node.js ≥ 22.5（使用内置 `node:sqlite`；本项目在 Node 26 上验证）。

直接双击项目根目录的 [open-brain.cmd](open-brain.cmd)。启动器会：

1. 检查 Node.js / npm 和最低版本；
2. 首次运行（缺少依赖）时自动执行 `npm ci`；
3. 按需构建过期 Core，启动或复用 Core + Web 两个进程；
4. 等待代理健康检查就绪后自动打开 `http://localhost:3000`。

运行日志会保留在打开的命令行窗口里；关闭该窗口即可停止本次启动的服务。服务已在运行时再次双击，只会打开浏览器，不会重复启动。需要手动控制终端时可运行 `open-brain.cmd --no-browser`（不自动开浏览器），或使用 `npm run dev`。

### 手动 / 跨平台打开

如果不用 `.cmd`，在项目目录执行：

```powershell
npm install
npm run open
```

它会按需构建过期 Core、启动 Core 和 Web、等待就绪后打开浏览器；若 Web 在运行但 Core 不在，会单独补启动 Core。

开发模式且未配置口令时，默认访问口令是 `external-brain`，登录页也会提示。**它只用于本机开发，正式使用前必须换掉。** 如果 3000 端口被其他程序占用，可设置 `EB_PORT` 换端口；Core 可用 `CORE_PORT` 调整，Web 通过 `CORE_URL` 连接它。

### 安排页面（`/agenda`）

登录后可从信息流顶部的日历按钮、原「安排」视图里的「打开完整安排页」，或直接访问 `http://localhost:3000/agenda` 进入独立安排页面：

- 顶部显示今天与明确的时间概览；未来七天日期条标出每天事项数量，点击日期只查看当天，再点一次或点「查看全部」还原。
- 已过期事项置顶，今天与接下来按日期分组；没有日期的待办仍留在信息流，不会硬塞进安排。
- 到期待办可直接在安排页勾选完成，并在 10 秒内撤销；日程与待办点击后通过 `/?card=<id>` 深链接打开卡片详情，关闭时自动清理参数。
- 页面每分钟与回到窗口时静默刷新；也支持刷新按钮和独立退出登录。

### 日常与安全

- `open-brain.cmd` / `npm run open` / `npm start` 启动 Core 前，如果已有本地数据库，会先自动生成**当日首份**完整性与外键校验备份（保留最近 7 份，放在 `BACKUP_DIR`，默认 `data/backups`）；设置 `EB_DISABLE_AUTO_BACKUP=1` 可关闭。
- 登录与捕获限流持久化到 SQLite（schema v3），Core 重启不会清空尝试次数；CSRF 校验要求浏览器写请求带有效 Origin 或 `Sec-Fetch-Site: same-origin`。
- Core 与 Web 均发送基础安全头并启用 CSP；Caddy HTTPS 示例额外发送 HSTS、隐藏 Server 头。模型 Key 与额外请求头值只保存在服务端加密存储，不回显、不入导出。

### CLI 用法

先在 Web“更多 → API 访问”生成 Token（只显示一次），然后：

```powershell
$env:BRAIN_URL = 'http://127.0.0.1:4100'   # 或 Web 代理 http://127.0.0.1:3000
$env:BRAIN_TOKEN = 'eb_你的Token'

npm run cli -- health
npm run cli -- capture "周五下午三点开评审会，带上原型" --wait
npm run cli -- search 评审
npm run cli -- show card_...
npm run cli -- agenda
npm run cli -- task done task_...
```

所有命令支持 `--json`、`--url`、`--token`；完整说明见 [docs/07-core-cli-web.md](docs/07-core-cli-web.md)。

### 公开仓库与个人数据

- 仓库只保留源码、合成评测样例和文档；**不要提交真实原文、数据库、Token、模型 Key、环境变量文件或截图**。
- `data/`、`.env*`、`test-results/`、`ui-review/`、`node_modules/`、`dist/`、`.next/` 已在 [.gitignore](.gitignore) 中忽略；测试截图只在运行 E2E 时生成，不属于发布内容。
- 安全报告和密钥泄露处理见 [SECURITY.md](SECURITY.md)。

### 配置 DeepSeek / OpenCode Go 与上线

```bash
cp .env.example .env.local
npm run passcode -- "一个足够长的访问口令"
# 把输出的 BRAIN_PASSCODE_HASH / SESSION_SECRET 写入 .env.local
# DeepSeek：AI_PROVIDER=deepseek、DEEPSEEK_API_KEY=...
# 或 OpenCode Go：AI_PROVIDER=opencode-go、OPENCODE_GO_API_KEY=...
npm run build
npm start
```

`npm run build` 先编译 Core 再构建 Web；`npm start` 以生产模式启动同一个 Core + Web 编排（需要已有构建）。编排脚本和 Core 自己都会加载项目根的 `.env` / `.env.local`（进程环境变量优先），并强制 Core 使用 `NODE_ENV=production`。生产模式不会回退到默认口令：缺少口令配置、使用默认口令、`SESSION_SECRET` 不足 32 字符等会直接启动失败并列出原因；`npm run passcode` 要求口令至少 12 个字符，建议使用 `BRAIN_PASSCODE_HASH`。`MODEL_SETTINGS_SECRET` 可选，但推荐设为独立的稳定长密钥。经 HTTPS 域名访问时保持 `EB_SECURE_COOKIE=1`；仅本机 http 验证时可临时设为 `0`。整理时原文会发送到所配置的 DeepSeek / OpenCode Go 服务；使用本地整理器时不会发出外部请求。环境变量见 [.env.example](.env.example)，请求头约定见 [docs/06-v0.1.2.md](docs/06-v0.1.2.md)。

### 备份、Docker 与测试

```bash
npm test                       # 整理器、证据校验、编辑锁定、待决定、撤销、搜索等核心测试
npm run db:backup              # 对 DATABASE_PATH（默认 data/brain.db）生成快照、校验完整性与外键，保留最近 7 份
docker compose up -d --build   # 容器内使用 /data 持久卷；准备 .env 后再执行
docker compose --profile https up -d --build  # 额外启动 Caddy，自动 HTTPS 反代；需设置 BRAIN_DOMAIN
```

**备份与恢复**：先停止 Core / Web，再执行 `npm run db:restore -- --file data/backups/brain-YYYYMMDD-HHMMSS.db --yes`。脚本会校验备份命名、完整性与必需表，拒绝在 Core 运行时覆盖；已有数据库自动保存到 `data/backups/restore-rollbacks/` 后再替换，并清理旧的 WAL/SHM。JSON 导出用于可读迁移：停止 Core 后运行 `npm run db:import -- --file <export.json> --db <空数据库路径> --yes`，只导入原文、版本、用户覆盖、待办/日程、待决定、运行记录与变更记录；Token、模型 Key/设置和 jobs 有意不随导出迁移，需要重新配置。完整部署和恢复步骤见 [docs/08-https-deployment.md](docs/08-https-deployment.md)。

`npm run test:e2e:smoke` / `npm run test:e2e:extra` 运行真实浏览器脚本（调用本机 Edge + Playwright，需先启动服务；smoke 用空库）。默认连接 `http://127.0.0.1:3000`，可用 `E2E_BASE_URL` 覆盖。smoke 覆盖登录、捕获、证据高亮、勾选与撤销、待决定、编辑锁定与重新整理、搜索、回收站、导出、未登录拒绝与 360px/390px/1440px 视口；extra 追加验证独立 `/agenda` 页面、日期筛选、按日期分组、卡片深链接、安排页完成待办与撤销、编辑弹层新增待办、永久删除二次确认、退出登录与 PWA 清单。测试截图在 `test-results/e2e/`。生产上线前请在 HTTPS 后实测登录、捕获、备份恢复，并确认不要使用默认口令。

实现结构：Core（`packages/core/src/lib/` 与 `src/http/`）、CLI（`packages/cli/bin/brain.mjs`）、Web（`packages/web/app/`、`components/`、`app/api/v1/[...path]/route.ts`）。Core 里 SQLite/领域逻辑在 `src/lib/db.ts`、`store.ts`、`worker.ts`、`organizer.ts`、`model-settings.ts`、`tokens.ts`。设计边界与版本记录见 [04](docs/04-web-first-usable.md)、[05](docs/05-v0.1.1.md)、[06](docs/06-v0.1.2.md)、[07](docs/07-core-cli-web.md)、[08](docs/08-https-deployment.md)。

## 目录

| 文件 | 内容 |
|---|---|
| [docs/01-product-brief.md](docs/01-product-brief.md) | 最终产品效果、页面线框、交互规则、第一版范围 |
| [docs/02-ai-contract.md](docs/02-ai-contract.md) | 数据模型、AI 输出 JSON Schema、处理标准、信任规则 |
| [docs/03-mvp-plan.md](docs/03-mvp-plan.md) | 技术架构、数据库、API、任务拆解、验收门槛 |
| [docs/04-web-first-usable.md](docs/04-web-first-usable.md) | Web 第一个可使用版本：范围、交互、数据、实施顺序与验收 |
| [docs/05-v0.1.1.md](docs/05-v0.1.1.md) | Web v0.1.1：个人 API Token、DeepSeek / OpenCode Go 与请求头约定 |
| [docs/06-v0.1.2.md](docs/06-v0.1.2.md) | Web v0.1.2：网页模型设置、加密 Key、测试连接与配置优先级 |
| [docs/07-core-cli-web.md](docs/07-core-cli-web.md) | v0.3.0：Core/CLI/Web 边界、运行拓扑、构建与 CLI 命令 |
| [docs/08-https-deployment.md](docs/08-https-deployment.md) | Docker、Caddy HTTPS 反代、环境配置、备份与恢复演练 |
| [packages/core/assets/prompts/organize.v0.md](packages/core/assets/prompts/organize.v0.md) | 可直接用于 DeepSeek 的整理提示词 v0 |
| [packages/core/assets/spec/organize.schema.json](packages/core/assets/spec/organize.schema.json) | 机器可读的 AI 输出 JSON Schema（服务端校验与提示词注入用） |
| [eval/README.md](eval/README.md) | 40 条种子评测集的使用方法与评分口径 |
| [eval/cases.seed.jsonl](eval/cases.seed.jsonl) | 40 条合成评测样例（非真实隐私数据） |
| [prototype/index.html](prototype/index.html) | 零依赖可点击原型（浏览器直接打开） |

## 一分钟看懂产品

- **输入无摩擦**：文字/链接丢进去先原样保存，不选类型、不填表、不弹确认。
- **统一卡片**：所有内容共享一个极简骨架；标题、摘要、标签由 AI 生成；只有存在真实行动/时间时才出现「待办」「日程」。
- **不确定就挂起**：拿不准的时间、意图进入「待决定」，给提案和理由，一键选择或忽略；绝不猜着排日程。
- **原文永生**：AI 结果是可重算的附加层；原文和来源永远可查；所有自动操作可撤销。
- **安静界面**：信息流是主界面；「今天」「待决定」「搜索」只在有内容/需要时出现。

## 第一版边界（Web MVP）

**做**：文字/链接粘贴、自动卡片、可选待办/日程、待决定、今天、搜索、编辑/重生成/撤销、单用户、数据导出。

**先不做**：语音、OCR、外部信息源接入、系统日历写入、推送、向量库、多用户、聊天首页、自动对外发送消息。

## 建议阅读顺序

1. 先看 [原型](prototype/index.html)，确认“感觉对不对”。
2. 再看 [01 产品定义](docs/01-product-brief.md)，确认范围与交互规则。
3. 用 [04 Web 首版方案](docs/04-web-first-usable.md) 确认“先做什么、做到什么算可用”，与 [03 MVP 方案](docs/03-mvp-plan.md) 冲突处以 04 为准。
4. 用 [eval](eval/README.md) 的 40 条样例让 DeepSeek 手工试跑，校准 [AI 契约](docs/02-ai-contract.md) 与提示词。
5. 确认后按 04 的四步顺序开始实现。

## 当前状态

- 阶段：v0.3.0 Core / CLI / Web 已实现；50 项单元测试、生产构建、独立 Core 直接调用、CLI 命令闭环以及真实 Edge 端到端通过。默认用本地规则整理器，可在网页“模型设置”或通过环境变量切到 DeepSeek / OpenCode Go。
- 40 条 seed 的真实 DeepSeek / OpenCode Go 评测尚未在此环境运行（没有 API Key）；不能把本地规则器的通过情况当作模型质量结论。
- 原型仍保留为视觉/交互参考，记录 v0.1 产品讨论；真实界面以 `packages/web/app/`、`packages/web/components/` 为准。
- 固定评测基准时间：`2026-12-18T10:00:00+08:00`（星期五，Asia/Shanghai）。
