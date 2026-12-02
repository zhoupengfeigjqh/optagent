# 034 快速验证（Quickstart）

> 只做「怎么跑、怎么验」，实现细节见 `plan.md`、`tasks.md`。所有命令在**宿主机本地**执行，容器不参与测试（宪章原则三）。

## 1. 前置

- Node ≥ 20；`agent-backend` 与 `frontend` 均已完成 `npm ci`。
- 本地已有一份可登录的运行环境数据（含至少一个数字人）。
- 动工前先确认基线可跑（若失败，按 `specs/033-chat-turn-reliability/plan.md §1` 的环境漂移处理）：

```powershell
cd d:/公司项目/智能体/optagent/agent-backend; npm run test
cd d:/公司项目/智能体/optagent/frontend;     npm run test
```

## 2. 门禁命令

```powershell
# 后端（类型 + lint + 覆盖率 + 构建）
cd d:/公司项目/智能体/optagent/agent-backend; npm run gate

# 前端（四项必须全绿）
cd d:/公司项目/智能体/optagent/frontend
npm run lint
npm run typecheck
npm run test:coverage
npm run build
```

## 3. 制造「等待 MCP」

任选其一：

- 停掉一个被工具调用的 MCP 服务（例如 `docker compose stop ocr-service`），再提一个必须调用该工具的问题 → `callTool` 会等到 90s 超时；
- 或临时把 `mcp.timeout_ms` 调大（改配置后重启后端），再提同类问题。

## 4. 手工验证场景

### 场景 A：等 MCP 时刷新，会话不消失（对应 US1 / US2）

1. 新建会话并发送一个会触发工具调用的问题；
2. 等界面出现工具「进行中」（或后端日志出现 `tool_call`）；
3. 直接刷新页面（F5）；
4. 预期：
   - 左栏仍有该会话，条目显示「生成中」；
   - 中栏自动打开该会话，**能看到刚发出的那句话**；
   - 输入区提示「本轮仍在生成」，发送按钮不可用；
   - 本轮结束后（工具返回并出字）约 3s 内自动出现回答，无需再刷新。

### 场景 B：停止后刷新，提问仍在（对应 US4）

1. 在场景 A 的等待期点「停止」；
2. 刷新；
3. 预期：看到本轮提问 + 「本轮未生成回复」+ 可点击的重试；点重试后历史新增一轮（不出现重复的同一句提问）。

### 场景 C：服务重启后不出现空壳（对应 US3）

1. 在等待期直接杀进程（或 `Ctrl+C` 优雅关闭）；
2. 重启后端并刷新；
3. 预期：
   - 本轮已落盘 user 行时：会话可见、提问可见、标记「未生成回复」；
   - 本轮尚未落盘任何消息时：列表与详情都不出现该会话（不出现「点开是空」）；
   - 会话目录仍存在，未被自动删除。

### 场景 D：刷新后不被困住（对应 US5）

1. 在场景 A 的等待期刷新；
2. 点击左栏另一个历史会话；
3. 预期：允许切换；原会话仍显示「生成中」；切回后仍可看到结果或继续等待；删除原会话时确认文案提示「仍在生成」。

## 5. 契约打点（非交互）

```powershell
# 列表：进行中的会话必须出现且 running=true
curl.exe -s "http://localhost:3000/api/threads" -H "Cookie: <登录态>"

# 详情：进行中 total ≥ 1 且含本轮 user 行
curl.exe -s "http://localhost:3000/api/threads/<thread_id>" -H "Cookie: <登录态>"
```

- 期待：列表项含 `"running": true`；详情 `running: true` 且 `messages` 末尾是 `role: "user"` 的当前提问。
- 说明：`/api` 经 gateway 同源转发；本地直连 3000 时需带登录 Cookie（沿用既有调试方式）。

## 6. 验收口径

| 编号 | 判定 |
|---|---|
| SC-1 | 场景 A 一次页面加载内自动恢复；3 次加载的中位恢复耗时 < 1s |
| SC-2 | 场景 A 刷新后详情 `total ≥ 1` 且含本轮 user 行 |
| SC-3 | 场景 C 三种子情况均不出现「点开是空」 |
| SC-4 | 列表接口 P95 ≤ 500ms（本机、预热 5 次、样本 ≥ 20，记录在 `plan.md`） |
| SC-5 | 两侧全量测试不改断言通过；`npm run gate` 全绿 |
| SC-6 | 场景 B 的重试不产生重复提问；停止入口可用 |
