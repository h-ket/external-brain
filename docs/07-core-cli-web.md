# 07 · Core / CLI / Web 架构（v0.3.0）

对应版本：External Brain v0.3.0

这次拆分的目的不是多做一个界面，而是让外置大脑拥有一个**与 Next.js、浏览器无关的独立 Core**。以后无论入口是 Web、CLI、DSH 插件还是移动端，都只通过 Core 的公开 HTTP API 使用同一套状态和规则。

## 1. 三个包

```text
packages/
  core/    @external-brain/core   独立无界面引擎 + HTTP API
  cli/     @external-brain/cli    薄命令行客户端
  web/     @external-brain/web    Next.js GUI + 薄 API 代理
```

依赖方向：

```text
browser ──> Web (Next.js) ──> Core HTTP API ──> SQLite / worker
CLI ──────────────────────────> Core HTTP API ──> SQLite / worker
未来的 DSH 插件 / 手机 ──────────> Core HTTP API
```

### Core（`packages/core`）

- 唯一拥有业务规则、数据模型、事务和数据库连接的包。
- 负责所有当前 API：`/api/v1/*` 共 27 个路由，保留原有路径、状态码、错误格式和 Cookie。
- 负责 SQLite schema 迁移、WAL、原文/版本/覆盖/变更日志、搜索与安排投影。
- 负责持久任务队列、worker、模型 provider（DeepSeek / OpenCode Go / 本地）、提示词与 Schema 校验。
- 负责登录会话、API Token、模型设置加密、CSRF 与同源检查；登录/捕获限流记录持久化在 SQLite `rate_limit_hits` 表，Core 重启不会清零。
- **不依赖 Next.js、React 或任何浏览器代码**。HTTP 入口是标准 Fetch `Request`/`Response`，由 Node HTTP server 适配。
- 导出纯类型（`@external-brain/core/types`）和纯时间工具（`@external-brain/core/time`）供 Web 复用，避免两份逐字节副本；Web 仍然不接触数据库或业务实现。
- 运行：`node packages/core/dist/server-cli.js`，默认 `http://127.0.0.1:4100`。

Core 源码：

- `src/lib/`：领域与基础设施
- `src/http/server.ts`：无框架 HTTP 服务与请求适配
- `src/http/routes.ts`：公开路由表
- `src/http/routes/v1/`：27 个 API 路由实现
- `assets/prompts/`、`assets/spec/`：提示词和 JSON Schema

### CLI（`packages/cli`）

- 纯 HTTP 客户端，不打开 SQLite，不运行 worker，不读取模型 Key。
- 依赖 Node.js 22.5+ 的内置 `fetch`，没有额外 npm 依赖。
- 入口：`packages/cli/bin/brain.mjs`，命令名称为 `brain`。

### Web（`packages/web`）

- 保留原有 Next.js App Router + React GUI、响应式布局、PWA、离线可安装基础。
- `packages/web/app/api/v1/[...path]/route.ts` 只是把请求代理给 `CORE_URL`（默认 `http://127.0.0.1:4100`）；没有业务逻辑、没有数据库导入、没有模型 Key。
- 新增独立安排页面 `/agenda`：未来七天日期条、按日期筛选与分组、完成到期待办并撤销、退出登录；点击事项经 `/?card=<id>` 深链接打开 `/` 上的卡片详情，关闭时清理查询参数。原来的信息流「安排」子视图保留，并链接到完整安排页。
- 代理保留 Cookie、`Set-Cookie`、查询参数、请求体、导出附件头和 `Origin`/`x-forwarded-host` 信息，因此 Core 的 CSRF 校验保持不变。
- 不再运行 worker。

## 2. 运行拓扑与约束

**一个数据库只能有一个 Core 运行时拥有写权限和 worker。**

- 本地开发/生产由 `npm run open` 或 `npm start` 启动一个 Core 和一个 Web。
- CLI 默认只连接已运行的 Core，不直接打开数据库。
- 如果 Web 已在运行但 Core 不在，`open` 可以单独补启动 Core；反过来也可复用已有 Core 只补启动 Web。
- `DATABASE_PATH`、`SESSION_SECRET`、模型加密配置、所有原始数据只属于 Core。
- Web 只通过 `CORE_URL` 连接 Core；生产环境把 Core 保持在 loopback 或内网，不要把 Core 端口直接暴露到公网。
- 项目根的 `.env` / `.env.local` 会被编排脚本加载并传递给 Web，Core 启动时也自行加载（显式进程环境变量优先）；`EB_ENV_DIR` 可指定另一目录（用于隔离测试）。
- `npm start` / Docker 生产模式下，Core 启动前校验 `BRAIN_PASSCODE_HASH`（或足够长的 `BRAIN_PASSCODE`）、`SESSION_SECRET`（至少 32 字符）与可选的 `MODEL_SETTINGS_SECRET`；缺失、默认口令或过短密钥会清晰报错并退出，不再带着开发默认值监听端口。
- 启动 Core 前若数据库文件已存在，编排脚本会先运行 `scripts/backup.mjs --daily`，保证每天至少有一份通过完整性与外键校验的本地快照（保留 `BACKUP_KEEP` 份）；自动备份失败只告警，不阻塞启动。设置 `EB_DISABLE_AUTO_BACKUP=1` 可关闭。

当前仍是单用户单实例 SQLite/WAL 设计。拆分没有引入 Postgres、分布式锁或微服务；它先把边界确定，后续替换存储或增加独立 worker 时不需要改 Web/CLI 契约。

## 3. 打开与构建

Windows 日常本地打开：直接双击项目根的 `open-brain.cmd`。它会检查 Node.js/npm、缺少依赖时自动 `npm ci`，其余按需构建 Core/启动并打开浏览器的行为与 `npm run open` 一致；加 `--no-browser` 则只启动、不打开浏览器。

```powershell
# 首次
npm install

# 开发：自动构建过期 Core、启动 Core + Web，并打开 http://localhost:3000
npm run open

# 开发但不打开浏览器
npm run dev

# 生产构建（Core tsc + Web next build）
npm run build

# 生产编排（要求已 build）
npm start
```

端口环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `EB_PORT` / `PORT` | `3000` | Web 地址端口 |
| `EB_HOST` | `127.0.0.1` | Web 监听地址；容器中可设 `0.0.0.0` |
| `CORE_PORT` | `4100` | `open` 启动的 Core 端口 |
| `CORE_URL` | `http://127.0.0.1:<CORE_PORT>` | Web 代理访问 Core 的地址 |
| `CORE_HOST` | `127.0.0.1` | 直接运行 Core 时的监听地址 |
| `EB_ENV_DIR` | 项目根 | 环境文件目录（默认读取 `.env`、`.env.local`） |
| `EB_DISABLE_AUTO_BACKUP` | 未设置 | 设为 `1` 时启动前不自动执行每日校验备份 |

单独运行：

```powershell
npm run build:core
npm run start:core
npm run build:web
npm run start:web
```

## 4. CLI 用法

先在 Web“更多 → API 访问”生成 Token（只显示一次）。CLI 不需要登录 Cookie，使用 Bearer Token：

```powershell
$env:BRAIN_URL = 'http://127.0.0.1:4100'   # 或 Web 代理 http://127.0.0.1:3000
$env:BRAIN_TOKEN = 'eb_你的Token'

npm run cli -- health
npm run cli -- capture "周五下午三点在三楼会议室开评审会，记得带上原型" --wait
npm run cli -- list --limit 10
npm run cli -- search 评审
npm run cli -- show card_...
npm run cli -- agenda
npm run cli -- task done task_...
npm run cli -- task reopen task_...
npm run cli -- export --output brain-export.json
```

所有命令支持 `--json` 输出原始 JSON；`capture --stdin` 可从管道读取。

Token 管理、模型设置仍然只允许浏览器登录会话，CLI 的 Bearer Token 不能修改设置或生成新 Token。

## 4.1 测试、备份与安全入口

- `npm test`：Vitest（含 Core HTTP、环境校验、持久限流、冲突决策、worker 锁、备份恢复与导入测试）。
- `npm run test:e2e:smoke`、`npm run test:e2e:extra` 或 `npm run test:e2e`：真实 Edge 冒烟（需先启动服务；默认 `http://127.0.0.1:3000`，可用 `E2E_BASE_URL` / `E2E_PASSCODE` 覆盖）。
- `npm run db:backup`：生成并校验一致性快照；`npm run db:restore -- --file <快照> --yes`：停止 Core 后校验并恢复，旧库先保存为回滚副本；`npm run db:import -- --file <导出.json> --db <空库> --yes` 导入可读 JSON 导出。
- 安全响应头：Core/Web 设置 CSP、`nosniff`、`X-Frame-Options: DENY`、跨源隔离与禁止跨域策略；`deploy/Caddyfile` 在 HTTPS 站点额外发送 HSTS 并移除 Server 头。CSP 允许 Next.js 所需的内联脚本/样式与同源连接。

## 5. 兼容性

- Web 原有 URL `/api/v1/*`、浏览器 Cookie 名 `eb_session`、API Token、导出、PWA 清单保持不变。
- 现有 `data/brain.db` 由 Core 原样打开并自动迁移到 schema v3（新增 `rate_limit_hits`）；Web 不再直接访问它。
- 之前的 `DEEPSEEK_*` / `OPENCODE_GO_*` 环境变量与网页模型设置仍然有效。
- 端到端测试仍可从 Web 入口跑完整流程；`tests/core-http.test.ts` 直接测试无框架 Core 路由，并覆盖安全响应头、CSRF/Origin 与单用户登录限流；`tests/rate-limit.test.ts` 验证重启后限流仍生效。
