# Security

外置大脑保存的是个人原文、元数据、API Token 和可选的模型 API Key，请把 **数据文件、环境变量、Token 和 Key** 当作私密信息。

## 不要提交到仓库

- `.env` / `.env.local` 或任何包含真实密钥的文件
- `data/` 数据库、`*.db`、SQLite WAL/SHM、备份
- API Token（`eb_...`）、模型 API Key、会话 Cookie、Cookie 签名密钥
- `test-results/` 或其他带真实原文、Token、Key、截图的本地产物

`.gitignore` 已覆盖这些路径；提交前仍建议运行 `git status --short` 和 `git diff --cached` 复核。

## 报告安全问题

请不要在公开 issue 中粘贴漏洞细节、数据库内容或任何 Token/Key。优先使用 GitHub 仓库的 **Security → Report a vulnerability / Security Advisories** 私密报告渠道，或在公开仓库前先与仓库维护者私下联系。

如果怀疑 API Token 或模型 API Key 已泄露：

1. 在 Web“更多 → API 访问”撤销对应 Token，需要时重新生成。
2. 在 Web“更多 → 模型设置”清除并替换模型 Key，或更换环境变量中的 Key。
3. 若 `SESSION_SECRET` 或 `MODEL_SETTINGS_SECRET` 泄露，请同时更换并重新填写模型 Key；旧会话和由旧密钥保护的加密值会失效。
4. 检查 `data/` 与备份文件的访问权限；不要把数据库文件附在 issue 中。

## 部署提示

- Core 默认只监听 `127.0.0.1:4100`；仅通过受 HTTPS 保护的 Web 入口对外提供服务。
- 生产环境必须设置 `BRAIN_PASSCODE_HASH`（或 `BRAIN_PASSCODE`）与足够长的随机 `SESSION_SECRET`；建议单独设置稳定的 `MODEL_SETTINGS_SECRET`。
- 定期运行 `npm run db:backup`，并将备份与项目源码分开保存。
