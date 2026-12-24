# 03 · Web MVP 实施方案与任务拆解

版本：v0.1 · 文档状态：历史实施方案（保留作设计依据）

> 实现现状（2026-12-24）：当前已演进到 **Core / CLI / Web v0.3.0**，实际技术栈为 TypeScript + Next.js App Router + React + 原生 `node:sqlite`（WAL），没有 Tailwind、CSS Modules、Drizzle、`better-sqlite3` 或 `db:migrate`。实际启动、脚本与部署方式以 [README](../README.md) 和 [07 Core/CLI/Web 说明](07-core-cli-web.md) 为准；下文的实现顺序、表结构讨论和任务拆解仅作为历史设计参考。

目标：在最短时间内做出一个**自己每天愿意用**的手机优先 Web/PWA 单用户版本，验证“捕获 → 自动整理 → 待决定 → 今天 → 搜索”的闭环。先不自建模型、不做多用户、不做原生 App。

## 1. 架构

```text
浏览器 / PWA（React，手机优先）
        │ Cookie Session；旁路 Bearer Token 给未来插件/App
        ▼
Next.js 单体应用（Node 运行时）
  ├─ Route Handlers /api/v1/*        （捕获、卡片、决定、搜索、导出）
  ├─ Brain 服务层                     （业务规则、状态流转）
  ├─ AI 整理 Worker                   （异步调用 DeepSeek，校验 JSON）
  ├─ 规则引擎                         （日期、证据、证据校验、冲突/重复）
  └─ SQLite（WAL）+ 全文索引           （单文件持久化，定期备份）
        │
        └──▶ DeepSeek API（仅服务端持有 Key）
```

### 推荐技术栈（给 DeepSeek 的默认选择）

- **语言/框架**：TypeScript + Next.js（App Router，Node runtime）+ React。
- **数据库**：SQLite（`better-sqlite3`）+ Drizzle ORM；开启 WAL。后续换 Postgres 时保持 repository 层，不让页面直接写 SQL。
- **契约校验**：Ajv（支持 JSON Schema draft-07 + `ajv-formats`）校验 AI 输出；TypeScript 类型描边。
- **样式**：Tailwind CSS 或 CSS Modules 均可，但必须遵守 `01-product-brief.md` 的视觉方向；不引入重型 UI 模板/仪表盘。图标可用 lucide-react 或内联 SVG。
- **测试**：Vitest（规则与 schema 单测）；Playwright 可选（冒烟：捕获→整理→待决定→搜索）。AI 调用的测试用 Fake Provider，不能依赖真实 API 计费。
- **运行**：单 Node 进程 + SQLite 文件；Docker Compose 部署到一台小 VPS 或本机。不要部署到无常驻进程的纯 Serverless 平台（后台 AI 整理会丢）。手机通过 HTTPS 打开（PWA 安装也需要 HTTPS 或 localhost）。

### 仓库结构（建议）

```text
external-brain/
  app/
    (main)/page.tsx               # 信息流主界面
    card/[id]/page.tsx            # 详情
    pending/page.tsx              # 待决定
    today/page.tsx                # 今天
    search/page.tsx               # 搜索
    login/page.tsx
    api/v1/.../route.ts
  components/                     # 卡片、输入条、决定选项、空状态
  lib/
    db/{client.ts,schema.ts,queries.ts}
    ai/{client.ts,organize.ts,validate.ts}
    domain/{rules.ts,time.ts,status.ts}
    jobs/{worker.ts,queue.ts}
    auth/{session.ts,guard.ts}
  prompts/organize.v0.md          # 本交付包提供
  spec/organize.schema.json       # 本交付包提供
  eval/                           # 本交付包提供
  tests/
  public/manifest.webmanifest
  public/icons/...
  Dockerfile, docker-compose.yml
  .env.example                    # 只放变量名与说明，不放真实密钥
```

## 2. 数据表（逻辑）

SQLite 字段可用 `TEXT` 存 ISO 8601（UTC 或带偏移），时间比较统一转 UTC 或 Unix ms；以下为必填字段建议。

### raw_items

```sql
CREATE TABLE raw_items (
  id                TEXT PRIMARY KEY,
  content_text      TEXT NOT NULL,
  content_type      TEXT NOT NULL DEFAULT 'text',       -- text | url
  source_url        TEXT,
  source_channel    TEXT NOT NULL DEFAULT 'web_paste',
  raw_meta          TEXT NOT NULL DEFAULT '{}',          -- JSON
  captured_at       TEXT NOT NULL,                       -- ISO 8601 UTC
  created_at        TEXT NOT NULL
);
```

### cards

```sql
CREATE TABLE cards (
  id                TEXT PRIMARY KEY,
  raw_id            TEXT NOT NULL UNIQUE REFERENCES raw_items(id) ON DELETE CASCADE,
  status            TEXT NOT NULL DEFAULT 'pending',     -- pending|organized|needs_decision|failed|archived
  soft_label        TEXT NOT NULL DEFAULT 'unknown',     -- idea|reference|task|event|mixed|unknown
  title             TEXT NOT NULL DEFAULT '',
  summary           TEXT NOT NULL DEFAULT '',
  tags_json         TEXT NOT NULL DEFAULT '[]',
  key_points_json   TEXT NOT NULL DEFAULT '[]',
  tasks_json        TEXT NOT NULL DEFAULT '[]',          -- TaskFacet[]
  events_json       TEXT NOT NULL DEFAULT '[]',          -- EventFacet[]
  schema_version    TEXT NOT NULL DEFAULT '0.1',
  user_edited_json  TEXT NOT NULL DEFAULT '[]',          -- 被用户改过的字段名
  error_message     TEXT,                                -- failed 时简短原因，不存密钥/原文大段
  version           INTEGER NOT NULL DEFAULT 1,          -- 乐观并发/撤销
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_cards_status ON cards(status);
CREATE INDEX idx_cards_updated ON cards(updated_at);
```

`searched_text` 可用 SQLite FTS5 虚拟表或应用层 `LIKE`/FTS 触发器维护；v0.1 数据量小，先用 FTS5 或完整字段拼接 + LIKE。标签过滤可对 `tags_json` 精确/JOIN 标签表，MVP 直接在应用层解析 JSON 过滤也可。

### decisions

```sql
CREATE TABLE decisions (
  id                TEXT PRIMARY KEY,
  card_id           TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  type              TEXT NOT NULL,       -- ambiguous_time|unclear_intent|conflict|duplicate
  question          TEXT NOT NULL,
  reason            TEXT NOT NULL,
  options_json      TEXT NOT NULL,       -- [{label,value}]
  status            TEXT NOT NULL DEFAULT 'pending', -- pending|resolved|dismissed
  resolved_option   TEXT,                -- 选项下标或 value 的 JSON
  resolved_at       TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_decisions_card ON decisions(card_id);
```

### ai_runs

```sql
CREATE TABLE ai_runs (
  id                TEXT PRIMARY KEY,
  card_id           TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL,       -- deepseek
  model             TEXT NOT NULL,
  prompt_version    TEXT NOT NULL,       -- v0
  schema_version    TEXT NOT NULL,       -- 0.1
  raw_output        TEXT,                -- 模型原始文本，便于排查/重放
  parsed_json       TEXT,                -- 通过校验后的 JSON
  validation_ok     INTEGER NOT NULL DEFAULT 0,
  error_kind        TEXT,                -- timeout|rate_limit|invalid_json|schema|evidence|network|unknown
  latency_ms        INTEGER,
  input_tokens      INTEGER,
  output_tokens     INTEGER,
  created_at        TEXT NOT NULL
);
```

### edits

```sql
CREATE TABLE edits (
  id                TEXT PRIMARY KEY,
  card_id           TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  actor             TEXT NOT NULL,       -- user|system|ai
  field             TEXT NOT NULL,
  before_json       TEXT,
  after_json        TEXT,
  created_at        TEXT NOT NULL
);
```

重要：上述所有内容都来自原文或用户编辑；**原文表不在 AI 更新路径里**。数据库迁移用 Drizzle migrations，不手改生产库。

## 3. API（`/api/v1`，全部需要登录/令牌）

| 方法 | 路径 | 作用 | 关键返回/规则 |
|---|---|---|---|
| POST | `/raw-items` | 捕获 | 请求 `{content, source_channel?}`；校验非空、长度≤20000。事务内保存 raw + pending card + 入队；201 立即返回，不等 AI |
| GET | `/cards?view=stream&tag=&cursor=&limit=` | 信息流/筛选 | 按 `captured_at` 倒序游标分页；不回传空卡片以外的敏感信息；`pending/failed` 也会出现（原文可见） |
| GET | `/cards/:id` | 详情 | card + raw + 待决定 + 最近 ai_run/整理依据；证据可定位原文 |
| PATCH | `/cards/:id` | 用户编辑 | 只接受 `title/summary/tags/key_points/tasks/events`（均可选）；更新 `user_edited_fields`、写 edits、version+1；不直接改变 status（已整理卡片保持 organized；needs_decision 取决于未决 decision） |
| POST | `/cards/:id/reprocess` | 重新整理 | 用原文重调 AI；成功后替换 AI 字段并保留旧 run 可恢复；失败不影响当前卡片 |
| DELETE | `/cards/:id` | 删除条目 | 级联删除 raw/card/decisions（确认后）；MVP 为硬删除 |
| POST | `/cards/:id/decisions/:decisionId/resolve` | 解决待决定 | body `{optionIndex}` 或 `{value}`；校验选项→应用→status 回 organized→写 edits |
| POST | `/cards/:id/decisions/:decisionId/dismiss` | 忽略 | 保留原文/卡片，不追问，status 回 organized |
| GET | `/search?q=&tag=&cursor=` | 搜索 | 搜索原文+标题+摘要+标签+结构件文本；返回卡片和命中片段；空 q + tag 即筛选 |
| GET | `/today?date=YYYY-MM-DD` | 今天 | 返回当天 `events`（start_at 属于当天）与 `due_at`/`due_date` 落在当天的未完成任务；不含无日期待办 |
| GET | `/export?format=json` | 导出 | 全量 raw+card+decisions（脱敏不含密钥）；`markdown` 可后置到 Phase 2 |
| GET | `/health` | 探活 | 不鉴权；不泄露配置 |

约定：

- 统一错误结构 `{error:{code,message}}`；不把 API Key、完整原文文件路径、堆栈回给前端。
- 输入/输出时间一律带时区 ISO 8601；服务端以 `APP_TIMEZONE`（默认 `Asia/Shanghai`）呈现「今天」。
- Web 用 `HttpOnly; Secure; SameSite=Lax` 会话 Cookie；未来 DSH 插件/App 用 `Authorization: Bearer <personal token>`，token 可轮换。
- 请求体限制（如 ≤ 256 KB），按 IP/账号简单限流；HTML 不被当作可执行内容渲染（React 转义）。

## 4. AI 整理 Worker

1. POST 捕获事务提交后入队（jobs 可以是数据库 `cards.status='pending'` + 启动扫尾；单进程内存队列也可以，但必须处理重启：启动时把所有 `pending` 重新入队）。
2. Worker 取任务 → 读取原文、`now`、时区 → 渲染 `prompts/organize.v0.md` → 调 DeepSeek（低随机性，例如温度 0–0.2；模型名放环境变量 `DEEPSEEK_MODEL`；按官方当前参数设置 JSON 输出）。
3. 记录 `ai_runs`（延迟、模型、原始输出）；解析 JSON → Ajv 校验 → 证据校验/日期规则 → 规范化标签 → 后端冲突/重复检查。
4. 成功：写回卡片字段 + decisions（如有）→ 状态 `needs_decision` 或 `organized`；写 `ai_runs`。
5. 失败：重试 2 次（超时/网络/429/5xx 可重试；Schema 错可重试一次提示修复；401/余额不足不重试），最终 `failed` 并保留原文；UI 显示重试。
6. 重复/冲突：规范化文本（去空白/标点）相同，或同 URL 且 7 天内已有卡片 → `duplicate`；事件区间重叠（半开区间 `[start,end)`，`end` 缺省按零长度点处理或仅比较明确时间段）→ `conflict`。这些决策不阻塞原文入库。

**MVP 的 DeepSeek 调用细节**

- 环境变量：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`（默认官方 API 地址）、`DEEPSEEK_MODEL`、`APP_TIMEZONE`。
- 不把 Key 暴露给浏览器；不记录 Authorization；错误信息丢给前端前先脱敏。
- 若 API 支持 JSON 模式，指定 `response_format: {type:"json_object"}`；仍用同一 Schema 做服务端校验（不依赖模型自觉）。
- 请求超时与重试有上限；单次 AI 卡住不能阻塞用户继续捕获（并发 worker 2–3 个即可）。
- 不要本地缓存他人内容到未加密日志；提示词日志可关闭。上线前按 DeepSeek 当前服务条款告知隐私。

## 5. 前端页面与交互（MVP）

| 页面/组件 | 必须实现 | 明确不做 |
|---|---|---|
| 信息流 `/` | 底部输入条；卡片统一骨架；整理中/失败/待决定状态；顶部“今天”薄条和“待决定”薄条仅在有内容时出现 | 统计卡片、图表、瀑布流、大量徽标 |
| 捕获 | Enter/Ctrl+Enter 提交；提交后立即原位插入“整理中”卡片；失败可重试；输入框自动增高最多 4 行 | 类型选择器、分类弹窗、强制标签 |
| 卡片详情 `/card/:id` | 原文、来源、整理依据、任务勾选、编辑、重新整理、删除、待决定选项；撤销 toast | 富文本编辑器、附件管理（MVP 只文本/链接） |
| 待决定 `/pending` | 按时间列出待决定卡片；一张卡一张提案；点击选项/忽略立即处理；处理后回信息流 | 审批流、批量操作、红点催促 |
| 今天 `/today` | 时间线；按时间展示 events 与到期任务；过期待办提示；空时隐藏入口 | 月/周日历视图、拖拽排程 |
| 搜索 `/search` | 输入即搜（防抖）；关键词+标签过滤；命中片段高亮；空结果安静提示 | 向量搜索、问答（Phase 2） |
| PWA | manifest、图标、standalone、iOS/安卓主流浏览器适配；离线不保证 | 推送、后台同步（以后原生做） |

**关键交互实现细节**

- `POST /raw-items` 返回后先用本地 pending 对象渲染，再在 1–2 秒轮询（或 SSE）卡片状态；完成后只替换该卡内容，不重排列表、不滚顶。
- 所有修改先乐观更新 UI，失败回滚并 toast；删除/解决待决定支持 5–10 秒内撤销。
- 主界面仅保留 `< 4` 个交互控件：搜索入口、今天薄条、待决定薄条、底部输入条；不要把按钮排成工具栏。
- 空状态、加载骨架、错误态按 `01-product-brief.md` 4.6；不能出现浏览器默认 alert/confirm 样式（删除用内联确认/自绘弹层）。
- 移动端视口 `360×640` 起检查；桌面内容居中 680px；hover 效果仅作增强，触屏可完成全部操作。

## 6. 安全与隐私（MVP 必做）

- 单用户口令登录：`BRAIN_PASSCODE_HASH`（Argon2/bcrypt 或 scrypt hash）与 `SESSION_SECRET` 放 `.env`，不写数据库/仓库；首次部署可用脚本生成 hash。登录失败限速。
- 个人 API Token（`BRAIN_API_TOKEN`）仅给 DSH 插件/未来的 App 用，和登录口令分开；放 `Authorization: Bearer`；日志不打印。MVP 可先生成但未启用，接口 guard 支持两种凭证。
- 全部页面和 API 除 `/login`、`/api/v1/health` 外都需鉴权；不要用前端隐藏按钮当作权限。
- 全站 HTTPS（部署层 Caddy/Nginx 反代）；安全响应头（CSP 基础、X-Content-Type-Options 等）；用户输入只作文本渲染，禁止 `dangerouslySetInnerHTML`。
- `.env*` 加入 `.gitignore`；日志中不打印密钥、Cookie、完整原文。错误上报（如以后接入 Sentry）先脱敏。
- 数据导出 JSON；删除为硬删除并级联。数据库文件按权限保存并定期备份（个人数据不丢比高级加密更重要；需要可后续加磁盘加密）。
- 告知用户：整理时原文会发送到 DeepSeek API；不要往测试集放真实密码/证件等敏感内容。

## 7. 开发任务拆解（按提交/验收顺序）

> 每个任务完成都要能运行/验证；不要一次性生成整个 App 再调试。任务 1–7 为 MVP 必须；8–10 为上线前一环。

### M0 · 地基（0.5–1 天）

1. **初始化工程**：Next.js + TypeScript + Tailwind/CSS Modules、Vitest、Drizzle + better-sqlite3；`.env.example`；脚本 `dev/build/start/db:migrate/test`。验收：空白页 + `/api/v1/health` 返回 200；`npm test` 通过 1 个烟雾测试。
2. **数据库与迁移**：按第 2 节建表；迁移脚本可重复执行；`DATABASE_PATH` 可配置。验收：`db:migrate` 生成 SQLite，插一条 raw/card 读回；cascade 删除有效。
3. **鉴权**：单用户登录页、scrypt/Argon2 校验、Cookie 会话、API guard（Cookie 或 Bearer）、登出；未登录访问 `/` 跳 `/login`。验收：无凭证 API 返回 401；登录后可访问；退出失效。

### M1 · 捕获与整理闭环（核心，1–2 天）

4. **捕获 API + 队列**：`POST /raw-items` 事务写 raw+card(pending)+入队，校验与限流；worker 消费 pending，启动扫描恢复；GET 单卡状态。验收：提交后 <300ms 返回；pending 卡可见；进程重启后 pending 会被继续处理。
5. **AI 整理模块**：DeepSeek 客户端 + prompt 渲染 + JSON 解析/Ajv 校验 + 证据校验 + 日期/歧义规则 + 失败重试与 `ai_runs` 记录。提供 Fake Provider 用于测试；用 `eval` 中样例写至少 8 个规则单测。验收：对示例 A 返回合法 organized 卡片，示例 B 返回 needs_decision 且无 events，示例 C 不执行指令；非法 JSON 重试后 failed 且原文仍在。
6. **主界面信息流**：顶栏、常驻底部输入条、卡片骨架、整理中/失败/已整理状态、轮询刷新、空状态。验收：`360px` 宽手机视图下完成“输入→看到 pending→看到卡片”，无整页刷新/跳动。

### M2 · 信任与使用闭环（2–3 天）

7. **卡片详情与编辑**：详情页/弹层显示原文、来源、整理依据、任务勾选；行内编辑标题/摘要/标签/结构件；重新整理（成功后保留旧 run 可恢复）；删除；撤销 toast；`PATCH` 写 edits。验收：修改任一字段后刷新仍在；原文字段不可改；重新整理失败不破坏旧值。
8. **待决定**：列表/详情中的方案卡片；resolve/dismiss 接口；选择 ISO 时间后生成事件并回到 organized；忽略不再追问；冲突/重复检查（可先用后端规则实现）；撤销。验收：示例 B 点选项后出现对应事件；点忽略保持普通卡片；不反复提示。
9. **今天视图**：按 `APP_TIMEZONE` 聚合当天事件与到期任务；无日期待办不出现；顶部薄条仅在非空时显示；`.ics` 导出可选（放在此任务或 Phase 2）。验收：固定 now 的系统测试覆盖当天/跨天边界；空时不显示。
10. **搜索与导出**：关键词搜索（标题/摘要/原文/标签/关键点/结构件文本）与标签筛选；关键词参数防注入；JSON 全量导出；搜索空结果提示。验收：搜原文中的关键词可命中；导出文件可解析；未授权无法导数据。
11. **测试与评跑**：`npm run eval:dry` 对 40 条 seed 生成可给人工评分的输出骨架；接真实 DeepSeek 的 `npm run eval` 可选（需环境变量）；端到端冒烟 Playwright 或手测清单。验收：`npm test` 全绿；40 条都有运行记录；关键规则测试通过。

### M3 · 上线与打磨（1–2 天）

12. **PWA 与部署**：manifest/图标/主题色/standalone；Dockerfile + docker-compose（应用 + Caddy/Nginx HTTPS 反代，SQLite volume 持久化）；`.env.example` 部署说明；备份脚本 `backup.sh`（复制/打包 SQLite，保留 7 天即可）。验收：手机浏览器通过 HTTPS 打开、添加到主屏幕（浏览器支持时）；重启容器数据仍在。
13. **体验打磨**：按 `01-product-brief.md` 检查间距、字体、颜色、触控目标、空/错/加载状态；对比原型校正视觉；在手机真机浏览器走通全流程；修复发现的问题。
14. **隐私/安全检查**：`.env` 不入库；日志扫描；401/403 覆盖所有接口；XSS/HTML 转义；备份恢复演练；README 写明数据去向与删除/导出方法。

> 时间估算仅供排期参考；真正上线门槛以 `01-product-brief.md` 6.3 与 [02 契约](02-ai-contract.md) 第 5 节评测指标为准。

## 8. 交给 DeepSeek 的实现指令

每次只让它做一个小任务，把相关文档作为上下文。推荐首条消息模板：

> 你是本项目的实现开发者。请先阅读以下文件（我会逐条粘贴或放在仓库中）：
> `docs/01-product-brief.md`、`docs/02-ai-contract.md`、`docs/03-mvp-plan.md`、`prompts/organize.v0.md`、`spec/organize.schema.json`、`eval/README.md`。
> 本轮只完成 **M0 任务 1：初始化工程**，不要做其他任务。完成后请给出：改动的文件、运行命令、我如何验证（具体点击/命令）、以及任何偏离规格的说明。不要索要或写入真实 API Key；使用 `.env.example`。如果规格有歧义先列出来一次问完，不要自行扩展范围。

后续每轮：

1. 只给一个任务编号（如“M1 任务 5：AI 整理模块”），要求先写/跑测试再交付。
2. 要求它**不要修改评测集/期望结果来让测试通过**。
3. 每次验收时运行 `npm test` 与对应演示路径；有失败原文贴回。
4. 任何新功能都先问：“这属于 MVP 吗？不做会失去什么？”
5. 密钥只由你写进本机 `.env.local`（或部署环境变量）；不发给 DeepSeek 的任何会话。部署前提醒用户把 `.env.local` 排除出版本控制。

## 9. 完成定义（DoD）

- 我能用手机浏览器打开部署地址，登录后丢入文字/链接；不看说明也能看懂卡片。
- 40 条种子评测集通过率达标（见契约）；失败/超时不会丢原文。
- 任何 AI 生成的待办/日程/标签可编辑/撤销；无错误自动排程。
- 不选类型、不点确认弹窗、不看仪表盘，也能完成核心流程。
- 所有数据可导出/删除；Key 不暴露；部署重启后数据与 pending 任务不丢。
- 若上述任一项不满足，不进入功能扩展（语音、外部信息源、原生 App）。

## 10. 后续阶段（不在本次实现，但先留好接口）

- **Phase 2**：语义检索（embedding + 向量索引，或先用 SQLite FTS + 查询扩展）；基于检索证据的问答（带引用、无依据直说）；每日可选简报；`.ics` 导出；语音/OCR（服务端或端侧）；修正样本回流评测。
- **Phase 3**：DSH 插件（调用同一 API）；鸿蒙原生 App（系统分享入口、提醒、日历写入、离线队列、推送）。
- **Phase 4**：外部信息源（邮件转发、RSS、剪藏、微信/文档导入等）逐个接入，全部静默汇入同一信息流。

每条扩展都必须通过同一道门：先证明它让核心“丢 → 整理 → 找回”更好，且不增加必须的分类/配置摩擦。
