# Quickstart: 数字人 AI 生成（041-agent-ai-design）

> 本文件给出实现完成后的本地验证路径（门禁命令、手工验收、非交互冒烟）。**所有测试/门禁 MUST 在本地宿主机执行**，容器不承担测试职责（宪章原则三/八）。
> 当前阶段（方案设计）尚未实现代码，以下命令与步骤作为实现阶段的验收依据。

## 1. 环境配置

`admin-backend` 需要配置生成模型（OpenAI 兼容 `/chat/completions`）：

```dotenv
# admin-backend/.env.local（示例；不要提交真实密钥）
AGENT_AI_LLM_API_URL=https://api.deepseek.com/chat/completions
AGENT_AI_LLM_API_KEY=sk-xxxx
AGENT_AI_LLM_MODEL=deepseek-chat
AGENT_AI_LLM_TIMEOUT_MS=60000
```

- 不配置 `AGENT_AI_LLM_API_URL` 时，功能以 503 `ADM_AGENT_AI_UNAVAILABLE` 返回可读失败（用于验收失败态，不得静默降级）。
- 与知识库标签生成使用的 `KB_LLM_*` 相互独立（见 `research.md` R3）。

## 2. 本地门禁（单命令）

`admin-backend`：

```bash
cd admin-backend
npm run typecheck
npm run lint
npm run test            # 含 tests/unit 与 tests/integration
npm run test:coverage   # 覆盖率阈值（含新增 domain 文件 80 阈值登记）
npm run check:lines     # 单文件 ≤500 行
npm run check:contract  # 错误码四处同步（§0.4 / 后端 / 前端）
npm run check:deps      # 未记录依赖检查
npm run build
```

`admin-frontend`：

```bash
cd admin-frontend
npm run lint
npm run typecheck
npm run test:coverage   # 覆盖 api/、composables/、utils/；新增文件在 vite.config.ts 登记 80 阈值
npm run check:lines
npm run check:deps
npm run build
```

期望结果：全部退出码 0；`check:contract` 输出新增的三个 AI 错误码已登记且前后端一致；新增/改动模块覆盖率 ≥80%。

## 3. 非交互冒烟（HTTP 打点）

> 仅确认部署/服务可达与契约状态码，不作为测试结论。登录态以 `POST /api/admin/auth/login` 实际下发会话 cookie 为准（`-c/-b` 文件传递）。

```bash
# 1) 登录拿会话
curl -s -c cookies.txt -X POST http://127.0.0.1:3001/api/admin/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"admin","password":"<管理员密码>"}'

# 2) 参数非法 → 400 VALIDATION_FAILED（JSON 错误信封）
curl -s -b cookies.txt -X POST http://127.0.0.1:3001/api/admin/agents/ai-draft \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"requirement":"太短"}'

# 3) 正常生成 → 200 SSE，期望依次收到 step(parse/match/soul/capabilities/validate)、soul_delta、draft
curl -N -b cookies.txt -X POST http://127.0.0.1:3001/api/admin/agents/ai-draft \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"requirement":"根据用户上传的多源传感器数据预测设备剩余寿命并给出维护建议，输出健康指数与维护建议"}'

# 4) 未配置模型（留空 AGENT_AI_LLM_API_URL 重启）→ 503 ADM_AGENT_AI_UNAVAILABLE
curl -s -b cookies.txt -X POST http://127.0.0.1:3001/api/admin/agents/ai-draft \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"requirement":"根据用户上传的多源传感器数据预测设备剩余寿命并给出维护建议"}'
```

验收断言（第 3 步）：事件顺序 `parse→match→soul→capabilities→validate` 各 `start`/`done`；`soul_delta` 覆盖 7 个字段；`draft` 含 `soul` 15 个字段、`knowledge_search`、`scenario` 四项；且 `.platform-data/agents/` 下未产生新文件（无副作用）。

## 4. 手工验收场景（界面）

启动 `admin-backend`（`:3001`）与 `admin-frontend`（`:5174`，代理 `/api/admin`）。

| 场景 | 步骤 | 期望 |
|---|---|---|
| A 只给需求生成 | 数字人列表 → 「＋ 新建数字人」→ 默认在「AI 生成」→ 只填场景描述（10~2000 字）→ 「开始 AI 生成」 | 五步进展可见、字段逐字出现；结果预览含完整草稿与警告（自动命名等）；草稿采用后进入设计器并显示 AI 预填提示条；回读列表数字人数未增加 |
| B 采用并保存 | 在 A 的结果预览点「采用此设计」→ 不修改 → 保存 | 保存成功，重新打开该数字人字段与预览一致 |
| C 取消 | 生成中点「取消生成」，或按 Esc / 关闭弹窗 | ≤1s 回到表单/关闭；无草稿、无记录 |
| D 目录三态 | 用桩/断网模拟 `GET /api/admin/agents/catalog` 延迟、失败、为空 | 加载中不可误勾；失败可重试且仍可纯文本生成；为空有引导文案，不阻塞 |
| E 失败与重试 | 未配置模型 / 模型超时 / 返回非法输出 | 均显示可读失败原因与「重试」；不显示半成品草稿 |
| F 校验拦截 | 场景描述为空 / 过短 / 过长 | 标红 `aria-invalid` + 错误文案 + 聚焦，不发请求 |
| G 手动创建回归 | 弹窗切「手动创建」→ 填名称（可选复制）→ 创建 → 设计器 | 不显示 AI 提示条；流程与改造前一致 |
| H 时延与性能取样 | 同一需求连续生成 ≥5 次，记录首事件延迟与总耗时并取 P95；生成中取消测「取消→回表单」耗时；抽查页签切换/输入回显耗时 | 首事件 ≤1s、取消 ≤1s、P95 ≤30s（SC-005）；本地交互 ≤100ms 目标；记录写入下方「性能取样记录」，超目标登记原因与改进 |

**性能取样记录（T042 填写）**：模型 = ______，运行日期 = ______，样本数 = ______，首事件延迟中位数/P95 = ______ / ______ ms，总耗时中位数/P95 = ______ / ______ ms，取消回表单耗时 = ______ ms，本地交互抽查 = ______ ms，目标偏差说明 = ______。

## 5. 待实现阶段的交付检查

- 契约四处同步：`contracts/admin-agent-ai-draft.md`、`admin-frontend` 类型、`admin-backend` 结构、测试；新错误码已在 `specs/001-digital-human-platform/contracts/admin-api.md` §0.4 登记。
- `research.md` 的 R1~R14 决策均已落实；`data-model.md` 的兜底/校验矩阵有对应单测。
- 无新增第三方依赖（`package.json` 不变）；新增文件均 ≤500 行；注释极简。
- 生成端点日志字段齐全（req_id、耗时、token、错误码、warnings 数量），不记录需求原文。

## 6. 修订记录

- 2026-12-24：初版（对应 spec/plan/tasks 首版，实现未开始）。
- 2026-12-24（`/speckit.analyze` 整改）：新增手工验收场景 H（时延与性能取样）与性能取样记录模板（SC-005 / T042）。
