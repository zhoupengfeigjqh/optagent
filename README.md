# OptAgent 智能体平台

面向真实业务的**数字人（Agent）平台**。管理员在管理后台把「模型 · 灵魂 · 技能 · 本体 · MCP 工具 · 文件场景」
装配成一个数字人，部署到运行端；使用者在对话工作台里用自然语言驱动它完成排产、BOM 校验合并、表格识别等实际动作。

| 能力 | 说明 |
|---|---|
| 设计态与运行态分离 | 控制面（管理端）只存配置，运行面（运行端）只跑对话；配置单向下发，运行端不反写 |
| 工具编排 | 平台登记的 MCP 服务按数字人粒度挂载，工具名 `{服务}__{工具}`，支持入参铸链、结果回写、白名单、人工确认 |
| 可感知降级 | MCP 断线退避重连、模型失败归类成可读错误码、意图聚焦超时静默跳过——原始错误一律进结构化日志 |
| 数据隔离 | 会话与文件空间都是**数字人级**（`user-data/{数字人}/`），同一用户的多个数字人互不可见 |

**入口**

| 角色 | 本地 | 生产 |
|---|---|---|
| 使用者 | http://localhost:5173 | `http://<宿主 IP>:82/` |
| 管理员 | http://localhost:5174/admin/ | `http://<宿主 IP>:82/admin/` |
| 新用户注册 | http://localhost:5173/register?link=… | `http://<宿主 IP>:82/register?link=…` |

> **部署边界**：账号体系是"专属链接注册 + Cookie 会话"，没有 SSO、没有公网加固（无 HTTPS 终结、无限流）。
> 只应部署在**可信内网**，不要直接暴露公网。

---

## 30 秒速览

| 我想…… | 去哪 |
|---|---|
| 本机跑起来看一眼 | [§4 快速开始](#4-快速开始本地10-分钟)（约 10 分钟） |
| 装到服务器上长期用 | [§6 部署（Docker）](#6-部署docker生产)（8 步） |
| 搞清"数字人 = 什么" | [§1.2 三种状态](#12-三种状态设计态--部署--运行态) 与 [§2.3 装配关系](#23-数字人到底由什么组成) |
| 接入自己的工具服务 | [§7 MCP 接入规范](#7-mcp-接入规范) |
| 排查"工具灰了 / 回写超时" | [§7.7 故障对照](#77-故障对照) |
| 改配置却担心改错文件 | [§5 配置说明](#5-配置说明) |

---

## 1. 产品与概念

### 1.1 定位

多数"Agent 平台"停留在提示词编排。本平台解决的是**业务工具真正跑起来**的那一段：文件怎么从用户磁盘送到不在同一台机器上的工具服务、
长耗时计算怎么把结果送回对话、写操作怎么让人确认、工具挂了怎么让用户看懂。因此平台有三条硬约束：

1. **配置单向流**：设计态是唯一权威源，部署是覆盖式下发，运行端不得反写。
2. **工具不共享用户磁盘**：只接受 `http(s)` 签名直链，平台负责把相对路径铸成带票据的 URL。
3. **失败必须可解释**：降级一律留档并给可读错误码，不静默吞错。

### 1.2 三种状态：设计态 → 部署 → 运行态

```text
管理后台（设计态）
  admin-backend/.platform-data/            ← 数字人 / MCP 服务 / 技能 / 本体 / 用户，唯一权威源
            │
            │  部署（整体覆盖：临时目录写入 → 原子换入 → 失败回滚）
            ▼
运行端用户目录（运行态）
  agent-backend/.opt-agent/users/{uid}/agents/{数字人}/
            │
            │  对话产生
            ▼
  agent-backend/.opt-agent/users/{uid}/user-data/{数字人}/   ← 会话与文件，部署不动
```

- **部署单位是「账户」**：在「用户管理」里对某个账户点「部署」，把该账户被授权的数字人一次性下发。
- **覆盖范围仅限数字人配置目录**；`user-data/` 下的文件与二级目录一律保留，不因部署或场景收缩被清理。
- **MUST NOT 手工编辑**运行端的 `MCP.json` / `TOOL.json` / `SOUL.md` / `scenario.json`——它们是部署产物，下次部署即被覆盖。

### 1.3 术语

| 术语 | 含义 |
|---|---|
| 数字人（Agent） | 一个可对话的业务助手，由模型、灵魂、技能、本体、MCP 服务、内置工具、文件场景七项装配而成 |
| 灵魂（SOUL） | 人格与规则（`SOUL.md`），frontmatter 里有各能力的开关 |
| 技能（SKILL） | 一段可复用的作业指导（`SKILL.md`），可来自技能库或本体市场 |
| 本体（Ontology） | 场景化的对象/行为/函数定义（`ontology.yaml` + `securities.yaml`），约束工具入参与数据口径 |
| MCP 服务 | 按 Model Context Protocol 暴露工具的外部服务（HTTP / stdio），平台登记后按数字人挂载 |
| 内置工具 | 运行端自带工具（读写文件、检索、TODO 等），按数字人开关 |
| 文件空间 | `数据准备`（Agent 只读，二级目录由场景配置决定）与 `临时空间`（可读写，产出强制 `{thread_id}_` 前缀） |
| HITL | Human-in-the-loop：写操作执行前挂起，按入参 schema 递归生成确认表单 |
| revision | 设计态版本号，部署/撤回带乐观锁，防止用旧快照覆盖新配置 |

### 1.4 账号与权限

三层，互相独立但共用一套 Cookie 签名密钥（`AUTH_SECRET`，两侧必须同值）——该密钥只在**仓库根 `.env`** 存一份：

| 层 | 机制 |
|---|---|
| 管理员 | 账号存于账号域（`file` 驱动在 `.platform-data/accounts/`，`mysql` 驱动在账号库）；`role=admin` 才能调管理接口，否则 `403 ADM_FORBIDDEN` |
| 使用者 | **不开放自助注册**，只能凭管理员在「数字人设计」里生成的**专属注册链接**注册（链接绑定该数字人，注册即授权） |
| 运行端 | 读同一 Cookie 验签 → 调 `/api/admin/auth/session/valid` 做**单会话内省**（1.5s 缓存）；内省不可达时降级放行并在日志留痕 |

- 登录后下发 HttpOnly Cookie，默认 7 天（`AUTH_TOKEN_TTL_SECONDS`）。
- **单会话**：同账号后登录会顶掉先登录；被顶掉的请求立即 `401`（不等刷新）。
- 未配置 `AUTH_SECRET` 时运行端回退 legacy 单用户 `admin`（仅用于老环境兼容，生产必须配）。

---

## 2. 功能结构

> **功能架构图**：按"功能域 → 子功能"分解。A / B 是人机交互面，C 是引擎内部流程，D 是三域共用的底座。
> 三者在同一层是因为它们都是**功能集合**（同质）；运行期才出现的"执行体 / 知识约束 / 决策辅助"不再单独成层，
> 而是 C 域内部的职责划分。图中只保留关键依赖，细节见下方表格。

```mermaid
flowchart TB
  subgraph F1["A · 使用者功能域"]
    A1["A1 对话交互"]
    A2["A2 过程可见"]
    A3["A3 人工确认"]
    A4["A4 输入增强"]
    A5["A5 文件空间"]
    A6["A6 会话管理"]
  end

  subgraph F2["B · 设计与治理功能域"]
    B1["B1 数字人装配"]
    B2["B2 工具服务登记"]
    B3["B3 知识与本体管理"]
    B4["B4 用户与授权"]
    B5["B5 部署与版本"]
  end

  subgraph F3["C · 运行功能域（引擎）"]
    C1["C1 上下文组装"]
    C2["C2 决策辅助"]
    C3["C3 工具编排"]
    C4["C4 约束执行"]
    C5["C5 执行适配"]
    C6["C6 运行支撑"]
  end

  subgraph F4["D · 平台底座（三域共用）"]
    D1["D1 身份与鉴权"]
    D2["D2 配置与下发"]
    D3["D3 数据存储"]
    D4["D4 可观测性"]
  end

  A1 -->|"发起一轮对话"| C1
  B5 -.->|"下发配置副本"| C1
  C1 --> C2 --> C3 --> C4 --> C5
  C3 -.->|"用量与日志"| C6
```

| 功能域 | 职责 | 明细 |
|---|---|---|
| **A 使用者** | 一轮对话从输入到看到结果的全过程 | [§2.1](#21-使用侧对话工作台) |
| **B 设计与管理** | 把能力装配成数字人，授权给账户并下发 | [§2.2](#22-管理侧五个功能区) |
| **C 运行** | 组装上下文、决策、编排工具、执行约束、适配执行、运行支撑 | 下表 |
| **D 平台底座** | 被三个域共同依赖的横切能力 | 下表 |

**C 运行功能域明细**

| 编号 | 子功能 | 内容 |
|---|---|---|
| C1 | 上下文组装 | 装配人格、已装技能、本体事实，必要时追加决策提示，形成本轮系统提示 |
| C2 | 决策辅助 | 意图聚焦（召回技能与本体能力）、任务分解（拆步并绑定可用能力）、输入改写、下一步动作提示 |
| C3 | 工具编排 | 按部署副本装配工具表、能力裸名 → 工具名映射、文件入参铸签名直链、结果回写定位 |
| C4 | 约束执行 | 数据权限 → 规则裁决（前置/后置）→ 人工确认，任一不通过即拒绝并给出可操作说明 |
| C5 | 执行适配 | 把"进程内工具"与"远程工具"收敛成同一套调用契约，上层不感知差异 |
| C6 | 运行支撑 | 会话与实例池（容量、空闲回收）、Token 用量、结构化日志与降级留痕 |

**D 平台底座明细**

| 编号 | 子功能 | 内容 |
|---|---|---|
| D1 | 身份与鉴权 | 管理员 / 使用者 / 运行端三层身份，Cookie 会话、单会话约束、接口级路由守卫 |
| D2 | 配置与下发 | 设计态的读写与版本推进；按账户整体覆盖下发，原子换入、失败回滚 |
| D3 | 数据存储 | 设计态数据、运行态数据（含用户文件）、账号域三块，互不越界 |
| D4 | 可观测性 | 结构化日志、用量统计、降级与故障留痕，原始错误不外泄给使用者 |

**五类能力的来源与落点**（容易被当成"同一种东西"，实际权威源、落点、消费方式都不同）

| 能力 | 权威源（设计态） | 部署落点 | 运行端怎么用 | 关闭或失效的后果 |
|---|---|---|---|---|
| **内置工具** | 数字人「工具」开关 | `TOOL.json` | 进程内直接执行：读/写文件、列目录、文件与技能检索、计算器 | 不挂载，模型看不到该工具 |
| **MCP 工具** | 「MCP 服务」登记 + 白名单 + 铸链 + 确认策略 | `MCP.json` | MCP 客户端装配为 `{服务}__{工具}`，入参铸签名直链、结果回写 | 断线按 5s→120s 退避；就绪前发送最多等 10s，仍不可用则降级放行 |
| **SKILL** | 技能库 / 本体市场 | `skills/{技能}/SKILL.md` | 提示词装配（frontmatter 开关 + 正文）；`/技能名` 直连 | 未部署的技能不装配；头部不可读则该技能不参与召回 |
| **本体** | 本体库 / 本体市场 | `ontology/{场景}/{本体}/` | 三重作用，见下 | 行为未声明或 `op_type` 冲突 → 闸门 fatal 中止本轮；权限条目缺失 → 拒绝该行为 |
| **意图聚焦** | `config.yaml` 的 `intent_focus` + SOUL 开关 | 无（外部判定服务） | 每轮前调判定服务，读 SKILL frontmatter 与本体 `metadata`/`behaviors`/`functions`，产出提示注入 `systemExtra` | 未配置 / 超时 / 不可达 → 本轮无提示，五态留档，不阻断对话 |

**本体在运行端的三重作用**（这是最容易被误读成"只是一份 YAML 说明"的地方）

1. **名字映射**：`behaviors[].name` / `functions[].name` 是"能力裸名"，运行端把它映射到已挂载的工具（`{服务}__{工具}`）；
   映射不上即视为未挂载，任务分解时不会出现在可用清单里。
2. **执行期裁决**：`rules[]` 按 `position`（前置/后置）绑定行为，前置不通过直接拒绝调用（`rule-gate`），
   `data_supplements` 声明判定前需要补齐的数据。
3. **数据权限**：`securities.yaml` 的条目决定该用户/该行为能取到哪些数据（`scope-guard`），与规则闸门串联在工具调用之前。

本体函数（`functions[].code_file`）**不在运行端执行**，而是发布到外部函数服务后以 MCP 工具形式接入；运行端只认名字与参数。

### 2.1 使用侧：对话工作台

| 模块 | 能力 |
|---|---|
| 对话区 | SSE 流式回答、中断与重发、Markdown 渲染、用量统计 |
| 工具卡片 | 展示工具名与耗时，可展开原始入参与结果；异步任务完成后进入「后台产出」 |
| HITL 确认 | 写操作弹表单，字段标签取 `inputSchema.properties.*.title`，可按「算法规则」选择入口 |
| 输入增强 | `/技能名` 直连、`@` 文件引用、粘贴上传、下一步动作卡片 |
| 文件空间 | 两个空间的文件树，上传/删除/预览，预览支持放大与全屏 |
| 会话管理 | 历史会话、标题、删除；数据按数字人隔离 |
| 状态提示 | MCP 就绪门控（灰着时最多等 10s，仍不可用则降级放行并提示） |

### 2.2 管理侧：五个功能区

| 功能区 | 职责 | 关键约束 |
|---|---|---|
| **MCP 服务** | 登记服务、连通性测试、拉取工具清单、白名单、请求头、入参铸链、确认策略 | 服务名即工具前缀；请求头明文存、响应只回掩码 |
| **本体管理** | 本体库、场景/本体两层结构、从本体市场导入 | 导入后只读，变更走新版本 |
| **SKILL 管理** | 技能库、SKILL.md 编辑、从市场导入 | 同上 |
| **数字人设计** | 模型、灵魂、工具开关、技能与本体勾选、MCP 挂载、文件场景、**专属注册链接** | 保存推进 `revision`，未重新部署则运行端仍是旧配置 |
| **用户管理** | 建账号、重置密码、勾选授权数字人、**按账户部署 / 停止**、删除 | 部署是运行副本的唯一入口 |

### 2.3 数字人到底由什么组成

```text
数字人 = 模型(config.yaml) + 灵魂(SOUL.md) + 技能(skills/*)
       + 本体(ontology/*/*：概念 / 行为 / 函数 / 规则 / 数据权限)
       + MCP 服务与白名单(MCP.json) + 内置工具开关(TOOL.json) + 文件场景(scenario.json)
```

部署产物落在 `users/{uid}/agents/{数字人}/`，只有非空字段才写入——**字段缺席 = 该能力不启用**。
其中本体的「行为」与「函数」只是**能力裸名**：必须映射到已挂载的工具（MCP 工具 / 内置工具）才真正可执行，
映射不上则在任务分解的可用清单里不出现。

### 2.4 一次对话的链路

1. 前端 `POST /api/threads/{id}/messages`，后端以 **SSE** 逐帧回推（文本增量、工具调用、用量、错误）。
2. **上下文组装**：读 `SOUL.md`、已装技能、本体事实，拼接系统提示；开启意图聚焦时先请求判定服务，
   把召回结果作为提示追加到本轮 `systemExtra` 末尾。
3. **任务分解**：把请求拆成 1~3 步，每步的 `coreAction` 必须是"可用清单"中的裸名——清单由本体的行为、本体函数、
   非本体函数（MCP 工具 / 内置工具）共同构成，清单外的能力不允许出现在计划里。
4. **执行期闸门**：工具调用前依次经过数据权限（`securities.yaml`）与规则裁决（`rules[]` 前置条件），
   不通过即拒绝并给出可操作说明；再按 `confirmation` 决定是否**挂起等人工确认**。
5. **执行**：内置工具在进程内直接跑；MCP 工具按 `{服务名}__{工具名}` 调用，入参里的文件相对路径按 `file_args`
   铸成**签名直链**，由服务回源下载（服务不接触用户磁盘）。
6. **异步回写**：长耗时工具立即受理由服务计算，完成时 `POST resultUrl` 回写 → 落 `临时空间/后台产出/` →
   铃铛出条目，下一轮模型可 `read_file` 读取。
7. **收尾**：工具记录、会话、用量落盘（`threads/` + `usage.db`）；后置规则产出提示，下一步动作卡片定稿。

### 2.5 增强能力的开关位置

| 开关 | 在哪 | 关闭后的表现 |
|---|---|---|
| 意图聚焦（技能/本体自动召回） | `config.yaml` 的 `intent_focus` 整块 + SOUL `intent_focus` | 本轮无聚焦提示，行为等同全量展开 |
| 术语替换 | SOUL `term_normalize` | 按原话发送 |
| 输入改写 | SOUL `input_rewrite` | 指代不清时仍按原话检索 |
| 下一步动作提示 | SOUL `next_action_hints` | 本轮 0 条卡片 |

---

## 3. 系统架构

### 3.1 参考部署（组件与端口）

> 下表是**仓库自带的参考部署**，目的是开箱起一套可用环境。平台本身不依赖这些具体服务：运行端只认
> "平台登记的 MCP 端点 + 白名单"，把 OCR / BOM / 生鲜换成自有服务，改登记与数字人挂载即可，不动代码。

| 组件 | 技术栈 | 端口（dev → 容器） | 职责 |
|---|---|---|---|
| `gateway` | nginx | 82 → 80 | 唯一外部入口；SSE 关缓冲；`/dataApi/` 反代外部数据服务 |
| `agent-frontend` | Vue 3 + Vite | 5173 → 80 | 对话工作台 |
| `agent-backend` | Fastify 5 + TS | 3000 | 运行面：SSE 对话、工具编排、HITL、文件空间、后台产出、用量 |
| `admin-frontend` | Vue 3 + Vite | 5174 → 80（base `/admin/`） | 管理后台 |
| `admin-backend` | Fastify 5 + TS | 3001 | 控制面：设计态配置、部署下发、账号与会话 |
| `mysql` | MySQL 8.0 | 127.0.0.1:3306（仅回环） | 账号域（`STORAGE_DRIVER=mysql` 时） |
| `ocr` | Python / FastMCP | 8100 → 8000 | 表格识别 |
| `jev` | Python / FastMCP | 8101 → 8000 | Jev 决策（state + 类型化问题 → 结构化决策） |
| `bom` | Python / FastMCP | 8102 → 8000 | BOM 校验 / 合并（唯一产出文件的工具） |
| `laya` | Docker 推理镜像 | 8103 → 8000 | 意图聚焦判定（**HTTP 直调，不经 MCP**） |
| `fresh` | Python / FastMCP | 8104 → 8000 | 生鲜订货解析（图片 → SKU 匹配三表） |
| 排产数据服务 | 外部 | `192.168.0.188:8080` | 排产页面与 `hd-algorithm` MCP 的数据/求解上游 |

### 3.2 技术架构图

> **技术架构图**：按标准分层给出**依赖方向**（自上而下是请求流向，下层不反向依赖上层）。
> 层内只写职责类别，不写具体实现或服务名——工具端点是可插拔契约，存储是可替换的实现。
> 横切关注点（鉴权、日志、签名、配置）不连边，因为它们作用于每一层。

```mermaid
flowchart TB
  U["客户端"]

  subgraph L1["接入与表现层"]
    GW["统一入口<br/>静态资源 · API 路由 · 流式透传"]
    UI1["使用者界面"]
    UI2["管理界面"]
  end

  subgraph L2["服务层"]
    S1["对话编排服务<br/>上下文 · 决策 · 编排 · 约束 · 会话"]
    S2["配置与治理服务<br/>设计态 · 授权 · 下发 · 账号"]
  end

  subgraph L3["基础设施层"]
    I1[("账号库")]
    I2["文件存储<br/>设计态 · 运行态"]
    I3["模型服务<br/>对话模型 · 判定模型"]
    I4["工具端点<br/>MCP 契约 · 可插拔"]
  end

  subgraph X["横切关注点（作用于各层）"]
    X1["身份与鉴权"]
    X2["结构化日志 · 用量"]
    X3["签名与票据"]
    X4["配置与阈值"]
  end

  U --> GW
  GW --> UI1
  GW --> UI2
  UI1 -->|"API 经入口转发"| S1
  UI2 -->|"API 经入口转发"| S2

  S1 -.->|"会话内省"| S2
  S1 --> I2
  S1 --> I3
  S1 --> I4
  S2 --> I1
  S2 --> I2
```

**部署视图**（与上图一一对应，同样不含具体实现）

| 部署单元 | 承载的层 | 形态 | 网络暴露 |
|---|---|---|---|
| 入口 | 接入 | 反向代理 | 唯一对外端口 |
| 界面 ×2 | 表现 | 静态资源服务 | 仅经入口访问 |
| 服务 ×2 | 服务 | 应用进程 | 仅容器/内网网络 |
| 能力 ×N | 基础设施（外部） | 工具端点，可插拔 | 仅内网或受控外网 |
| 存储 | 基础设施 | 账号库（命名卷）+ 文件目录（宿主挂载） | 不对外 |

> 关键约束：两个服务进程**共享同一份运行态文件目录**（配置服务写入、编排服务读取），
> 这是"部署即覆盖"的实现基础；账号库与文件目录是两类存储，不可混用同一套备份策略。

**图的渲染与移植**

| 场景 | 建议 |
|---|---|
| GitHub / GitLab / Gitee（新版） | 原生渲染 Mermaid，无需额外处理 |
| VS Code 预览 | 装 `Markdown Preview Mermaid Support` 插件即可 |
| 需要静态图（Word / PPT / IM） | `npx @mermaid-js/mermaid-cli -i x.mmd -o x.svg` 导出，放 `docs/architecture/`，README 用 `![](docs/architecture/x.svg)` 引用 |
| 想在 README 里直接写 HTML 图 | **不可行**：GitHub 会 sanitize 掉 `<style>` / `<script>` 与大部分内联属性，只有本地预览好看。要自绘就用 SVG 文件引用 |

### 3.3 代码分层

上图是**部署视角**的四层；服务进程内部按 `routes → domain → infra` 三段组织，两者一一对应：
`routes` 属于接入与表现的后端出口，`domain` 承载服务层的业务规则，`infra` 是对基础设施层的适配。

- `routes/`：HTTP 与 SSE，不含业务判断。
- `domain/`：纯业务，按能力分包——`intent-focus`（聚焦判定与提示装配）、`plan`（任务分解）、`rule-gate`（本体规则裁决）、
  `scope-guard`（数据权限）、`term-normalize`（术语替换）、`tools`（内置工具实现），其余为实例池、HITL 闸门、
  提示词组装、工具记录、后台产出、会话存储、文件沙箱。
- `infra/`：LLM 抽象、MCP 客户端、签名、SQLite、调度器、鉴权钩子。

单文件 ≤500 行、同一职责唯一来源，由 `check:lines` / `check:deps` 守住。

### 3.4 仓库结构

```text
optagent/
├── agent-backend/        运行端（TS）：对话、工具编排、文件空间
├── admin-backend/        管理端（TS）：设计态、部署、账号
├── agent-frontend/       对话工作台（Vue 3）
├── admin-frontend/       管理后台（Vue 3，base /admin/）
├── gateway/              网关（nginx.conf）
├── ocr-service/          OCR MCP（Python）
├── jev-service/          Jev 决策 MCP（Python）
├── bom-service/          BOM 校验/合并 MCP（Python）
├── fresh-service-v4/     生鲜订货解析 MCP（Python，当前使用）
├── fresh-service-v3/     上一版，保留对照
├── laya-service/         意图聚焦推理（模型权重在 models/，未入库）
├── docker-compose.yml    生产/联调编排（11 个服务）
└── specs/                各特性的规格、契约与任务记录
```

### 3.5 运行数据

```text
agent-backend/.opt-agent/
├── logs/                                 结构化日志
├── usage.db                              Token 用量（SQLite）
└── users/{uid}/
    ├── agents/{数字人}/                   ← 部署产物，整体覆盖
    │   ├── SOUL.md  TOOL.json
    │   ├── MCP.json                      MCP 服务与白名单（含请求头）
    │   ├── scenario.json                 数据准备空间二级目录清单
    │   ├── skills/{技能}/
    │   └── ontology/{场景}/{本体}/
    └── user-data/{数字人}/                ← 用户数据，部署不动
        ├── 数据准备/                      Agent 只读
        ├── 临时空间/                      可读写；产出强制 `{thread_id}_` 前缀
        │   └── 后台产出/                  异步 MCP 回写落点
        └── threads/{会话}/                消息、工具记录、摘要
```

规则：**临时空间 30 天未访问自动清理**（取 `max(atime, mtime)`，被引用的不删）；`scenario.json` 缺失或损坏时
空间骨架照常创建，接口回 `SCENARIO_NOT_CONFIGURED`，服务不中断。

---

## 4. 快速开始（本地，10 分钟）

### 4.1 前置

| 依赖 | 要求 | 是否必需 |
|---|---|---|
| Node.js | ≥ 20 | 必需 |
| 一个 LLM API Key | 默认 DeepSeek（`config.yaml` 可换） | 必需 |
| Docker Desktop | 跑 OCR / Jev / BOM / Fresh / Laya | 可选（不用这些工具时不必） |
| optonto 本体平台 | 本体市场与自建函数服务 | 可选（不导入本体/技能时不必） |

### 4.2 启动四个进程

四个进程各开一个终端（`npm run dev` 会占住终端），命令都在仓库根目录执行：

```bash
# ⓪ 仓库根：两侧共用的登录密钥（唯一真源，不要抄进两个服务）
cp .env.example .env                # 填 AUTH_SECRET（≥32 字节随机）

# ① 运行端 :3000
cd agent-backend
cp .env.example .env.local          # 填 DEEPSEEK_API_KEY、PUBLIC_BASE_URL
cp config.example.yaml config.yaml  # 填 models（缺省或为空会拒绝启动）
npm install && npm run dev

# ② 对话工作台 :5173
cd agent-frontend && npm install && npm run dev

# ③ 管理端 :3001
cd admin-backend
cp .env.example .env.local          # 默认值即本地形态；AUTH_SECRET 须填 ≥16 字符（否则拒绝启动）
npm install && npm run dev

# ④ 管理后台 :5174
cd admin-frontend && npm install && npm run dev
```

- Windows 下把 `cp` 换成 `Copy-Item`。
- 两个后端先加载仓库根 `.env`（跨服务共享的 `AUTH_SECRET`），再加载各自 `.env.local`：
  `--env-file=../.env --env-file=.env.local`（后者覆盖前者）。服务目录下的 `.env` 是容器形态私产，本地不读。
- 两个前端没有本地配置文件，`/api`、`/api/admin` 由 Vite Proxy 转发到 3000 / 3001。

需要工具能力时再拉起 MCP 服务（可选）：

```bash
docker compose up -d ocr jev bom fresh   # 表格识别 / Jev 决策 / BOM 校验合并 / 生鲜解析
docker compose up -d laya                # 意图聚焦判定（可选，镜像近 3GB + 内存 6G）
```

### 4.3 验收

```bash
curl http://localhost:3000/api/monitor/health              # {"status":"ok",...}
curl http://localhost:3001/api/admin/platform/health       # 路径可写探测
curl -o /dev/null -w '%{http_code}\n' http://localhost:5173/
curl -o /dev/null -w '%{http_code}\n' http://localhost:5174/admin/
```

四项都通再往下走。管理端首次启动若报"缺少 AUTH_SECRET"，在**仓库根 `.env`** 按 `.env.example` 注释生成一个随机串即可（两侧自动共用，不再各配一份）。

### 4.4 第一个数字人（五步）

| 步骤 | 在哪做 | 关键判据 |
|---|---|---|
| ① 登记 MCP 服务 | 管理后台 → MCP 服务 → 新建 | 填名称/传输方式/地址 → **连接并获取工具**成功 → 勾选至少一个工具 → 创建 |
| ② 设计数字人 | 管理后台 → 数字人设计 | 选模型、写灵魂、勾技能与本体、挂 MCP、开内置工具、设文件场景 |
| ③ 生成注册链接 | 数字人设计 → 该数字人 → 注册链接 | 复制发给使用者；可设有效期，删除数字人会级联作废 |
| ④ 注册并部署 | 使用者打开链接注册（或管理员在用户管理里直接勾授权）→ 用户管理 → 该账户行 **部署** | 部署成功后运行端出现 `users/{uid}/agents/{数字人}` |
| ⑤ 对话 | http://localhost:5173（用注册链接注册后登录） | 选数字人 → 发一句话 → 看到流式回答与工具卡片 |

> 设计态改了配置（工具、技能、提示词）**不会自动生效**，必须回到「用户管理」重新部署该账户。
> 「停止」会撤回该账户的全部运行副本，不影响设计态。

---

## 5. 配置说明

### 5.1 配置地图

| 文件 | 归属 | 本地形态 | 容器形态 |
|---|---|---|---|
| `.env.example`（仓库根） | 入库样板（无密钥） | `cp .env.example .env` | 同左 |
| `.env`（仓库根） | **跨服务同值密钥**（gitignore）：`AUTH_SECRET`（admin↔agent）、`DECIS_API_KEY`（agent↔laya） | 两个后端 `dev/start` 先加载 | backend 的 `env_file` 首项；admin / laya 各按 `environment` 白名单取所需的键；**不注入 `mysql`** |
| `agent-backend/.env.example` | 入库样板（无密钥） | `cp .env.example .env.local` | `cp .env.example .env` |
| `agent-backend/.env.local` | 运行端私产（gitignore） | 先根 `.env` 后本文件（覆盖） | 不读 |
| `agent-backend/.env` | 运行端容器私产（gitignore） | 不读 | compose `env_file`（根 `.env` 之后） |
| `agent-backend/config.yaml` | 运行端业务口径 | 读 cwd | 只读挂载进容器（两形态共用） |
| `admin-backend/.env.example` | 入库样板 | `cp .env.example .env.local` | `cp .env.example .env` |
| `admin-backend/.env.local` | 管理端私产 | 先根 `.env` 后本文件（覆盖） | 不读 |
| `admin-backend/.env` | 管理端容器私产 | 不读 | compose `env_file`（同时注入 `mysql`）；`AUTH_SECRET` 由根 `.env` 白名单注入 |
| `<服务>/.env.example`（ocr/jev/bom/fresh） | 入库样板 | 各服务自读 | — |
| `laya-service/.env` | **已删除**（2026-12-03） | — | 不再读取；`DECIS_API_KEY` 由根 `.env` 白名单注入 |

两种形态**从不同文件出发，不混用**：本地是源码树相对路径 + `127.0.0.1`，容器是 `/app/...` + 服务名。
**一条参数一个真源**：`AUTH_SECRET` 这类"两侧必须同值"的密钥只写仓库根 `.env`；服务 `.env` 只放本服务私有参数。

### 5.2 形态相关的三项

只在 env 里各写一份，`config.yaml` 一律用 `$VAR` 引用：

```env
# 本地 .env.local                            # 容器 .env
PUBLIC_BASE_URL=http://<LAN IP>:3000          PUBLIC_BASE_URL=http://<宿主 LAN IP>:82
ADMIN_BACKEND_URL=http://127.0.0.1:3001       ADMIN_BACKEND_URL=http://admin-backend:3001
INTENT_FOCUS_BASE_URL=http://127.0.0.1:8103   INTENT_FOCUS_BASE_URL=http://laya:8000
```

`PUBLIC_BASE_URL` 的判据只有一条：**所有会下载/回写的 MCP 服务都必须能访问它**。所以不能写 `localhost`（那是容器自己）。

### 5.3 换机器必改

```env
# 仓库根 .env（跨服务同值，只写这一处）
AUTH_SECRET=<≥32 字节随机>                    # admin 签发 / agent 验签
DECIS_API_KEY=...                            # agent 调用 / laya 校验，不回落主模型密钥

# agent-backend/.env(.local)（本服务私有）
DEEPSEEK_API_KEY=sk-...                      # 或换成 config.yaml 里其它模型
FILE_SIGN_SECRET=<≥16 字符>                   # 不配则每次启动随机生成，重启后旧直链全失效
PUBLIC_BASE_URL=http://<本机 LAN IP>:3000     # 签名直链基址
INTENT_FOCUS_BASE_URL=http://127.0.0.1:8103   # 容器形态填 http://laya:8000
```

换网段还要改**平台内 MCP 服务的 url**（见 [§6.2](#62-从-0-到-1-部署八步) 第 ⑥ 步）。

### 5.4 关键运行参数

env 只剩"密钥 + 拓扑 + 宿主资源"三类：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 3000 | 管理端固定 3001，避开 |
| `OPT_AGENT_ROOT` | `.opt-agent` | 运行数据根（用户、会话、用量库），相对 cwd |
| `POOL_SIZE` | 5 | 单机 Agent 实例上限（宿主资源） |
| `IDLE_TIMEOUT_MS` | 1800000 | 实例空闲回收（宿主资源） |
| `SHUTDOWN_GRACE_MS` | 15000 | 优雅关闭宽限，须小于 compose `stop_grace_period` |
| `STORAGE_DRIVER` | `file` | 账号域存储：`file` 或 `mysql` |
| `AUTH_TOKEN_TTL_SECONDS` | 604800 | 登录态有效期 |

`MCP_TIMEOUT_MS` / `LLM_MAX_RETRIES` 等已迁入 `config.yaml` 的 `runtime` 块；
`UPLOAD_MAX_MB` / `PREVIEW_MAX_MB` / `READ_TRUNCATE_KB` 已降为代码常量（`src/domain/limits.ts`），改这三个值等于改四侧契约。

### 5.5 意图聚焦块（`config.yaml`）

```yaml
intent_focus:
  base_url: $INTENT_FOCUS_BASE_URL   # 本地 127.0.0.1:8103 / 容器 http://laya:8000
  model: laya-multilingual
  api_key: $DECIS_API_KEY            # 与 laya 容器的 DECIS_API_KEY 必须同值
  timeout_ms: 30000                  # 整轮判定预算，超时即降级（不重试）
  skill_threshold: 0.6               # 阈值口径是严格大于，只认本文件
  ontology_behavior_threshold: 0.8
  ontology_function_threshold: 0.8
  max_skills: 32
  max_capabilities: 96               # 3 批 × 32，规格硬界
  rewrite_threshold: 0.8
  rewrite_timeout_ms: 10000
```

- 整块缺失 = 功能不可用（不判定、不追加提示，启动不受影响）；块存在但字段缺失/越界 = **启动失败**（防半配置）。
- 单批超时 = `max(300, ⌊剩余 ÷ 剩余批数⌋ − 100)`；`timeout_ms` 覆盖指代判定 + 改写 + 技能评分 + 能力评分，
  **不含**主模型回答与发送前的术语预检。
- 完整字段见 `config.example.yaml`；判定细节见 `specs/016-ontology-skill-focus/`、`specs/027-intent-focus-query-rewrite/`。

---

## 6. 部署（Docker，生产）

### 6.1 服务清单

`docker compose up -d --build` 拉起 11 个服务：`gateway` + 4 个应用 + 5 个 MCP/推理 + `mysql`。
只取核心能力时不构建 `laya`（省 647MB 模型与 6G 内存上限）：

```bash
docker compose up -d --build gateway agent-backend admin-backend agent-frontend admin-frontend ocr jev bom fresh
```

账号域用 `STORAGE_DRIVER=mysql` 时，同一份 `admin-backend/.env` 同时注入 `mysql` 与 `admin-backend`：
口令与库名只写一处，数据卷为空时自动执行 `specs/028-account-mysql-binding/schema.sql`，`admin-backend` 等它 `healthy` 再起。
登录密钥 `AUTH_SECRET` 不在该文件里（仓库根 `.env`），所以 `mysql` 容器拿不到它。

编排约定：

- 全部外部流量走 `gateway:82`；容器之间用服务名互访，宿主端口只为"后端不在容器里"的本地调试而发布。
- `.opt-agent` 与 `.platform-data` 是 **bind mount**（容器与源码同一份数据）；账号库是**命名卷** `optagent_mysql_data`。
- 日志 `json-file` 轮转 10MB × 3；后端 `stop_grace_period: 25s`。
- **改网关配置必须 `up -d --build gateway`**（配置在镜像里，`restart` 不生效）。

### 6.2 从 0 到 1 部署（八步）

三份核心配置**不在版本控制里**（`.env` 含密钥、`config.yaml` 是本机口径），`laya` 权重同样未入库——必须先备齐再构建。

**① 备配置**

```bash
cd <repo>
cp .env.example                    .env            # 跨服务共享密钥（AUTH_SECRET / DECIS_API_KEY）
cp agent-backend/config.example.yaml agent-backend/config.yaml
cp agent-backend/.env.example      agent-backend/.env
cp admin-backend/.env.example      admin-backend/.env
```

模板给的是**本地形态**取值，照抄会让容器之间互相访问失败。按下表改成容器形态：

| 文件 | 变量 | 容器取值 |
|---|---|---|
| `.env`（仓库根） | `AUTH_SECRET` | 两侧同值，**只写这一处**（≥32 字节随机；生成命令见根 `.env.example`） |
| | `DECIS_API_KEY` | agent 与 laya 同值，**只写这一处**；不部署 laya 可留空 |
| `agent-backend/.env` | `PUBLIC_BASE_URL` | `http://<宿主 LAN IP>:82`（存在外部 MCP 时；全在 compose 内则 `http://agent-backend:3000`，见 [§6.3](#63-public_base_url-与容器宿主放通)） |
| | `ADMIN_BACKEND_URL` | `http://admin-backend:3001` |
| | `INTENT_FOCUS_BASE_URL` | `http://laya:8000`（不部署 laya 则留空，意图聚焦降级） |
| `admin-backend/.env` | `OPT_AGENT_BACKEND_URL` | `http://agent-backend:3000` |
| | `PLATFORM_DATA_DIR` / `OPT_AGENT_ROOT` | `./.platform-data` / `./.opt-agent`（与 bind mount 一致） |
| | `STORAGE_DRIVER` / `MYSQL_HOST` | `mysql` / `mysql` |
| | `MYSQL_DATABASE` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_ROOT_PASSWORD` | 四项只写这一处 |
| | `ONTO_MARKET_DIR` | `/opt/onto_market`（宿主机无本体市场则留空） |
| | `REGISTER_LINK_PUBLIC_BASE_URL` | `http://<宿主 LAN IP>:82/register` |

部署 `laya` 无需单独建 env 文件：`DECIS_API_KEY` 取自仓库根 `.env`，compose 以 `environment` 白名单只把这一个键投给 laya（不整份灌入，避免 `AUTH_SECRET` 进入推理容器）。
`ocr` / `jev` / `bom` / `fresh` 的 `.env` 也在 gitignore 内，compose 标了 `required: false`：缺失不影响启动但能力降级
（`jev` 缺 `TYPESAFE_API_KEY` 时工具返回可读错误；`fresh` 缺 LLM Key 时表格单仍可用）。从各自 `.env.example` 复制并按需填 Key。

**② 核对 bind mount 源**（缺失时 Docker 会静默建空目录，故障暴露得很晚）

```bash
ls agent-backend/config.yaml agent-backend/.opt-agent admin-backend/.platform-data
ls ../optonto/.data/onto_market            # 缺 → ONTO_MARKET_DIR 留空
ls laya-service/models/laya-multilingual   # 缺 → 不要构建 laya
```

**③ 先起账号库**（`schema.sql` 只在数据卷为空时执行）

```bash
docker compose up -d --build mysql
docker compose ps mysql      # 等 healthy（首次 initdb，start_period 60s）
```

**④ 起应用与 MCP**

```bash
docker compose up -d --build          # 全量 11 个服务
# 或只取核心（见 §6.1）
```

**⑤ 放通容器 → 宿主 82**（仅当 `PUBLIC_BASE_URL` 取宿主 IP 时需要，见 [§6.3](#63-public_base_url-与容器宿主放通)）

**⑥ 在平台内改 MCP 地址**——最容易漏的一步。`.platform-data/mcp-services.json` 随仓库带的是**本地地址**，
容器里 `localhost` 指向自己，工具会全部超时：

| 服务 | 原值 | 容器形态 |
|---|---|---|
| ocr | `http://localhost:8100/mcp` | `http://ocr:8000/mcp` |
| jev | `http://localhost:8101/mcp` | `http://jev:8000/mcp` |
| bom | `http://<任意 IP>:8102/mcp` | `http://bom:8000/mcp` |
| fresh | `http://localhost:8104/mcp` | `http://fresh:8000/mcp` |

外部服务（如 `192.168.0.188:8080/mcp`）保持原值，只要求容器内网络可达。改完对相关账户**重新部署**才会下发新地址。

**⑦ 上线验证**：见 [§6.4](#64-上线验证)。

**⑧ 首次上线清理**：`.platform-data`、`.opt-agent` **入库**，随代码带来开发机的账号、会话、注册链接与数字人。
生产首次启动建议清空账号域并重建管理员密码（在源码环境执行 `admin-backend` 的 `npm run set:user-password`），
同时清理不需要的数字人。

### 6.3 `PUBLIC_BASE_URL` 与容器→宿主放通

| 场景 | 取值 |
|---|---|
| 所有 MCP 服务都在 compose 网络内 | `http://agent-backend:3000` |
| 存在**外部** MCP 服务（如 `192.168.0.188` 的排产/算法服务） | `http://<宿主 LAN IP>:82` |

取宿主入口时，容器访问「宿主 IP:82」会落进宿主 `INPUT` 链，而 ufw/firewalld 默认入站 DROP，
表现是 **SYN 无响应 → 10 秒后回写超时**。先取真实网段再放通（任选一种，务必持久化）：

```bash
docker network inspect optagent_default -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}'   # 例 172.26.0.0/16
sudo ufw allow from 172.26.0.0/16 to any port 82 proto tcp comment 'docker->gateway'
# 或：sudo iptables -I INPUT 1 -s 172.26.0.0/16 -p tcp --dport 82 -j ACCEPT（需自行持久化）
# 或：sudo firewall-cmd --permanent --zone=trusted --add-source=172.26.0.0/16 && sudo firewall-cmd --reload
```

若宿主 82 无监听（`userland-proxy=false`），改用 nat 表给容器来源补 DNAT 到 gateway 容器 IP。

### 6.4 上线验证

```bash
docker exec optagent-backend printenv PUBLIC_BASE_URL          # 期望与实际入口一致
curl -s -o /dev/null -w '%{http_code}\n' http://<宿主 IP>:82/api/monitor/health
docker exec optagent-ocr python -c "import urllib.request as u;print(u.urlopen('http://<宿主 IP>:82/api/monitor/health',timeout=5).status)"
curl -s -o /dev/null -w '%{http_code}\n' http://<宿主 IP>:82/admin/
```

业务级验证：跑一次异步任务（排产提交 / BOM 合并），结果应出现在「临时空间/后台产出/」，容器日志无回写超时。

### 6.5 运维

- **改 env 后必须 `up -d --force-recreate <服务>`**：变量在启动期读取，`restart` 不更新。
- **备份**：`mysqldump` 导出账号库；`.platform-data` 与 `.opt-agent` 直接备份目录。
- **排障**：`docker compose exec mysql mysql -uroot -p`；日志 `docker logs optagent-backend --tail 200`。
- **换机器/换网段**：改 `agent-backend/.env` 的 `PUBLIC_BASE_URL`、`admin-backend/.env` 的 `REGISTER_LINK_PUBLIC_BASE_URL`、
  平台内 MCP 服务的 `url` 三处即可（`docker-compose.yml` 不承载任何 IP）。
- `admin-backend` 不挂 `docker.sock`、不读编排文件与容器状态——MCP 服务清单一律以平台内配置为准。

### 6.6 部署故障对照

| 现象 | 原因 |
|---|---|
| compose 直接报 `env file not found` | 忘建仓库根 `.env` / `agent-backend/.env` / `admin-backend/.env` |
| 服务报"缺少 AUTH_SECRET" | 仓库根 `.env` 未建或 `AUTH_SECRET` 为空（两侧都从这里取，不再看服务 `.env`） |
| 服务起来但互相 401/超时 | 照抄了 `.env.example` 的 `127.0.0.1`，未改服务名 |
| 工具全部超时、日志无连接 | 平台内 MCP `url` 仍是 `localhost:81xx` |
| 文件签名直链打不开 / 回写 403 | `PUBLIC_BASE_URL` 与真实入口不一致，或改过 `FILE_SIGN_SECRET` |
| 回写/下载 `ConnectTimeout` | 防火墙丢了容器→宿主的包，见 [§6.3](#63-public_base_url-与容器宿主放通) |
| `admin-backend` 起不来并提示账号库 | `mysql` 未 healthy，或 `MYSQL_*` 与卷内旧密码不一致 |
| 改了配置页面没变 | 未重新部署对应账户 |

---

## 7. MCP 接入规范

### 7.1 字段总表（平台侧）

| 字段 | 必填 / 默认 | 取值与作用 |
|---|---|---|
| `name` | 必填 | 字母/数字/`_`/`-`，1~64 字符；成为**工具前缀** `{name}__{tool}` |
| `transport` | 必填 | `http`（= streamable-http）或 `stdio`，不支持 SSE |
| `url` | http 必填 | 容器内互访用服务名，宿主机服务用 LAN IP |
| `command` / `args` | stdio 必填 command | 拉起本地进程 |
| `headers` | `{}` | 请求头/访问令牌；**明文存、响应只回掩码**，掩码不能当值提交 |
| `allowed_tools` | **新建必填非空** | 工具白名单；空数组语义是"不限制"，故被拒；创建后可整体替换 |
| `tool_labels` | `{}` | 工具人读名称，用于平台清单与意图聚焦命题；不影响调用名 |
| `file_args` | `{}` | `{工具名: {参数路径: url \| url:from=<来源>}}`，把文件路径铸成签名直链 |
| `confirmation` | `never` | `never` / `always` / `{tools:[...]}`；**写操作应设 `always`** |
| `rules_fields` | `{}` | 声明哪个入参承载「算法规则」，HITL 弹窗据此给选择入口 |

保存语义统一：**不携带 = 沿用存量，提供 = 全量替换**（`{}` 即清空）。改完对所有引用它的数字人生效，但需重新部署才落到运行端。

### 7.2 工具参数的显示名（`title` 约定）

HITL 弹窗的字段主标签 = `inputSchema.properties.{字段}.title`，没有 `title` 时显示参数名本身；`description` 收进「?」气泡。

- **同层唯一**：同一工具、同一对象、同一张表内不允许两个字段同名（重复时运行端只保留先出现的）。
- **写人话**：中文短名（≤6 字为佳），不要用 SDK 自动生成的 `Image` / `State File` 这类排版变体。
- **别塞说明**：`title` 只回答"这是什么"，取值规则一律写进 `description`。

工具级显示名优先级：`tool_labels` → 服务端 `tool.title` → `{服务名}: {工具名}`；原始调用名留在悬停里便于核对日志。

### 7.3 平台代劳的三件事

| 能力 | 服务侧要做的 | 平台做的事 |
|---|---|---|
| 入参铸造 | 工具接受一个"文件地址" | 把文件空间相对路径铸成签名读直链；派生模式可从来源字段推导并覆盖 |
| 结果回写 | `inputSchema.properties` 顶层声明 `resultUrl`（**不放 required**） | 注入签名写直链（12h），对模型隐藏该参数 |
| 视图入口 | 返回 JSON 里给 `viewUrl` / `filePath`（+ `Name`） | 抽成 sidecar 随记录下发，前端渲染可点入口 |

未声明的参数**一个字段都不碰**；漏声明 `file_args` 的后果是服务收到相对路径并报错。

### 7.4 异步回写（长耗时计算）

同步工具受 `config.yaml` 的 `runtime.mcp_timeout_ms` 约束（示例配置 90s）且超时会重试，长任务必须异步化：

```http
POST {resultUrl}&filename={job_id}.json&summary=<一行结论>
Content-Type: application/json
{ "status": "success" | "failed", "message": "...", ... }
```

硬规则：保留 `resultUrl` 原有 query（用 URL 解析器追加参数）；`filename` 不含路径分隔符；
`summary` **必须给**（界面标题唯一来源，≤200 字符，失败结论前置）；**失败也要回写**，否则界面什么都不出现；单次 ≤5MB。

平台响应：`202 {"path":"临时空间/后台产出/…"}` / `403` 验签失效 / `400` 参数非法 / `413` 超限。

### 7.5 部署产物 `MCP.json`

只有非空字段才写入，所以"字段缺席"= 不启用：

```jsonc
{ "servers": [{
  "name": "jev",
  "transport": "http",
  "url": "http://jev:8000/mcp",
  "headers": { "X-MCP-Token": "…" },
  "file_args": { "noul": { "state_file": "url" } },
  "confirmation": "always",
  "rules_fields": { "noul": "input.targetPriorities" },
  "allowed_tools": ["noul", "choice"],
  "tool_labels": { "noul": "命题真假判断" }
}]}
```

运行端加载时**手写校验**（与平台同构）：缺字段按"不启用"处理，配置损坏则跳过该数字人并告警。

### 7.6 运行端行为与默认值

| 项 | 行为 |
|---|---|
| 工具名 | `{服务名}__{工具名}`；显示名见 §7.2 |
| 白名单 | 未声明或空数组 = 不限制；否则只挂白名单内工具 |
| 断线 | 5s → 15s → 30s → 60s → 60s，用尽后每 120s 保活重试，服务恢复自动接回（不用重启后端） |
| 健康探测 | 每 60s：优先 MCP `ping`，遇到 `-32601` 则记下并回退 `listTools` |
| 调用超时 | 由 `runtime.mcp_timeout_ms` 控制，超时重试 1 次 |
| 预热 | 进入工作台/切换数字人时前端调 `POST /api/agents/current/mcp/warm`；点发送时若仍灰着，最多等 10s，仍不可用则降级放行并提示 |

### 7.7 故障对照

| 现象 | 原因与处置 |
|---|---|
| 新建服务直接 401 | 该服务需要访问令牌：在「请求头」填 `{"X-MCP-Token":"…"}` |
| 报"收到的是相对路径" | 该入参没在 `file_args` 声明 → 补 `{工具名: {"参数": "url"}}` |
| 模型编造 http 地址 | 改用派生模式 `url:from=<来源字段>`（覆盖模型填写并对其隐藏） |
| 异步工具算完，界面无条目 | 该工具 schema 未声明 `resultUrl`，运行端按同步处理，没有回写地址 |
| 工具灰着/不可用 | 看平台连通性测试；服务重启后应自动接回，仍灰则查白名单与 `allowed_tools` |
| 回写/下载 `ConnectTimeout` | 防火墙丢了容器→宿主的包（见 [§6.3](#63-public_base_url-与容器宿主放通)） |
| 回写 `HTTP 403` | 票据过期（回写 12h / 下载 24h）或改过 `FILE_SIGN_SECRET` |
| `/api/health` 404 | 不是故障：健康检查是 `/api/monitor/health` |

---

## 8. 高级能力

### 8.1 意图聚焦与三条支线

每轮对话前用聚焦判定服务判断「这句话是否需要某个技能」，命中则把该技能（本体技能还带出关联本体**行为/函数**与
`rules[].data_supplements` 声明的数据补充行为）铸成一条中文提示，追加到本轮 `systemExtra` 末尾——减少全量展开带来的
上下文膨胀与误选。

- **只读头部**：非本体技能只读 `SKILL.md` frontmatter；本体技能才读 `ontology.yaml` 的 `metadata`/`functions`/`behaviors`/`rules`。
- **能力依附技能**：没有技能入选就不读本体能力。
- **失败只降级**：未配置、超时、不可达、响应非法、目录不可读——一律折成"本轮无提示"，并按五态
  （`focused` / `empty` / `skipped` / `degraded` / `unconfigured`）留档。

与意图聚焦联动、但各自有开关的三条支线：

| 支线 | SOUL 开关 | 作用位置 | 失败时 |
|---|---|---|---|
| 术语替换 | `term_normalize` | **发送前**独立预检（前端 3s 超时）；Trie 字典替换，**不调模型**；命中才弹窗确认 | 按原话发送 |
| 输入重写 | `input_rewrite` | 判定阶段内部：指代判定严格大于 `rewrite_threshold` 才改写；结果**只进评分素材** | 回退原话 |
| 下一步动作提示 | `next_action_hints` | 回答末尾追加 `<next_actions>` 协议；`done` 时定稿卡片 | 本轮 0 条 |

三者都以 `intent_focus` 为前提（逻辑与）：意图聚焦关闭时一律不生效（前端置灰，后端再收敛一次）。

### 8.2 六种输入动作的判断矩阵

用户能发起的输入只有六种，判断链条**互不相同**——"跳过意图聚焦"与"跳过术语预检"是两组**不同的**条件，容易记混。
下表假设四条支线全部开启。

| # | 动作 | 实际发出的正文 | 附加字段 | 术语预检 | 意图判定 | 改写判断 | 本轮聚焦提示 | 可再产卡片 |
|---|---|---|---|---|---|---|---|---|
| ① | 首屏「问题实例」卡片 | 卡片配的问题文本 | `guidance` + `skip_intent_focus` | 跳过 | 跳过 | 不可能 | 无 | 无（结构上不可能） |
| ② | 下一步动作卡片 | 卡片配的祈使句 | `tool_tips` + `skipTermCheck` | 跳过 | 执行 | 会，几乎不命中 | 命中时有 | 可能 |
| ③ | 手输 / 回车 | 原话 | — | 执行 | 执行 | 会 | 命中时有 | 可能 |
| ④ | `/技能名` | 剥掉 `/技能名` 后的文本 | `skill` | 执行 | 跳过 | 不可能 | 无 | 无 |
| ⑤ | `@引用` + 文本 | 剥掉 `@标记` 后的文本 | 附件引用 | 执行 | 执行 | 会 | 命中时有 | 可能 |
| ⑥ | `@引用` 无文本 | 合成「请查看这个文件 / 这些文件」 | 附件引用 | 跳过 | 执行 | 会，且可能误判 | 命中时有 | 可能 |

两个容易踩的点：

- **⑥ 的合成话术自带指代词**，首轮只拖文件不写字时可能真的发起一次改写调用；没有上文可依，留档记 `no_history`
  （不会出错，属"不该改写却改写了"）。话术定义在 `agent-frontend/src/utils/attachment-only-prompt.ts`。
- **`[引用文件]` 段不进系统提示词**。⑤⑥ 的附件路径由 `refsText()` 追加在 **user 消息末尾**
  （`agent-backend/src/domain/message-format.ts`），历史行本体保持纯净。

### 8.3 文件空间规则

- 空间只有两个：`数据准备`（Agent 只读，目录由 `scenario.json` 决定）与 `临时空间`（可读写）。
- 临时空间产出强制 `{thread_id}_` 前缀，便于按会话追溯与清理。
- 30 天未访问自动清理，取 `max(atime, mtime)`；正在被引用的不会被误删。
- 上传类型按目录配置的 `upload_extensions` 校验，超限在发送前一并拦截。

### 8.4 外部集成

- **排产数据服务**（`192.168.0.188:8080`）：数据展示页 `/datapage/:pageid` 与排产结果页 `/taskresult` 经 `/dataApi/`
  调用（Vite dev proxy 与网关各配一份，前缀由代理剥掉）；同一上游的 `hd-algorithm` MCP 提供排产求解，
  其中提交类工具在平台侧配置了人工确认。
- **optonto 本体平台**：本体、技能、自建发布函数三条通道，平台侧**只读消费**，导入后进入设计态再部署下发。

---

## 9. 开发与质量门禁

| 目的 | agent-backend | admin-backend | agent-frontend | admin-frontend |
|---|---|---|---|---|
| 开发 | `npm run dev` | `npm run dev` | `npm run dev` | `npm run dev` |
| 类型检查 | `npm run typecheck` | `npm run typecheck` | `npm run typecheck` | `npm run typecheck` |
| 单元测试 | `npm run test`（`test:all` 含集成） | `npm run test` | `npm run test` | `npm run test` |
| 覆盖率 | `npm run test:coverage` | `npm run test:coverage` | `npm run test:coverage` | `npm run test:coverage` |
| 代码风格 | `npm run lint` | `npm run lint` | `npm run lint` / `format:check` | `npm run lint` / `format:check` |
| 结构门禁 | — | `check:lines` / `check:deps` / `check:contract` | — | `check:lines` / `check:deps` |

- Python 服务测试**只在宿主机跑**：`cd ocr-service && pip install -r requirements-test.txt && python -m pytest -q tests`（jev / bom 同理）。
- 覆盖率两层阈值：全局"防倒退地板"（只可上调）+ 受门禁约束模块的 80%；新增或改动模块必须配同名测试。
- 开发前先读 `.specify/memory/constitution.md`：它约束两侧同改、单文件 ≤500 行、测试完备、优雅降级等九条原则。
- 数据库相关：`db:up` / `db:init` / `db:reset` / `migrate:mysql` / `migrate:accounts-layout` / `set:user-password`（均 `admin-backend`）。

---

## 10. 文档索引

| 文档 | 内容 |
|---|---|
| `specs/001-digital-human-platform/` | 平台总设计：架构、数据模型、运行端契约 |
| `specs/024-user-login-auth/` | 登录鉴权与会话 |
| `specs/028-account-mysql-binding/` | 账号域 MySQL：`schema.sql`、迁移与回滚 |
| `specs/030-admin-api-auth-guard/` | 管理接口统一鉴权与白名单 |
| `specs/016-ontology-skill-focus/`、`specs/027-intent-focus-query-rewrite/` | 意图聚焦、输入改写 |
| `异步MCP服务接入约定.md` | 异步受理 → 回写全链路、字段形状、示例 |
| `MCP工具结果字段说明.md` | 工具结果与视图入口字段 |
| `.specify/memory/constitution.md` | 项目宪章（开发约束唯一落点） |

---

## 11. 已知限制

| 限制 | 影响 | 现状 |
|---|---|---|
| 仅专属链接注册 | 无法自助注册，新用户必须先拿链接 | 链接在「数字人设计」里按数字人生成，可设有效期 |
| 无密码找回 | 忘记密码需管理员重置 | 源码环境执行 `npm run set:user-password` |
| MCP 请求头明文落盘 | 设计态文件泄露即令牌泄露 | 响应只回掩码，掩码不能当值提交 |
| `MCP.json` 无 `schema_version` | 跨端契约无版本号 | 靠同构手写校验兜底 |
| 单机实例池 | 水平扩展需外置会话存储 | 池容量 `POOL_SIZE`，空闲回收 |
| 部分存量模块无测试 | 覆盖率地板低于 80% 全局 | 只约束新增与本次改动，不追溯 |
