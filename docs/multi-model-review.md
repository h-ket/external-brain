# 外置大脑（external-brain）多模型审查报告：可读性与产品化

## 元信息

| 项 | 值 |
|---|---|
| 审查对象 | 外置大脑 `v0.2.0`（Core / CLI / Web，工作区快照 `main...origin/main`） |
| 审查日期 | 2026-12-23 |
| 审查执行 | DeepSeek Harness 子代理（hy4-flash）独立静态通读 + 主代理交叉核验 |
| 审查方法 | 静态通读源码、测试、文档、部署与启动脚本；不修改任何被审查代码 |
| 测试基线 | README 声明 39 项 Vitest 单元测试（`tests/` 共 39 个 `it`）与真实 Edge E2E 冒烟脚本；静态核验数量准确 |
| 审查聚焦 | 可读性（模块边界、重复契约、命名、文档与代码一致性、测试可读性）与产品化（启动/生产配置、部署、备份恢复、安全默认、UI 文案） |

> 状态说明：本报告记录审查时点的事实与建议，审查时未对代码做修改；处置后在对应条目标注“已修复”并附证据，不改写历史结论。当前处置状态与验证证据见文末「处置记录」。

## 总体结论

Core / CLI / Web 架构边界清晰，产品定义克制且诚实（原文永生、不确定就挂起、安静界面），加密设置与数据去向说明到位。**主要风险在生产配置链路与数据可携带性**：README 的 `npm start` 上线步骤在实际代码里不会让 Core 进入生产模式，也不会把 `.env.local` 传给 Core，导致默认口令 `external-brain` 与硬编码 `SESSION_SECRET` 在生产模式下依然生效；有导出与备份但没有导入/恢复闭环，与「原文永生」承诺不符。可读性方面，`types.ts` / `time.ts` 存在两份逐字节相同的 244 / 361 行副本，多个千行级文件混合多职责，且 `docs/03`、`docs/04`、`eval/README.md` 与当前技术栈漂移明显。以下问题按严重度分级列出，每条含位置、影响与建议。

---

## 一、高优先级（发布/上线前必改）

### H1. `npm start` 未把 Core 置于生产模式，`.env.local` 对 Core 无效【已核验 · 已修复】

- **位置**：`README.md:65-77`、`scripts/open.mjs:8,151-155,163-171`、`packages/core/src/lib/auth.ts:9-15,17-19,49`、`packages/core/src/lib/model-settings.ts:117`、`packages/core/src/lib/api.ts:153`。
- **问题**：README 让用户在 `.env.local` 写 `BRAIN_PASSCODE_HASH`、`SESSION_SECRET` 和模型 Key 后 `npm run build && npm start`。但只有 Next.js 进程会自动读取 `.env.local`；Core 由 `open.mjs:151-155` 以普通 `node` 启动，只继承 `...process.env`，项目内无任何 dotenv/env 加载逻辑。更严重的是 `open.mjs` 虽接收 `--production`（`:8,165-167`），却从未给 Core 子进程设置 `NODE_ENV=production`。于是 `npm start` 下 `auth.ts:49` 仍接受默认口令 `external-brain`、`:14` 用硬编码开发 `SESSION_SECRET`、`model-settings.ts:117` 用硬编码开发加密密钥、`api.ts:153` 不设置 Secure Cookie；`hasProductionPasscodeConfig()`（`auth.ts:17-19`）导出后从未被调用，生产启动没有任何校验或告警。Docker 反因 `Dockerfile:15`、`docker-compose.yml:11` 显式设了 `NODE_ENV=production` 而幸免，但 `.env` 若只复制 `.env.example` 未生成哈希，容器会「启动成功却永远登录失败」，登录接口只返回笼统 401。
- **影响**：最严重的真实配置缺陷——上线入口的安全前提实际失效，且用户按 README 操作无从察觉。
- **建议**：在 `scripts/open.mjs` 解析 `.env.local`/`.env` 并注入 Core 子进程环境；`--production` 时强制给 Core 设 `NODE_ENV=production`；启动时调用 `hasProductionPasscodeConfig()` 并校验 `SESSION_SECRET` 强度，缺失即以清晰中文报错退出；给 Docker 补 `.env` 初始化命令与启动前自检。

### H2. 备份恢复闭环缺失，兑现不了「原文永生」与「导出可读回」【已修复】

- **位置**：`scripts/backup.mjs:20-50`、`packages/core/src/http/routes/v1/export/route.ts:13-29`、`docs/04-web-first-usable.md:78,244,276`、`README.md:82-85`。
- **问题**：导出 9 张表并正确排除 `api_tokens`、`ai_provider_settings`、`jobs`（避免密钥泄露，合理），但**没有导入/恢复接口或脚本**；`backup.mjs` 只用 `VACUUM INTO` 在本机保留 7 份快照，无校验、无异地复制、无 `db:restore`。文档明确承诺「导出可读回」和「备份恢复演练」。
- **建议**：增加 `scripts/restore.mjs`（校验备份命名与完整性、停 Core 后替换、回滚保护）与 `npm run db:restore`，在 README 给出演练步骤；为 JSON 导出补校验/导入脚本或明确收窄文档承诺。补备份恢复与导出结构的自动化测试。

### H3. 确定的逻辑缺陷：冲突决策死代码与 worker 锁泄漏【已修复】

- **位置**：`packages/core/src/lib/store.ts:1000-1036`、`packages/core/src/lib/worker.ts:51-56`。
- **问题**：`resolveDecision` 中 `ignore = value === 'ignore'`，分支 `else if (decision.type === 'conflict' && value === 'ignore')`（`:1031`）却位于 `if (!ignore)`（`:1010`）内部，永不可达——用户选择「不采用这个新日程」并不会移除冲突日程。`worker.ts:51-56` 在 `try` 之前设置 `__ebWorkerProcessing = true`，若 `activeProviderName(db)` / `activeProviderModel(db)` 抛错，全局锁永不释放。
- **建议**：把冲突 ignore 分支移出 `if (!ignore)` 并补决策测试；把 `__ebWorkerProcessing = true` 移入 `try` 或改为 `try/finally` 全包裹。

---

## 二、中优先级（正式发布前）

### M1. 共享契约重复：两份逐字节相同的 `types.ts` 与 `time.ts`【已修复】

- **位置**：`packages/web/lib/types.ts` vs `packages/core/src/lib/types.ts`（244 行逐字节相同）；`packages/web/lib/time.ts` vs `packages/core/src/lib/time.ts`（361 行逐字节相同）；另 `tokens.ts:6-13` vs `ApiAccessView.tsx:6-13`、`store.ts:1129-1137` vs `CardDetail.tsx:14-30`、`model-settings.ts:79-105` vs `ModelSettingsView.tsx:9-35`、`FeedCardItem.tsx:7-9` vs `store.ts:517-519` 的 `normalizeForCompare`。
- **问题**：契约变更需改两处以上，是后续类型漂移的结构性来源。同时 `DEFAULT_TIMEZONE` 在两份 `time.ts:1` 都有导出却从未引用，实际代码在至少 5 处硬编码 `'Asia/Shanghai'`（`store.ts:42`、`me/route.ts:11`、`BrainApp.tsx:144,634` 等）；版本号分散在 6 处（`package.json:3`、三个子包 `package.json:3`、`version.ts:2`、`brain.mjs:4`）。
- **建议**：建立 `packages/shared`（或让 Web 以相对路径导入 Core 的纯类型/时间工具），删除逐字节副本；把 `DEFAULT_TIMEZONE` 与版本号收敛为单一来源。

### M2. 巨型文件与长函数混合多职责【部分修复】

- **位置**：`packages/core/src/lib/store.ts`（1197 行；`editCard` :734-863 130 行、`resolveDecision` :970-1045 76 行嵌套、`restoreSnapshot` :367-415 手写 4 表逐列 INSERT）、`packages/web/components/BrainApp.tsx`（1161 行；约 30 个 `useState` :93-143、10 个 `useEffect` :148-306、25 个内联处理函数、7 个视图 JSX :622-1161）、`CardDetail.tsx`（824 行）、`model-settings.ts`（504 行）、`organizer.ts`（477 行）、`packages/cli/bin/brain.mjs:107-238`（130 行 `if (command === ...)` 链）。
- **问题**：核心领域逻辑、事务、映射与快照集中于单文件；前端数据层、路由层、菜单与渲染集中于单组件；`organizer.ts:328-343` 与 `:443-459` 的远端 HTTP 错误处理/错误解析几乎逐行重复，且 `sanitizeDecision(decision, rawText)`（`:84`）的 `rawText` 参数完全未使用。
- **建议**：`store.ts` 按 `capture / edit / decision / reprocess / snapshot` 拆模块；`BrainApp.tsx` 抽出 `useFeed`、`useSearch`、`useUndo` 与视图组件；`CardDetail.tsx` 抽出编辑态与候选预览态；`organizer.ts` 抽出 `callRemote` 公共错误处理；`brain.mjs` 改为命令分发表。

### M3. 文档漂移与缺失的脚本入口【已修复】

- **位置**：`docs/03-mvp-plan.md:240,256,260`、`docs/04-web-first-usable.md:230-233,239,246`、`docs/05-v0.1.1.md:65,69,155`、`docs/06-v0.1.2.md:47,109`、`eval/README.md:64,95-96`、`package.json:11-25`、`docker-compose.yml`、`scripts/e2e-smoke.mjs:5-6`、`scripts/e2e-extra.mjs:6-7`。
- **问题**：`docs/03` 与 `docs/04` 仍写 Tailwind/CSS Modules、Drizzle + `better-sqlite3`、`db:migrate`，实际只有 `ajv`/`ajv-formats` 与原生 `node:sqlite`（`packages/core/package.json:15-18`、`db.ts:1`）；`npm run eval` / `eval:dry` 在文档中反复出现但 `package.json` 中不存在；`docs/04:230-233` 接口路径与 `routes.ts:62-89` 不符；`docs/05:155` 要求健康检查返回 `0.1.1`，实际 `APP_VERSION='0.2.0'`（[version.ts](packages/core/src/version.ts)）；`docs/06:109` 称 `x-opencode-session` 每次请求自动生成，实际 `worker.ts:74`、`organizer.ts:216` 用基于 `cardId` 的稳定哈希，`docs/05:65` 又写「每次请求 32 位随机值」与同文件 `:69` 自相矛盾；`eval/README.md:64` 相对链接指向不存在的根目录；`docs/03:260` 承诺 docker-compose 含 Caddy/Nginx HTTPS 反代及 `backup.sh`，实际无反代、脚本是 `scripts/backup.mjs`；E2E 脚本默认连 `127.0.0.1:3100`、口令 `external-brain`，与 README 默认 3000 不一致且没有 npm script 入口。
- **建议**：清理或实现 `npm run eval`，修正上述技术栈/路径/版本/链接，把 E2E 脚本加入 `package.json`（`test:e2e`）并统一 `E2E_BASE_URL` 默认值；统一失败状态文案（信息流「整理失败」`FeedCardItem.tsx:82` vs 详情「待整理」`CardDetail.tsx:475` vs 文档「整理失败 · 重试」/「待整理 · 重试」）。

### M4. 安全边界与 UI 运维信息暴露【已修复：限流后于 v0.3.0 持久化】

- **位置**：`packages/core/src/lib/api.ts:89-99`、`login/route.ts:14`、`capture-api.ts:12`、`auth.ts:86-111`、`rate-limit.ts:4-16`、`organizer.ts:288-290`、`docs/06-v0.1.2.md:47`、`packages/web/components/ModelSettingsView.tsx:188,250`、`next.config.ts:11-24`。
- **问题**：`isSameOrigin` 对缺失 `Origin` 直接放行；登录与捕获限流键取自可被客户端伪造的 `x-forwarded-for`，且 `auth.ts` 与 `rate-limit.ts` 是两套独立进程内限流表，重启即清零；`redactSecret` 只替换 `config.apiKey`，`extraHeaders` 中敏感值若被上游回显不会脱敏；Core 裸 HTTP 响应无安全头，仅 Next 加了头且 CSP 只含 `frame-ancestors/base-uri/object-src`，无 `default-src`/`script-src`；模型设置页直接向普通用户展示 `SESSION_SECRET`、`MODEL_SETTINGS_SECRET` 等运维变量名；`BRAIN_PASSCODE` 明文回退（`auth.ts:48`）与 8 字符口令下限（`scripts/set-passcode.mjs:9`）偏弱。
- **建议**：限流键改为可信代理传入的固定 IP 或单用户全局键并合并两套实现；写请求在缺失 `Origin` 时拒绝或校验 `Sec-Fetch-Site`；`redactSecret` 覆盖 `extraHeaders` 所有值；Core 补基础安全头并强化 CSP；把运维变量名折叠进「高级说明」，提供首次设置口令与备份引导。

### M5. 部署形态与测试覆盖缺口【已补配置与测试；Docker/Caddy 未实机】

- **位置**：`docker-compose.yml:15-16`、`.env.example:48`、`README.md:79-87`、`tests/core-http.test.ts:37-98`。
- **问题**：`docker-compose.yml` 仅绑定 `127.0.0.1:3000:3000`，无 HTTPS 入口；配合 `.env.example:48` 的 `EB_SECURE_COOKIE=1`，局域网/VPS 通过 IP 访问时 Secure Cookie 可能不生效，README 未给 Docker 反代配置。`tests/core-http.test.ts:37-98` 把登录、CSRF、Token、捕获、撤销塞进一个巨型 `it`，失败时定位差；缺少对备份/恢复、Web 代理、`scripts/open.mjs` 编排、冲突决策 ignore 分支的测试。
- **建议**：补 Caddy + 自动证书的 HTTPS 反代示例与 `.env` 初始化说明；拆分核心 HTTP 测试并补上述缺口测试。

---

## 三、低优先级 / 观察项

- 命名一致性：同一 provider 有三种命名函数与标签（`model-settings.ts:21-42` 的 `PROVIDER_DEFAULTS`、`ModelSettingsView.tsx:43-47` 的 `providerName`、`CardDetail.tsx:69-74` 的 `providerLabel`）。
- `queries.ts:198-204` 先 `listFeed(db,{limit:100})` 再遍历全库，注释声称「iterate every card row directly」，实际多一次 100 卡投影并用 `allCards.find` 做 O(n²) 查找；搜索结果上限 100 静默截断。
- `store.ts:1084` 的 `createReprocessCandidate` 用 `SCHEMA_VERSION`（`'0.1'`）而非 `result.schemaVersion` 写入候选版本，`SCHEMA_VERSION` 本身在 `organizer.ts:26` 与 `store.ts:1113` 重复硬编码。
- `packages/cli/bin/brain.mjs:95-98` 的 `printCardLine` 未处理 `trashed` 状态，回收站卡片在 `brain list` 中会被标成「已整理」（`listFeed` 已过滤 trashed，属语义不一致）。
- `tests/domain.test.ts:27-60` 的 `freshEnv()` 与无框架路由直测（`tests/core-http.test.ts:9-34`）设计良好，可继续保持。

---

## 四、正面确认（审查中验证成立的优势）

- 架构边界明确：Core 独占 SQLite/`node:sqlite`、迁移、worker、模型 provider、Token、设置加密与 `/api/v1/*`（`README.md:15-19`、`docs/07-core-cli-web.md`）；Web 只保留界面与薄代理，CLI 只用 Node 内置模块。
- 密钥处理合理：网页保存的 Key 使用 AES-256-GCM + 随机 IV + `provider:字段` AAD 加密（`model-settings.ts:120-144`），`GET /settings/model` 只回尾号；Docker 显式设置 `NODE_ENV=production`。
- 产品文案与隐私边界清晰：`LoginScreen.tsx:70-78`、`BrainApp.tsx:714-726` 明确说明数据去向；「不确定就挂起」「原文永生」「所有自动操作可撤销」贯穿界面与文档。
- 测试组织良好：39 项 Vitest 测试用 `freshEnv()` 建独立临时库，中文行为描述清晰；真实 Edge E2E 覆盖登录、捕获、证据高亮、撤销、待决定、编辑锁定、搜索、回收站、导出与多视口。
- README 的当前状态披露诚实：明确 40 条 seed 的真实模型评测尚未在无 Key 环境运行，不把本地规则整理器通过当作模型质量结论（`README.md:132-135`）。

---

## 五、处置建议汇总（按顺序）

1. 修 `scripts/open.mjs` 生产模式与 `.env.local` 注入 + 启动前配置校验（H1）。
2. 修 `store.ts:1031` 冲突决策死代码与 `worker.ts:51-56` 锁泄漏（H3）。
3. 补 `db:restore` 与导出导入/校验闭环及演练文档（H2）。
4. 收紧安全：限流键、Origin、脱敏覆盖 `extraHeaders`、Core 安全头与 CSP（M4），并补 Docker HTTPS 反代示例（M5）。
5. 建 `packages/shared` 消除 `types.ts`/`time.ts` 逐字节重复并收敛常量/版本（M1）。
6. 清理文档漂移与 `npm run eval` / E2E 脚本入口（M3）。
7. 按模块拆分 `store.ts`、`BrainApp.tsx`、`CardDetail.tsx`、`organizer.ts`、`brain.mjs`（M2），再补测试缺口（M5）。

---

## 六、事实不一致 / 可疑缺陷清单

1. **`npm start` 未把 Core 置于生产模式，且 `.env.local` 对 Core 无效**（`scripts/open.mjs:8,151-155,165-167`；`README.md:68-77`；`auth.ts:9-15,49`）——最高优先级（H1）。
2. **`resolveDecision` 死代码**：`store.ts:1031` 位于 `if (!ignore)`（`:1010`）内，选择「不采用这个新日程」不会移除冲突日程（H3）。
3. **`createReprocessCandidate` 版本硬编码**：`store.ts:1084` 用 `SCHEMA_VERSION` 而非 `result.schemaVersion`；`SCHEMA_VERSION` 在 `organizer.ts:26` 与 `store.ts:1113` 重复（低优先）。
4. **`worker.ts:51-56` 全局锁泄漏**：`__ebWorkerProcessing = true` 在 `try` 之前设置（H3）。
5. **`queries.ts:198-204` 先投影再查找**：注释与实现不符，且 O(n²)、搜索静默截断 100 条（低优先）。
6. **CLI `printCardLine` 未处理 `trashed` 状态**：`brain.mjs:95-98`（低优先）。
7. **文档与脚本入口不一致**：`docs/04-web-first-usable.md:230-233`、`docs/05-v0.1.1.md:65,69,155`、`docs/06-v0.1.2.md:109`、`eval/README.md:64,95-96`、`scripts/e2e-smoke.mjs:5`（M3）。
8. **README 数字准确**：「39 项单元测试」经静态核对属实，无需修改。

---

## 七、处置记录（2026-12-23）

历史结论保持原样；以下是本轮实际处置与验证证据，修复随 **v0.2.1** 发布，其中限流持久化随后续 **v0.3.0** 完成。

| 条目 | 状态 | 处置与证据 |
|---|---|---|
| H1 | 已修复 | 新增 `packages/core/src/lib/env.ts`：`.env`/`.env.local` 加载（进程环境优先）与生产配置校验；`scripts/open.mjs` 加载同源 env，并对 Core 强制 `NODE_ENV=production`；`startCoreHttpServer` 启动前快速失败。`tests/env.test.ts` 覆盖默认口令、弱/缺失密钥与加载优先级；用隔离 env 文件实际执行 `npm start` 生产启动与完整 Edge E2E。 |
| H2 | 已修复 | `scripts/backup.mjs` 增加快照完整性与外键校验；新增 `scripts/restore.mjs`（命名/完整性/必需表校验、运行中 Core 拒绝恢复、替换前自动保存回滚副本、清理旧 WAL/SHM）与 `scripts/import.mjs`（JSON 导出校验并导入空库，外键/完整性校验）。`tests/restore.test.ts`、`tests/import.test.ts` 覆盖；实际演练：运行中恢复被拒绝、离线恢复后卡片保留、回滚副本保留恢复前标记、JSON 导入 35 行且 Token 为 0。README 与 `docs/08` 更新承诺与边界。 |
| H3 | 已修复 | `resolveDecision` 的 `conflict` + `ignore` 分支移出 `if (!ignore)`；`processNextJob` 将配置读取与处理统一放入 `try/finally`，次级记录错误也保证释放锁。`tests/domain.test.ts` 新增冲突忽略及撤销测试、配置读取抛错后的锁释放测试。 |
| M1 | 已修复 | 删除 `packages/web/lib/types.ts`、`time.ts`；Web 改从 `@external-brain/core/types` 与 `/time` 导入（Core 包新增子路径 exports 与 Web workspace 依赖）；`DEFAULT_TIMEZONE` 收敛到 Core `time.ts` 并在 store、/me、Web 界面复用；Core 与 CLI 版本号改为读取各自 `package.json`，不再手写源码副本。`package-lock.json` 已更新。 |
| M2 | 部分修复 | 已抽出 `organizer.ts` 的统一 `requestRemoteJson`（网络/超时/HTTP 错误/脱敏共用），删除 `sanitizeDecision` 未使用的 `rawText` 参数；CLI 改为 `handlers` 命令分发表并处理 `trashed` 标签；重整理候选改用 `result.schemaVersion`，错误记录使用活动版本。`store.ts`、`BrainApp.tsx`、`CardDetail.tsx` 等巨型模块的完整拆分仍是后续结构债，不在本轮伪装为完成。 |
| M3 | 已修复 | docs/03、04 加实现现状说明并修正接口/栈/备份描述；docs/05、06、07 修正版本、会话哈希与命令；`eval/README.md` 链接改到真实资源并明确自动评测器尚未实现；`package.json` 增加 `test:e2e:smoke`、`test:e2e:extra`、`test:e2e`、`db:restore`、`db:import`；E2E 默认地址统一为 3000；失败状态文案统一为「整理失败」。 |
| M4 | 已修复 | `isSameOrigin` 对缺失 `Origin` 只接受 `Sec-Fetch-Site: same-origin`；登录与捕获限流合并到 `rate-limit.ts`，使用不可伪造的 `login:owner` / `capture:owner` 键；`redactSecrets` 覆盖 API Key 与全部 `extraHeaders` 值；Core 增加统一安全响应头与 CSP，Web CSP 加严（已由生产 E2E 验证）；模型设置运维变量收进折叠的「高级」说明；口令最短 12 字符，生产校验拒绝默认开发口令。**v0.3.0 补齐**：限流记录持久化到 SQLite schema v3（`rate_limit_hits`，Core 重启不清零），新增 `tests/rate-limit.test.ts`；Caddy 示例补 HSTS 与隐藏 Server 头。 |
| M5 | 已补配置与测试；Docker/Caddy 未实机 | `docker-compose.yml` 新增 `https` profile 的 Caddy 服务，新增 `deploy/Caddyfile` 与 `docs/08-https-deployment.md`（自动 HTTPS、首次 `.env` 初始化、备份/恢复/导入）；`tests/core-http.test.ts` 拆成 4 个独立测试，并覆盖安全头、缺失 Origin、`Sec-Fetch-Site`、Bearer 权限边界、撤销与全局限流；新增备份恢复/导入/环境/冲突/worker 测试。**未验证**：Docker 镜像构建、容器运行与真实证书签发（当前环境未实跑）；上线前需在目标 VPS 实测。 |

本轮最终验证汇总见仓库 README「当前状态」与提交说明。
