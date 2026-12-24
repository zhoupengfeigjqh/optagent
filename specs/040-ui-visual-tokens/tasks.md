# Tasks: 前端视觉令牌升级（两端 admin / agent）

**Input**: `specs/040-ui-visual-tokens/spec.md`、`plan.md`

**组织方式**: 按执行顺序；`[P]` 为可并行（不同文件）。

## Phase 1 — 令牌层（两端）

- [x] T001 升级 `admin-frontend/src/styles/tokens.css`：表面分层、边框层级、阴影层级、控件高度、主色派生、语义别名
- [x] T002 升级 `agent-frontend/src/styles/tokens.css`：同 T001 超集，保留 tool / capability / layout 令牌

## Phase 2 — 基础样式与交互手感

- [x] T003 升级 `admin-frontend/src/styles/base.css`：`.btn` 过渡、`.btn--link` 去硬编码、输入框 hover/focus、`.card` 阴影、`.skeleton`、`.field__hint--error`
- [x] T004 升级 `agent-frontend/src/styles/base.css`：`.skeleton`、`::selection`

## Phase 3 — admin 组件去硬编码

- [x] T005 `AppShell.vue` / `PrimaryNav.vue` / `AdminLoginView.vue` 壳层换令牌
- [x] T006 `users/**` 与 `agents/**` 写死色值换令牌（含内联 `style="color:#c00"` → `.field__hint--error` 类）

## Phase 4 — agent 组件去硬编码 + 登录页对齐令牌

- [x] T007 `components/chat/**` 写死色值换令牌（`--color-highlight` 等）
- [x] T008 `LoginView` / `LoginForm` / `RegisterView` 的 Tailwind 默认色板（slate/blue/red/emerald）→ 令牌变量
- [x] T009 `views/datapage/**` 任意值颜色 → 令牌变量（`z-gantt` 移植树与 `views/demo` 不动）

## Phase 5 — 验证

- [x] T010 两端 `vite build` 体积对比（JS 不增、CSS 增量 ≤ +10 KB）
- [x] T011 两端 `npm run test` 全绿；`agent-frontend` `lint` / `typecheck` 通过；记录 `admin-frontend` 既有类型报错基线

## 验证记录（2026-12-23，本地 Windows）

| 项 | admin-frontend | agent-frontend |
|---|---|---|
| 改动前 `vite build` | CSS 71,552 B / JS 312,948 B | CSS 112,294 B / JS 2,346,610 B |
| 改动后 `vite build` | CSS 75,961 B（+4,409）/ JS 312,940 B（−8） | CSS 114,266 B（+1,972）/ JS 2,346,530 B（−80） |
| `npm run test` | 70 files / 全绿（二次复跑 `ResetPasswordDialog`、`UserEditor` 24 passed） | 151 files / 1,722 tests 全绿 |
| `eslint .` | 0 error（exit 0） | 0 error / 5 条存量 warning（`z-gantt-table`、`datapage/task-result`） |
| `vue-tsc --build` | exit 2，**5 条既有报错**（`modules.spec.ts`、`AgentDesigner.spec.ts`、`useAgentDesign.spec.ts` 的 `intent_focus_mode`，属 039 在途改动，本特性未引入也未改动） | exit 0 |

结论：零新增依赖、零 JS 逻辑变更；CSS 增量远低于 10 KB 预算；测试与 lint 无回归。
