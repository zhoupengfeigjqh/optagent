# 契约：意图聚焦指代改写（运行期）

**版本**：1（2026-11-19）
**适用**：`agent-backend` 运行期；`admin-backend` / `admin-frontend` 仅涉及 §2 的开关字段与物化；`frontend` 不涉及。
**规格**：[../spec.md](../spec.md)　**数据模型**：[../data-model.md](../data-model.md)

---

## 1. 不变量（任何实现都 MUST 满足）

| # | 不变量 |
|---|---|
| C-1 | 改写结果 MUST NOT 进入会话历史、消息数组、`systemExtra` 的用户可见段落、SSE 事件、下一步动作卡片、记忆或摘要 |
| C-2 | 本轮用户消息的唯一事实源是 `StartRunOptions.userMessage`（术语替换确认后）；改写只按值传递，不回写 |
| C-3 | 关闭 / 跳过 / 未配置 / 无技能 / 无可聚焦技能轮次：零判定、零改写、零历史读取、零新增字段 |
| C-4 | 判定与改写共用意图聚焦阶段预算；任一失败只降级，不改变本轮回答 |
| C-5 | 每轮至多一次改写；不递归、不对改写结果再做指代判断 |
| C-6 | 术语替换只在 `intent_focus && term_normalize` 时执行，且只在 `POST /api/term-normalize` 一处判定 |

---

## 2. SOUL frontmatter 新增键

```yaml
---
soul_version: 1
intent_focus: true
input_rewrite: true      # 仅 intent_focus===true && input_rewrite===true 时写入
term_normalize: true     # 仅 intent_focus===true && term_normalize===true 时写入
---
```

| 项 | 口径 |
|---|---|
| 写入条件 | 两个开关皆为真；任一为假则**整键不出现**（部署零残留） |
| 读取 | 逐次读盘、不缓存；缺键 / 非布尔 → `false`（fail-closed） |
| 正文 | 两个键都不进 System Prompt，正文开 / 关逐字一致 |
| 与 007 / 019 | 互不影响；`next_action_hints` 仍只看 `intent_focus` |

**运行期读取函数**（`src/domain/soul.ts`）：

```ts
export function isInputRewriteEnabled(root, userId, agentName, logger?): boolean;
export function isTermNormalizeEnabled(root, userId, agentName, logger?): boolean;
```

两者与 `isIntentFocusEnabled` 同构：文件缺失 / 读取异常 / YAML 非法 / 键缺失或非布尔 → `false` + 告警。

---

## 3. 配置（`config.yaml` → `intent_focus`）

| 键 | 缺省 | 区间 / 校验 | 环境变量 |
|---|---|---|---|
| `rewrite_keywords` | 代码内置表 | 字符串数组；每条非空且 `≤20` 字符；`≤200` 条；按小写去重并保持配置顺序 | 无（只从配置文件） |
| `rewrite_timeout_ms` | `5000` | 整数 `300~10_000`，且 MUST `≤ timeout_ms` | 无（只从配置文件） |

`IntentFocusConfig` 新增 `rewriteKeywords: readonly string[]`、`rewriteTimeoutMs: number`；整块缺失语义不变（功能不可用）。

**唯一来源**：词表 MUST 只从 `config.yaml` 读取（该文件被 `.gitignore` 忽略，属于部署口径）；代码 MUST NOT 内置默认词表。
缺键与 `[]` 同为"不改写"，启动摘要打印条数（0 = 未配置），运行期留档 `no_keywords`。CI 的标注集回归使用
`tests/fixtures/rewrite-keywords.reference.json`（测试资产，不参与运行期）。

**写法**：YAML flow（`rewrite_keywords: ['上述', '上文']`，可跨行）与块（`- 上述` 逐条）等价，解析后同为字符串数组。
词条 MUST 加引号：不加引号时数字样式的词（如 `2026`）会被 YAML 解析成数字，进而在类型校验处拒绝启动；
含 `,` `[` `]` `{` `}` `:` `#` 的词条不引号会直接破坏结构。

**已下线**：`rewrite_threshold`（2026-11-29）。配置该键 MUST 拒绝启动，报错文案须指向 `rewrite_keywords`；
遗留的 `INTENT_FOCUS_REWRITE_THRESHOLD` 环境变量已无任何作用（进入 `unknownEnvKeys` 告警）。

---

## 4. 端口（domain 只依赖这两个接口）

```ts
/** 一次性文本生成（无工具、无历史副作用）。由 infra 实现，测试注入桩。 */
export interface RewriteLlm {
  complete(req: {
    systemPrompt: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    /** 本轮生效模型；缺省 = 服务默认模型 */
    model?: ModelSelection;
    timeoutMs: number;
    /** 本轮中止信号（用户停止 / 关机） */
    signal?: AbortSignal;
  }): Promise<string>;
}

/** 读该线程全部消息（复用 HistoryStore.readAll 的结构子集） */
export type ReadHistory = (
  userId: string,
  agentName: string,
  threadId: string,
) => ReadonlyArray<{ role: 'user' | 'assistant'; content: string; status?: 'completed' | 'failed' }>;
```

`IntentFocusRunnerDeps` 新增（全部可选；缺省 = 改写不可用，行为与改造前一致）：

```ts
isRewriteEnabled?: (userId: string, agentName: string) => boolean;
readHistory?: ReadHistory;
rewriteLlm?: RewriteLlm;
```

`IntentFocusInput` 新增：

```ts
/** 本轮生效模型（请求级覆盖优先） */
model?: ModelSelection;
/** 本轮中止信号 */
signal?: AbortSignal;
```

---

## 5. 指代判断（2026-11-29 起：本地关键词命中，**不发起任何请求**）

`LayaClient` 收到的问题集合中 MUST NOT 再出现 `need_rewrite`；本环节零网络调用、零超时、零降级分支。

| 项 | 口径 |
|---|---|
| 判定顺序 | 开关关闭 → 首轮判定 → 词表为空 → 关键词命中 → 预算 → 改写 |
| 首轮 | 凑不出完整问答轮（`pickRecentTurns` 为空）→ **不判也不改写**，`need_rewrite=null`、`reason=first_turn`；历史读失败同口径记 `history_failed` |
| 匹配窗口 | `prepareState(userInput).state`（尾部 200 字、句首对齐、`truncated` 标注）；窗口外的关键词 MUST NOT 触发 |
| 命中规则 | 中文按子串；纯 ASCII 关键词按词边界（`(?<![a-z0-9])kw(?![a-z0-9])`）且大小写不敏感；按配置顺序返回第一条命中 |
| 判真 | 命中即真（无分数、无阈值） |
| 返回值 | 命中的配置词（留档用），未命中 `null` |

---

## 6. 改写调用（`LlmProvider.streamChat`）

**请求**：

```ts
{
  systemPrompt:
    '你是输入改写助手。把用户给的“当前输入”改写成一段简洁、清晰、可独立理解的表述，' +
    '不要解释、不要加引号、不要输出多余内容，不超过 100 字。' +
    '改写结果可以是陈述句、指令或问句，不要强行改成问句。',
  messages: [{ role: 'user', content: '<见 §6 素材拼装：最近 2 轮 + 当前输入>' }],
  tools: [],
  thinking: false,
  signal: <AbortSignal：超时 ∪ 本轮中止>,
}
```

**素材拼装**（模板常量唯一落点：`rewrite-prompt.ts`）：

```text
【最近对话】
用户：<第 1 轮 user>
助手：<第 1 轮 assistant>
用户：<第 2 轮 user>
助手：<第 2 轮 assistant>

【当前输入】
<本轮输入>

请只输出改写后的文本。
```

| 规则 | 口径 |
|---|---|
| 轮数 | 0~2 组；无历史时整个【最近对话】段省略 |
| 顺序 | 时间正序；不足 2 组按实际 |
| 排除 | `status=failed`、空正文、附件路径、工具信息、思考内容、系统补充素材、聚焦提示、摘要 |
| 模型 | `input.model`（缺省默认模型）；不降级到其它模型 |
| 超时 | `min(rewriteTimeoutMs, deadline - now - 100)`；剩余 < 300ms 不发起（原因 `budget_exhausted`） |
| 输出 | 收集全部 `content_delta`；出现 `error` 事件即失败（`llm_failed`） |

---

## 7. 输出归一化与截断（纯函数）

```ts
normalizeRewrite(raw: string): { text: string; truncated: boolean }
```

算法顺序（MUST 按此顺序，便于测试逐项断言）：

1. `trim()`；
2. 若整段被 ``` 围栏包裹 → 去掉围栏行；
3. 若首行匹配 `^(改写|重写|输出)为?[：:]\s*` → 去前缀；
4. 剥离成对包裹引号（`"`、`“”`、`'`、`「」`）；
5. 取第一条非空行；
6. 按码点截断到 100：`Array.from(text).slice(0, 100).join('')`；`truncated = 码点数 > 100`；
7. 归一后为空串 → 调用方按 `empty_output` 失败处理。

**禁止**：把结果强制加问号 / 转问句；按字符 `slice` 截断（会切开代理对）。

---

## 8. 留档字段（`intent-focus.jsonl`）

字段定义见 [data-model.md §4](../data-model.md)。契约级要求：

| 要求 | 说明 |
|---|---|
| 新记录恒有 7 个新键 | 由 `buildRecordDraft` 统一补齐，调用方不必关心早退分支 |
| 未判定 ≠ 判定为否 | `need_rewrite = null`（开关关 / 首轮 / 无技能）；`false` = 词表未命中；失败时 `rewrite_reason` 非空 |
| 字段构成（2026-11-29） | `need_rewrite` / `rewrite_keyword` / `rewrite_query` / `rewrite_truncated` / `rewrite_ms` / `rewrite_history_turns` / `rewrite_reason`；`rewrite_score` 已删除，存量行保留旧键 |
| 不改既有键 | `input` / `input_truncated` / `disposition` / `skills` / `behaviors` / `prompt` 语义不变 |
| 不迁移存量 | 旧行缺键按缺省理解；写入滚动上限不变 |
| 无读取方 | 记录 MUST NOT 进入任何上下文组装路径 |

---

## 9. 结构化日志

| 事件 | 级别 | 字段 | 触发 |
|---|---|---|---|
| `intent-focus.rewrite.done` | info | `thread_id`、`agent_name`、`need_rewrite`、`keyword`、`history_turns`、`rewrite_chars`、`rewrite_truncated`、`rewrite_ms` | 判定结束（命中并完成改写 / 未命中） |
| `intent-focus.rewrite.degraded` | warn（`alert: true`） | `stage`（`history` / `rewrite`）、`reason`、`detail`、`thread_id`、`agent_name` | 历史不可读、改写失败、未变化 |
| `intent-focus.rewrite.skipped` | info | `reason`（`switch_off` / `first_turn` / `history_failed` / `no_keywords` / `budget_exhausted`） | 未进入判定，或预算不足 |

**禁止**记录用户原文、改写全文（只记长度）。`keyword` 是配置项原文，可记录（用于定位是哪条词触发的）。

---

## 10. 降级矩阵

| 情形 | `need_rewrite` | 改写 | 聚焦素材 | 用户可见影响 |
|---|---|---|---|---|
| 意图聚焦关闭 | `null` | 不执行 | — | 无（不聚焦） |
| 跳过 / 未配置 | `null` | 不执行 | — | 无 |
| 无技能 / 无可聚焦技能 | `null` | 不执行 | — | 无 |
| 输入重写关闭 | `null` | 不执行 | 原文（200 字） | 无 |
| 首轮（无完整问答轮） | `null` | 不执行 | 原文 | 无 |
| 历史不可读 | `null` | 不执行 | 原文 | 无 |
| 词表为空 | `false` | 不执行 | 原文 | 无 |
| 关键词未命中 | `false` | 不执行 | 原文 | 无 |
| 改写失败 / 超时 / 非 JSON 流 | `true` | 空（`llm_failed`） | 原文 | 无 |
| 改写归一后为空 | `true` | 空（`empty_output`） | 原文 | 无 |
| 改写结果与原话相同 | `true` | 空（`no_change`） | 原文 | 无 |
| 改写超 100 字 | `true` | 截断后 | 改写 | 无 |
| 剩余预算 < 300ms | `true` | 空（`budget_exhausted`） | 原文 | 无 |
| 改写成功 | `true` | 有意义文本 | 改写 | 无（仅聚焦结果可能更准） |

**任何一行都 MUST NOT**：改变本轮回答、改变 SSE 事件序列、产生错误提示。

---

## 11. 顺序保证（可测）

| # | 保证 | 测试方式 |
|---|---|---|
| O-1 | 术语替换在发送前完成，运行期不读术语表 | 断言 `loadTermTable` 在 chat 链路中零调用 |
| O-2 | 判定与改写在技能评分之前 | 记录 `seq` 内的字段与桩调用顺序 |
| O-3 | 无技能 / 无可聚焦技能短路先于判定 | 桩调用计数 = 0 |
| O-4 | 判定素材与改写素材均为"替换确认后文本" | 输入含替换说法，断言桩收到的 `state` / 素材含替换值 |
| O-6 | 首轮判定先于关键词匹配（无历史时零改写、零匹配副作用） | 首轮桩用例：改写调用 0、`reason='first_turn'` |
| O-5 | 改写只影响评分与提示内容，不影响 user 消息 | 集成断言历史行与请求体逐字一致 |

---

## 12. 测试矩阵（最小必测集）

| 用例 | 期望 |
|---|---|
| 三开关全开 + 命中关键词 + 有历史 | 0 次 Laya 判定、1 次改写、评分 state = 改写；`rewrite_keyword` 记录命中词 |
| 三开关全开 + 无关键词 | 0 次判定、0 次改写；评分 state = 原文；`reason='no_keyword'` |
| 输入重写关闭 | 0 判定、0 改写、0 读历史 |
| 首轮（新建会话第一条消息） | 命中关键词也不改写；`need_rewrite=null`、`reason='first_turn'` |
| 术语替换关闭 | 不读术语表、无弹窗；判定 / 改写照常（基于原文） |
| 无技能 / 无可聚焦技能 | 0 判定、0 改写；记录 `need_rewrite=null` |
| 词表配成 `[]` | 不改写；`reason='no_keywords'` |
| 改写超时 / `error` 事件 | 回退原文；记录 `llm_failed` |
| 改写返回空白 / 只有引号 | `empty_output`；回退原文 |
| 改写结果与原话相同 | `no_change`；回退原文 |
| 改写结果带上下文里的单号 / 长数字 | 正常采用（2026-11-29 起无 `drift` 守卫） |
| 改写返回 120 字 | 截到 100；`rewrite_truncated=true`；仍只用于评分 |
| 改写返回陈述句 | 正常采用（不因非问句失败） |
| 历史含失败轮 / 附件轮 / 工具记录 | 过滤正确；素材只含正文；最多 2 组 |
| 标注集回归（`tests/fixtures/rewrite-labeled-set.json`） | 准确率 ≥90%、误判率 ≤10%、召回 ≥85% |
| 预算不足（总预算耗尽） | 不发起改写；`budget_exhausted`；阶段在预算内结束 |
| 重新生成 | 新一轮独立判定 / 改写 / 留档 |
| 记录写入失败 | 回答与聚焦正常；仅告警 |
