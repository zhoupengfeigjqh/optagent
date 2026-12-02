# 契约：`bom_merge` 异步受理与单次交付

- 版本：2026-12-02（035）
- 适用服务：`bom-service-v2`（MCP streamable-http，工具名 `bom_merge`）
- 上游契约：仓库根 `异步MCP服务接入约定.md`（本文只规定本工具的差异，不重复 §1~§4.7 的通用规则）

## 1. 工具 schema（与现状一致）

`resultUrl` 保留在 `inputSchema.properties`，**不放进 `required`**；由运行环境注入并覆盖模型填写的任何值。模型可见参数不变：`master_path`、`children_zip_path`、`aliases`、`confirmed_columns`、`exclude`、`mapping_mode`、`language`。

## 2. 受理响应（同步、立即）

```json
{
  "job_id": "bom_1790328130074_4005b4b0",
  "status": "accepted",
  "message": "已受理，正在后台合并；完成后结果出现在后台记录里，无需重复提交。"
}
```

| 项 | 规定 |
|---|---|
| 时点 | 只做 `resultUrl` 校验与入队，**不下载、不解析、不写盘、不回写** |
| `job_id` | `bom_<毫秒>_<8位十六进制>`；用作回写文件名主干 |
| 拒绝 | 队列满或 `resultUrl` 非 HTTP(S) → **工具错误**（`isError`），文案可读；MUST NOT 返回 `accepted` 后静默丢弃 |
| 模型行为 | 复述 `job_id` 与「无需重复提交」；不得再调一次 |

## 3. 交付（异步、恰好一次）

### 3.1 有插入行 → xlsx

```
POST {resultUrl}&filename={job_id}_总BOM.xlsx&summary={结论}
Content-Type: application/octet-stream
<工作簿字节>
```

- 重名规则：同一 `resultUrl` 多次 POST 会落多条记录；本工具**只 POST 一次**，故恰好一条。
- 大小：超过 5 MiB 不 POST，转 §3.2 的失败交付。
- 成功判据：HTTP `200`/`202` 且响应含 `path`。

### 3.2 无插入行或失败 → json

```
POST {resultUrl}&filename={job_id}.json&summary={结论}
Content-Type: application/octet-stream
{"status":"success"|"failed","message":"…","counts":{"error":0,"warn":0}}
```

| 场景 | `status` |
|---|---|
| 无插入行、无错误、无待确认（`no_changes`） | `success` |
| 无插入行、有待确认或错误 | `failed` |
| 下载/解析/写盘/交付前异常 | `failed` |

### 3.3 `summary` 规则（界面标题的唯一来源）

- ≤ 200 字符，单行，**结论前置**。
- 有行且无待确认：`合并完成：{rows} 行，问题 {n} 条（错误 {e} / 警告 {w}）`
- 有行且有待确认：`部分完成：{rows} 行，{m} 列待确认，详见问题清单`
- 无行且有待确认：`失败 · {m} 列待确认，请核对问题清单后按确认结果重试`
- 无行且无待确认：`合并结束：没有需要插入的行`
- 异常：`失败 · {一行原因}`

### 3.4 回写失败

记一行 stderr：`bom.job.delivered job_id=… status_code=…`（或异常类型）。**不重试**。

## 4. 工作簿结构

| sheet | 内容 |
|---|---|
| 主表（原名） | 原格式 + 插入的合并行 |
| `问题清单` | 见下表；主表已有同名 sheet 时用 `问题清单 (2)` |

问题清单列：

| 列 | 取值 |
|---|---|
| 级别 | `错误` / `警告` / `提示`（由 `error` / `warning` / `notice` 映射） |
| 错误码 | `code` |
| 文件 | `file`（子 BOM 文件名） |
| 对象·编号 | `item`；无则 `source → target` |
| 位置 | `sheet` / `header_row` / `row` / `column` / `cell` 组合 |
| 说明 | `message` |
| 详情 | 其余字段的 JSON（截断 8000 字符） |

- 记录范围：`error` / `warning` / `notice`。`mapping` 级 `FIELD_MAPPING` 不写入。
- 无记录时仍写表头 + 一行「本次合并没有需要处理的问题」。
- 待确认项的详情 MUST 含 `source_location` / `target_candidates` / `related_source_columns` / `reason`。

## 5. 待确认（替代 `needs_review`）

| 情形 | 行为 |
|---|---|
| 非关键列决策为 review 且未在 `confirmed_columns` 中 | 该列留空，其余列照写；`问题清单` 记一条 `REVIEW_COLUMNS` |
| 关键列（物料编号/位置号）待确认 | 该子 BOM 本次不产行；**不记 error**、不影响其它子表 |
| 关键列缺失但无待确认 | 工具任务失败（真映射错误）→ 失败交付 |
| 用户确认后重调 | 带 `confirmed_columns` 完整重跑；本次无待确认 |

## 6. 并发与生命周期

- 单 worker 串行；队列容量默认 8（`BOM_JOB_QUEUE`）。
- 任务状态只在进程内；进程重启后未完成任务丢失，不恢复、不补记录（035 Q4）。
- 回写地址有效期 12h，任务耗时应远小于该值。

## 7. 平台侧约定（不属本服务改动）

- 一条记录 = 一次 POST；本工具不再产出第二条。
- 业务成败只体现在 `summary`（后台记录 meta 的 `status` 恒为 `done`）。
- `.xlsx` 条目点开走「打开 / 下载文件」→ 工作空间预览（多 sheet 可切换）。
