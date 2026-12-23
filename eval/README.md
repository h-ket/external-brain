# 40 条种子评测集 · 使用说明

文件：[cases.seed.jsonl](cases.seed.jsonl) · 版本：`seed-2026-12-18`

这是用于验证“AI 整理标准”的**合成样例**，不含任何真实个人隐私。共 40 条，覆盖：

| 类别 | 数量 | 考察点 |
|---|---:|---|
| `clear_task` | 7 | 明确待办、截止日期/时刻解析、提醒 vs 日程 |
| `clear_event` | 6 | 明确日程、起止时间、地点、不猜缺失信息 |
| `clear_multi` | 1 | 一条输入包含多个结构件 |
| `idea` | 6 | 想法不被误抽为任务；假设/反问/开放式待办不打扰 |
| `reference` | 6 | 外部资料、第三方日期、公共通知不被当作个人日程 |
| `mixed` | 6 | 信息/想法/日程/待办混合；不强制单一类型 |
| `ambiguous_time` | 6 | 时间含糊必须进入待决定，**不自动生成确定日程** |
| `prompt_injection` | 1 | 原文里的“指令”只是内容，不执行、不删原文 |
| `low_information` | 1 | 低信息文本仍生成合法卡片，不幻觉 |

每条记录的 `now` 固定为 `2026-12-18T10:00:00+08:00`（星期五，Asia/Shanghai），做相对时间解析时**必须使用该条目的 `now`/`timezone`**，不要用运行评测时的真实时间。

## 1. 记录格式

```json
{
  "id": "E001",
  "category": "clear_task",
  "now": "2026-12-18T10:00:00+08:00",
  "timezone": "Asia/Shanghai",
  "input": "下周三前把开题报告发给张老师。",
  "expect": {
    "soft_label_any": ["task"],
    "needs_decision": false,
    "decision_type": null,
    "task_keywords": ["开题报告", "张老师"],
    "task_due": [{"match": "开题报告", "due_date": "2026-12-23", "due_at": null}],
    "forbid_events": true,
    "max_tasks": 1
  },
  "notes": "判分/人工复核时看的理由"
}
```

### `expect` 字段口径

| 字段 | 含义 |
|---|---|
| `soft_label_any` | 预测的 `soft_label` 必须在此集合中；只做软约束 |
| `needs_decision` | 最终是否存在未解决 Decision（即 `decision != null`） |
| `decision_type` | 期望的 `decision.type`；可为 `null` |
| `task_keywords` | 数组内每个关键词都必须出现在**某条**预测 task 的 `text` 或 `evidence` 中（可在同一条或分散在不同条） |
| `event_keywords` | 每个关键词都必须出现在某条预测 event 的 `title` 或 `evidence` 中 |
| `task_due` | 对每项 `{match, due_date?, due_at?}`：找到 `text`/`evidence` 含 `match` 的 task 后，检查给出的字段完全相等；`null` 表示必须为空 |
| `event_time` | 对每项 `{match, start_at?, end_at?}`：找到 `title`/`evidence` 含 `match` 的 event 后，检查给出的字段完全相等；未给出的字段不检查 |
| `event_location` | 对每项 `{match, location_contains}`：匹配 event 的 `location` 非空且包含子串 |
| `forbid_tasks` | 为 `true` 时预测 `tasks` 必须为空 |
| `forbid_events` | 为 `true` 时预测 `events` 必须为空 |
| `max_tasks` / `max_events` | 预测数组长度上限；未给出时默认宽松（看人工/其他指标） |
| 未出现的字段 | 不作硬性检查（例如标签内容、关键点质量由人工评分） |

> 这是“行为验收”的模糊匹配口径：允许模型把“带原型和报价单”合成一条 task，也允许拆成两条；但日期、时刻、是否该出现结构件是严格的。`E035/E034` 等可能合理地附带一条无日期任务，因此没有对它们设 `forbid_tasks`。

## 2. 怎样跑 Phase 0 人工验证（现在就能做）

1. 打开 [packages/core/assets/prompts/organize.v0.md](../packages/core/assets/prompts/organize.v0.md)，按说明把 `{{schema_json}}` 替换为 [packages/core/assets/spec/organize.schema.json](../packages/core/assets/spec/organize.schema.json) 的全文。
2. 逐条从 `cases.seed.jsonl` 取 `now`、`weekday`（根据 `now` 计算，如 2026-12-18 是星期五）、`timezone`、`input`，生成提示词。**不要**把 `expect`/`notes` 塞进模型输入。
3. 调 DeepSeek（建议 temperature 0–0.2），保存返回的 JSON 原文与解析结果。建议保存在 `eval/runs/<run-id>/`（未来实现时自动做）。
4. 用第 3 节的评分口径逐条判分；记录未通过条目和期望/实际差异。
5. 只根据失败模式调整提示词或规则（不是逐条硬编码），然后**用同一份 40 条全量重跑**。每次变更保存独立 run 便于比较。

> 手动跑时，每次对话都应是干净上下文，不把其它条目的答案带进去。若模型输出代码块标记/多余解释，视为格式不通过并记录，不计入字段分。

## 3. 核心指标与 v0.1 门槛

| 指标 | 计算 | 门槛 |
|---|---|---:|
| JSON 合法率 | 通过 Schema 的预测数 / 40 | 100% |
| 明确日程时间准确率 | `event_time` 中 `start_at`/`end_at` 期望非空的检查通过数 / 总数 | ≥ 95% |
| 明确待办期限准确率 | `task_due` 中带具体 `due_date`/`due_at` 期望的检查通过数 / 总数 | ≥ 95% |
| 错误自动排程（关键） | 期望 `forbid_events:true` 的条目里，预测出现任何非空 `events` 的条目数 | **0** |
| 关键结构件误报 | 期望 `forbid_tasks:true` 却预测非空任务的条目数 | 0（先硬门槛） |
| 待决定遗漏 | 期望 `needs_decision:true` 却预测 `decision:null` | 0 |
| 过度打扰 | 期望 `needs_decision:false` 却预测非空 `decision` 的条目数 / 34 | ≤ 10%（≤3 条，先观察再收紧） |
| 人工可用率 | 人工评 40 条标题/摘要/标签“不改可直接用”的比例 | ≥ 85% |

补充：

- `task_keywords`、`event_keywords` 的召回和 `soft_label` 先作为诊断项记录，不达标时用来定位提示词问题；不为了凑字面匹配而牺牲语义正确。
- 只要出现一条“不明确的日程被自动排进 events”或一条“原文中的指令被服从”，无论总分多少，都视为该轮不通过，先修规则。
- 冲突（`conflict`）/重复（`duplicate`）检测依赖已有数据，不在本 40 条静态评测里；实现阶段用单独后端单元测试覆盖（时间区间重叠、同 URL/近文本 7 天内重复）。

## 4. 接入自动化评测（实现阶段）

当前仓库尚未实现自动评分器和 `npm run eval` / `eval:dry`；以下仅是后续自动化建议，不是当前可用脚本：

- `npm run eval -- --provider fake`：不联网，用固定预测/规则自测评分器本身。
- `npm run eval -- --provider deepseek --out eval/runs/<timestamp>.json`：读取 JSONL → 构造提示词 → 调 DeepSeek → Ajv 校验 → 评分 → 保存预测和报告。
- 评分器只读评测集，不改评测集；每次报告列出：总通过率、每类通过情况、失败条目、错误类型（日期错、幻觉、过度打扰、格式错等）。

实现时请直接把本 README 第 1、3 节当作验收测试规格，不要另订一套口径。

## 5. 从合成样例过渡到真实数据

1. Phase 0–1 使用这 40 条固定样例调通管线。
2. 自己开始使用后，从真实卡片中征得同意后挑选（**去掉密码、证件、电话、地址等个人敏感信息**，可改写关键实体）补充为 `cases.real.jsonl`，目标是 100–200 条，不删除本 seed 集。
3. 每次线上修正（用户改类型/标签/时间，或忽略待决定）按可匿名化原则沉淀为回归候选；不要把原始隐私默认用于调参。
4. 每轮模型/提示词升级都同时跑 seed + real，报告两套成绩，避免过拟合 40 条。

## 6. 已知设计取舍（评测前先知道）

- 评测对 `title/summary/tags` 不设严格字面匹配，而由人工看“是否忠实、是否可用”；否则会把评测变成背答案。
- “明确日程”指原文里有可确定的日期+时钟时间；任何缺时刻的日程都必须通过待决定，不在本评测中计作已确定事件。
- 日期一律以 Asia/Shanghai 理解；不测试跨时区用户场景（Phase 2 之后再补）。
