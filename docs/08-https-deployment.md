# 08 · Docker 与 HTTPS 反代部署

## 1. 首次配置

```powershell
Copy-Item .env.example .env
npm run passcode -- "一个至少 12 个字符的长口令"
```

把输出写入 `.env`（不要提交）：

```env
BRAIN_PASSCODE_HASH=scrypt$...
SESSION_SECRET=...
# 可选但推荐：独立、稳定的模型 Key 加密密钥（至少 32 字符）
MODEL_SETTINGS_SECRET=...
# Core 会在生产模式加载项目根的 .env / .env.local；也可放在部署环境变量
```

`npm start` 和 Docker 都会设置 `NODE_ENV=production`。若缺少或使用弱口令/默认口令/过短 `SESSION_SECRET`，Core 会启动失败并明确列出问题，不会带着开发默认值上线。

## 2. 本机直接运行

```powershell
npm ci
npm run build
npm start
```

生产模式默认绑定 `127.0.0.1:3000`（Web）和 `127.0.0.1:4100`（Core）。Web 经 `CORE_URL` 代理 Core；Core 不应直接暴露到公网。

经回环 HTTPS 隧道或反代访问时保持 `EB_SECURE_COOKIE=1`。只有本机纯 HTTP 验收时才临时在环境变量中设 `EB_SECURE_COOKIE=0`，验证后删除。

## 3. Docker + Caddy HTTPS

`docker-compose.yml` 默认只启动 `brain` 并绑定 `127.0.0.1:3000`；带上 `https` profile 会额外启动 Caddy 自动申请证书。把 `.env` 里的 `BRAIN_DOMAIN` 设为解析到服务器的真实域名，并确认 80/443 已放行：

```powershell
docker compose --profile https up -d --build
```

Caddy 配置见 [deploy/Caddyfile](../deploy/Caddyfile)：自动把 `https://$BRAIN_DOMAIN` 反代到容器内 `brain:3000`，证书保存到 `caddy-data` 卷；同时发送 HSTS、隐藏 Server 头。`brain` 容器仍只把 3000 端口发布到宿主 `127.0.0.1`，公网只经过 Caddy。容器 HTTP → HTTPS 跳转由 Caddy 自动处理。

国内 VPS / 无法直连 Let's Encrypt 时，需自备证书挂载或改用 DNS 验证方案；本项目只提供标准 Caddy 示例。

## 4. 数据、备份与恢复

- 个人数据只放在 `brain-data` 卷（容器内 `/data`），不会进入镜像或 Git。
- 定期备份：`docker compose exec brain node scripts/backup.mjs --daily`（或由宿主计划任务触发），备份写到 `/data/backups`。
- 恢复前先停止写入者：

```powershell
docker compose stop brain caddy
docker compose run --rm brain node scripts/restore.mjs --file /data/backups/brain-YYYYMMDD-HHMMSS.db --yes
docker compose start brain caddy
```

`restore.mjs` 会校验备份命名、完整性与必需表，并自动把恢复前数据库保存到 `/data/backups/restore-rollbacks/`。

本机运行 `open-brain.cmd` / `npm run open` / `npm start` 时，如果已有本地数据库，启动 Core 前会自动调用 `backup.mjs --daily` 生成当日首份通过完整性/外键校验的快照，保留 `BACKUP_KEEP` 份（默认 7）；失败只告警不阻塞启动。设 `EB_DISABLE_AUTO_BACKUP=1` 可关闭。登录/捕获限流已持久化在 SQLite，Core 重启不会清零。

可读 JSON 迁移（与全量数据库快照不同）：

```powershell
docker compose stop brain caddy
docker compose run --rm brain node scripts/import.mjs --file /data/external-brain-export.json --db /data/imported-brain.db --yes
```

导入只接受空数据库，并在一个事务内校验表、列、外键与完整性；`app=external-brain` 且 `schemaVersion=1` 的导出才可导入。JSON 导出不含 Token、模型 Key、模型设置与 jobs；导入后需重新配置登录环境（口令/会话密钥）和模型。确认导入库无误后，再由运维把新文件切换为正式 `DATABASE_PATH`。

## 5. 说明

- 以上 Docker/Caddy 配置在仓库中提供，但当前开发环境没有实际运行 Docker 容器/证书签发演练；上线前请按第 3 节在目标 VPS 实测一次 HTTPS、重启持久化与恢复。
- 本机（非 Docker）已实测：生产 Core+Web 启动、真实 Edge E2E、`db:backup` 校验、运行中恢复拒绝、离线恢复与回滚副本验证、JSON 导出结构导入（见 `tests/restore.test.ts`、`tests/import.test.ts`）。
- 如替换 `SESSION_SECRET` 且未设置独立的 `MODEL_SETTINGS_SECRET`，网页保存的模型 API Key 将无法解密，需要重新填写；原始卡片和版本不受影响。
