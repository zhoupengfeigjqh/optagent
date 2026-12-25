# Feature Specification: 前端视觉令牌升级（两端 admin / agent）

**Feature Branch**: `040-ui-visual-tokens`

**Created**: 2026-12-23

**Status**: Draft（待评审）

**Input**: 用户要求按「方案 A：令牌 + 原生 CSS」升级 `admin-frontend` 与 `agent-frontend` 的 UI 视觉效果，前提是**不能影响效率**（不增包体、不增渲染开销、不回归既有功能）。

**影响范围**：仅 `admin-frontend` 与 `agent-frontend` 的样式层（`src/styles/*.css` 与组件 `<style>` 块、登录/注册页的颜色工具类）。**不涉及后端、接口契约、组件 props/emit、模板结构与任何业务逻辑。**

---

## 背景

- 两端已具备 `src/styles/tokens.css` 作为设计值单一来源，组件以 `<style scoped>` + `var(--color-*)` 消费，墙体结构良好。
- 现状缺口（已盘点）：
  1. 令牌偏薄：仅一档 `--color-surface`，无表面分层与阴影层级；状态色派生靠手写第二、第三个色值。
  2. 组件内存在写死色值：`admin-frontend` 约 17 个组件、`agent-frontend` 若干聊天/登录组件存在 `#d8e5fd` / `#33507e` / `#cf1322` / `#fff3a3` 等硬编码；另有多处 `var(--token, #fallback)` 引用了**未定义**的令牌（`--color-danger`、`--color-on-primary`、`--color-surface-muted`），实际走的是 fallback 值。
  3. 交互手感不统一：按钮/输入框/卡片无统一 hover / active / focus 过渡；无骨架屏样式。
  4. `agent-frontend` 登录/注册页使用 Tailwind 默认色板（`slate-*` / `blue-*` / `red-*`），与 `tokens.css` 品牌值分叉。

## 用户场景

- **US1**：运维/管理员打开管理台，页面层次更清晰（页面底 / 卡片 / 浮层分层、卡片有轻阴影），按钮与输入框反馈一致。
- **US2**：普通用户打开专属注册链接页，登录/注册表单与工作台主色、圆角、错误色一致。
- **US3**：开发者改一个品牌色，只需改 `tokens.css` 一处，两端全部跟随。

## 功能需求

- **FR-001**：两端 `tokens.css` 补齐表面分层（`--color-surface-1/2/3`、`--color-bg-page`）、边框层级（`--color-border-subtle`）、阴影层级（`--shadow-1/2/3`）、控件高度（`--control-height-sm/md/lg`）、主色派生态（`--color-primary-hover/active/subtle/soft-border`，用 `color-mix()` 从 `--color-primary` 派生）。
- **FR-002**：补齐语义别名 `--color-danger`、`--color-on-primary`、`--color-surface-muted`，映射到既有语义令牌，消除组件内 fallback 生效。
- **FR-003**：清理组件内写死的十六进制色值，改为引用令牌或 `color-mix()` 派生；不改动 `z-gantt` 移植树与 `views/demo` 存量。
- **FR-004**：统一 `base.css` 交互：`.btn` / 输入控件 hover、active、focus 过渡，过渡属性仅限 `background-color / border-color / color / box-shadow / transform / opacity`；保持既有 `prefers-reduced-motion` 降级。
- **FR-005**：`base.css` 提供纯 CSS `.skeleton` 骨架屏工具类（`transform` 驱动动画，`prefers-reduced-motion` 下自动降级）。
- **FR-006**：**不新增任何运行时依赖**，不新增构建插件。
- **FR-007**：改动后 `npm run build` 的 JS 产物字节数不增长（严格相等），CSS 增量 ≤ +10 KB（两端各自）。
- **FR-008**：两端既有 `lint` / `typecheck` / `test` 不回归（基线：`admin-frontend` 类型检查存在**既有** `intent_focus_mode` 报错，不属本特性引入，不改动）。

## 非目标

- 不引入 Tailwind / UI 组件库 / 动画库，不改写 `agent-frontend` 现有 Tailwind 布局类。
- 不重构组件结构、不抽新组件、不改任何 props/emit/交互行为、不改 spec 断言。
- 不做暗色主题（保留令牌位置，后续独立特性）。
