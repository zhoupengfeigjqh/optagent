# 契约：管理端 SOUL 字段 `intent_focus_mode`

**Feature**: 039-intent-focus-llm-mode | **Date**: 2026-12-22

本契约描述数字人设计态 SOUL 配置新增的「意图聚焦模式」字段在设计读写 API、前端类型/视图、保存校验、读取归一、复制语义与部署物化中的行为。不新增管理 API 端点，不新增错误码。

## 1. 字段定义

| 项目 | 值 |
|---|---|
| 路径 | `soul.intent_focus_mode` |
| 类型 | `'non_llm' \| 'llm'` |
| 缺省 | `'non_llm'` |
| 含义 | `non_llm` = 非 LLM 聚焦（当前 Laya 模式）；`llm` = LLM 聚焦模式 |
| 生效范围 | 仅在 `soul.intent_focus === true` 时对运行期有意义；关闭时设计态保留值 |
| 界面文案 | 非 LLM 聚焦 / LLM 聚焦 |
| 界面位置 | 数字人管理平台 → 数字人设计页 → SOUL 设置 → 意图聚焦配置区 |

> 命名与 SOUL frontmatter、运行端 `SoulMeta`、日志字段与 `intent-focus.jsonl` 顶层字段保持完全一致（宪章原则七·语义统一）。

## 2. 设计读写 API 契约

沿用既有端点，无新增端点：

- `GET /api/admin/agents/:name`：响应 `soul` 恒包含 `intent_focus_mode`；存量/手改文档缺失或非法时按 `'non_llm'` 返回（读取期归一）。
- `POST /api/admin/agents`：请求 `soul` 可省略 `intent_focus_mode`（按 `'non_llm'` 保存）；提供时必须为合法枚举。
- `PUT /api/admin/agents/:name`：请求 `soul` 可省略（缺省 `'non_llm'`）；提供时必须为合法枚举；保存合并规则与既有 SOUL 字段一致（整份 `soul` 替换语义）。
- `POST /api/admin/agents/:name/copy`（或既有复制实现路径）：复制出的新设计保留 `intent_focus_mode`。
- 既有 `revision` 乐观锁、409 语义、统一错误信封 `{ error: { code, message, details? } }` 不变。

### 2.1 请求/响应示例

`GET /api/admin/agents/procurement-helper` 响应片段：

```json
{
  "name": "procurement-helper",
  "soul": {
    "intent_focus": true,
    "intent_focus_depth": 0,
    "intent_focus_mode": "llm",
    "input_rewrite": false,
    "term_normalize": false,
    "task_planning": false,
    "next_action_hints": false
  }
}
```

`PUT /api/admin/agents/procurement-helper` 请求片段：

```json
{
  "revision": 12,
  "soul": {
    "intent_focus": true,
    "intent_focus_depth": 0,
    "intent_focus_mode": "llm",
    "input_rewrite": false,
    "term_normalize": false,
    "task_planning": false,
    "next_action_hints": false
  }
}
```

### 2.2 校验规则（保存期，拒绝式）

| 输入 | 行为 |
|---|---|
| 字段缺失 | 接受，保存为 `'non_llm'` |
| `'non_llm'` \| `'llm'` | 接受 |
| `null` / 字符串非枚举（如 `'LLM'`、`''`）/ 数字 / 布尔 / 对象 / 数组 | 拒绝，返回现有校验错误（`VALIDATION_FAILED`），不落盘、不隐式转换 |

不新增错误码；管理端读取旧文档时的非枚举值仅在读取归一阶段收敛为 `'non_llm'`，不改写磁盘上的旧文档。

## 3. 部署物化契约（`SOUL.md` frontmatter）

由 `admin-backend/src/domain/config-center/soul-design.ts` 的 `renderSoulMd` 生成，部署仍通过既有 `OptAgentWriter` 整目录原子替换落盘。

| `intent_focus` | `intent_focus_mode`（归一后） | frontmatter 行为 |
|---|---|---|
| `false` / 缺省 | 任意 | 不写 `intent_focus`、不写 `intent_focus_mode`（关闭意图聚焦不物化） |
| `true` | `'non_llm'` / 缺省 / 非法归一 | 写 `intent_focus: true`；**不写** `intent_focus_mode` 键（存量产物字节不变） |
| `true` | `'llm'` | 写 `intent_focus: true` 与 `intent_focus_mode: llm` |

产物示例（开启意图聚焦且选择 LLM）：

```markdown
---
name: 采购助手
intent_focus: true
intent_focus_mode: llm
---
```

管理端编辑数字人时，deploy 任务队列既有并发控制与整目录替换语义不变；模式变更随数字人部署发布生效。

## 4. 前端契约（`admin-frontend`）

| 项目 | 要求 |
|---|---|
| 类型 | `SoulDesign` 增加 `intent_focus_mode: IntentFocusMode`（与既有布尔字段一样为必填响应字段）；`api/soul.ts` 导出/复用选项常量 |
| 默认草稿 | `constants/agent-design.ts` 的 `emptySoulDesign` 默认 `intent_focus_mode: 'non_llm'`；选项 `INTENT_FOCUS_MODE_OPTIONS = [{ value:'non_llm', label:'非 LLM 聚焦' }, { value:'llm', label:'LLM 聚焦' }]` |
| 复制 | `useAgentDesign.ts` 的 `cloneSoul(soul)` 显式复制 `intent_focus_mode`（不得漏字段或共享引用） |
| 控件 | `components/agents/SoulEditor.vue` 在「意图聚焦」配置组内新增单选（原生 `<input type="radio">` + `fieldset/legend` 或 `role="radiogroup"`）；标签「意图聚焦模式」 |
| 禁用 | `disabled = soul.intent_focus !== true`；置灰但保留已选值，不清空；重新开启后恢复可编辑且保持原值 |
| 说明 | 配置区说明文案更新（原有“本区四项”改为五类开关）；新增模式说明：“LLM 聚焦仅聚焦本体技能（非本体技能不参与），不触发意图澄清；仅选择直接相关的技能/概念，结果为空时本轮不追加聚焦提示。” |
| 无障碍 | 单选组可 Tab 触达、方向键/空格切换；焦点可见；禁用 controls 用原生 `disabled`；说明用 `aria-describedby` 关联；不以颜色作为唯一状态表达 |
| 提交 | 保存/更新 payload 原样包含 `intent_focus_mode`；脏检查自然纳入 |
| 兼容 | 加载响应缺该字段（异常旧数据）时前端回退 `non_llm`；不改聊天前台 `agent-frontend` |
| 不新增 | 不新增管理 API、不新增校验错误码、不改部署接口 |

## 5. 契约同步与测试锚点

| 位置 | 内容 |
|---|---|
| `specs/001-digital-human-platform/contracts/admin-api.md` | SOUL 字段表新增 `intent_focus_mode` 及校验/物化说明 |
| `specs/001-digital-human-platform/data-model.md` | 设计态 `AgentDesign.soul` 字段与物化规则 |
| `admin-backend/src/domain/config-center/soul-design.ts` / `soul-fields.ts` | 字段类型、默认值、校验、`renderSoulMd` |
| `admin-backend/src/domain/config-center/agent-design.ts` | `withSoulDefaults` 读取归一 |
| `admin-frontend/src/api/soul.ts` / `constants/agent-design.ts` / `composables/useAgentDesign.ts` / `components/agents/SoulEditor.vue` | 类型、默认、复制、控件 |
| 测试 | `admin-backend/tests/unit/soul-design.spec.ts`、`agent-design.spec.ts`、`materialize.spec.ts`、`tests/integration/agents.spec.ts`；`admin-frontend` 的 `SoulEditor.spec.ts`、`useAgentDesign.spec.ts`、`AgentDesigner.spec.ts` |

## 6. 错误与兼容矩阵

| 场景 | 期望 |
|---|---|
| 保存 `intent_focus_mode: "LLM"` | 400 `VALIDATION_FAILED`（错误信封与既有字段一致） |
| 保存旧客户端不传该字段 | 200，保存为 `non_llm`（新客户端回显 `non_llm`） |
| 读取无该字段的旧设计 JSON | 200，响应含 `intent_focus_mode: "non_llm"`；磁盘文件不改写 |
| 读取非法值的旧设计 JSON | 200，响应归 `non_llm`；后续保存时按新规则校验 |
| 关闭意图聚焦但选择 `llm` | 200，设计态保留 `llm`；部署产物不写 `intent_focus_mode` 键 |
| 开启意图聚焦且选择 `llm` 部署 | SOUL.md frontmatter 含 `intent_focus_mode: llm` |
| 开启意图聚焦但选择 `non_llm` 部署 | 不写 `intent_focus_mode` 键（与改造前产物一致） |
| 复制数字人 | 新设计 `soul.intent_focus_mode` 与原数字人一致 |
