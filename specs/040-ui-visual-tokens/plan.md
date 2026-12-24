# Implementation Plan: 前端视觉令牌升级（两端 admin / agent）

**Input**: `specs/040-ui-visual-tokens/spec.md`

**Branch**: `040-ui-visual-tokens`

**Scope**: `admin-frontend/src/styles/**`、`agent-frontend/src/styles/**` 及少量组件的 `<style scoped>` 与登录注册页的颜色类名。

---

## 技术上下文

- 技术栈：Vue 3.5 + Vite 8 + TypeScript 6；`agent-frontend` 另有 `@tailwindcss/vite` 4、`ant-design-vue`（仅 demo/datapage 等存量视图）。
- 样式体系：`tokens.css`（CSS 变量）→ `base.css`（全局重置 + `.btn` / `.card` / `.field` 等基础类）→ 组件 `<style scoped>`。
- 改造手法：**只动令牌取值、令牌接线、全局基础类与组件样式值**；幂等增量，可单文件回滚。
- 浏览器目标：现代常青浏览器（`color-mix()`、CSS 变量均为基础能力，2026 年已全量可用）。

## Constitution Check

| 原则 | 结论 | 说明 |
|---|---|---|
| 一（组件化/代码质量） | 通过 | 不新增组件、不改 `.vue` 结构，单文件不增行 |
| 二（分层） | 通过 | 仅样式层，无 `api/composables` 改动 |
| 三（测试覆盖） | 通过 | 改动不含逻辑；既有 spec 全量跑一遍验证零回归 |
| 四（无障碍） | 通过 | 保留 `focus-visible` 轮廓、`aria-*`，不动交互语义 |
| 五（性能） | 通过 | 不增 JS 产物；过渡仅用合成层/低成本属性；不新增字体与图片 |
| 六（依赖控制） | 通过 | 零新增依赖；未改 `package.json` |
| 七（契约） | 不适用 | 不涉及接口 |
| 工作流（spec→plan→tasks） | 通过 | 本文件与 `spec.md`、`tasks.md` 同步落盘 |

## 改动清单

1. `admin-frontend/src/styles/tokens.css`、`agent-frontend/src/styles/tokens.css`
   - 新增表面/边框/阴影/控件高度/主色派生令牌与语义别名；`agent-frontend` 保留其独有的 tool / capability / layout 令牌。
2. `admin-frontend/src/styles/base.css`
   - `.btn` 系列过渡统一；`.btn--link` 的 `#cfe0fd` / `#e2ecfe` 换为 `color-mix()` 派生；
   - 输入控件 hover / focus-visible 过渡；`.card` 加 `--shadow-1`；
   - 新增 `.skeleton` 骨架屏。
3. `agent-frontend/src/styles/base.css`
   - 新增 `.skeleton` 骨架屏与全局滚动条/选中态微调（可选，保持零视觉破坏）；
4. `admin-frontend` 组件去硬编码色值（17 个文件，仅样式值替换）。
5. `agent-frontend` 组件去硬编码色值（`MessageContent`、`MessageSegments`、`ProducedBell` 等）+ 登录/注册页 Tailwind 默认色板 → 令牌。
6. 壳层观感：`admin-frontend` `AppShell` 使用 `--color-bg-page`，`PrimaryNav` 换 `#f2f3f5` / `#e8e9eb` 为令牌；`AdminLoginView` 渐变与状态色换令牌。

## 验收与验证

- 两端 `npx vite build`：对比改动前后 `dist/assets` 的 JS / CSS 字节数（JS 须严格相等；CSS 增量 ≤ +10 KB）。
- 两端 `npm run test` 全绿；`admin-frontend` 类型检查与改动前报错集合一致（既有问题不新增）。
- `agent-frontend` `npm run lint` / `npm run typecheck` 通过。

## Complexity Tracking

无新增复杂度：不新增文件（除本规格目录）、不新增依赖、不新增运行时逻辑。
