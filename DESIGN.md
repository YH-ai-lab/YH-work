---
name: "YH Work"
description: "高频内部 B2B 运营、销售跟进、拍摄排期、素材工分与财务对账工作台（Operate 模式）"
colors:
  primary: "#2563eb"
  primary-hover: "#1d4ed8"
  primary-soft: "#eff6ff"
  primary-border: "#bfdbfe"
  nav-slate: "#0f172a"
  nav-border: "#1e293b"
  nav-text: "#cbd5e1"
  nav-muted: "#8b9bb4"
  canvas: "#f6f8fb"
  surface: "#ffffff"
  surface-subtle: "#f8fafc"
  surface-hover: "#f1f5f9"
  ink: "#0f172a"
  ink-secondary: "#334155"
  ink-muted: "#4e5d73"
  ink-subtle: "#64748b"
  line: "#e2e8f0"
  line-subtle: "#edf2f7"
  success-text: "#047857"
  success-bg: "#ecfdf5"
  success-border: "#a7f3d0"
  warn-text: "#b45309"
  warn-bg: "#fffbeb"
  warn-border: "#fde68a"
  danger-text: "#b91c1c"
  danger-bg: "#fef2f2"
  danger-border: "#fecaca"
  violet-text: "#6d28d9"
  violet-bg: "#f5f3ff"
  violet-border: "#ddd6fe"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", sans-serif"
    fontSize: "18px"
    fontWeight: 650
    lineHeight: 1.35
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", sans-serif"
    fontSize: "15px"
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\", \"Microsoft YaHei UI\", \"Microsoft YaHei\", sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.4
rounded:
  sm: "6px"
  ctrl: "8px"
  md: "10px"
  card: "12px"
  lg: "14px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "6px 13px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.surface}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-secondary}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "6px 13px"
    height: "36px"
  button-danger:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger-text}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "6px 13px"
    height: "36px"
  card-panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "16px 18px"
  input-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "7px 10px"
    height: "36px"
  status-pill:
    backgroundColor: "{colors.surface-hover}"
    textColor: "{colors.ink-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "2px 9px"
---

# Design System: YH Work

## Overview

**Creative North Star: "The Calm Ledger Desk（冷静业务操作台）"**

YH Work是一个纯 `Operate` 模式的内部 B2B 协同与财务对账平台，覆盖主工作台（`public/style.css`）、财务中心（`public/finance.css`）与员工个人业绩（`public/my.css`）三大入口。界面设计以飞书 / Linear 式的冷静蓝灰骨架为核心：左侧固定深岩蓝导航或顶部吸顶栏稳定承载结构，右侧冷灰画布配合高对比度纯白扁平卡片与克制的 1px 分割线，让销售、运营、剪辑、摄影与财务人员在 `1440×900` 桌面与 `390×844` 移动端都能以最少视觉噪音完成高频录入、交付核对与流水核算。

**Key Characteristics:**
- **信息密度优先于装饰性留白**：CRM 表格、排期日历与 15 列 Excel 式财务流水保持紧凑可扫读，绝不为了“留白美感”把高频表格撑成松散大卡片。
- **克制且统一的主色与语义色**：主品牌蓝仅用于主行动按钮、当前选中态与关键高亮数值；大面积深蓝渐变、发光阴影与单边粗彩条一律收口为冷静平面边框与柔和语义底色。
- **单一事实源（Single Source of Truth）**：同一字段或操作不在同一屏多处重复入口（如客户归属编辑仅留在编辑表单，详情抽屉统一收口为 3 页签）。

## Colors

以冷灰画布为基底、深岩蓝为文字与导航锚点、克制克莱因蓝作为唯一交互主色，并严格保证辅助灰字在浅色表面满足 WCAG AA（≥4.5:1）对比度。

### Primary
- **YH Cobalt** (`#2563eb`, hover `#1d4ed8`): 主行动按钮（保存、确认、新增、提交）、激活页签文字、表格排序高亮与焦点环（`2px solid #2563eb`）。
- **Cobalt Tint & Hairline** (`#eff6ff` / `#bfdbfe`): 激活导航项、已选筛选芯片、重点 KPI 边框与轻提示底色。

### Neutral
- **Deep Slate Nav** (`#0f172a` / border `#1e293b` / text `#cbd5e1` / muted `#8b9bb4`): 仅用于主工作台左侧深色导航栏及主标题文字。
- **Cool Paper Canvas** (`#f6f8fb`) & **Pure Surface** (`#ffffff`): 全局画布与卡片容器底色，辅以 `#f8fafc`（表头/子区域）与 `#f1f5f9`（悬停态）。
- **Readable Slate Ink** (`#0f172a` 主字 / `#334155` 次级正文 / `#4e5d73` 辅助说明): `#4e5d73` 在 `#f6f8fb` 与 `#f1f5f9` 上均保持 ≥5.4:1 对比度；`#64748b` 仅用于占位符或弱分隔线。
- **Hairline Borders** (`#e2e8f0` / `#edf2f7`): 1px 结构体分割线与表格行分隔线。

### Semantic
- **Success Emerald** (`#047857` on `#ecfdf5`, border `#a7f3d0`): 已确认、已结清、已核实、已拍摄。
- **Warning Amber** (`#b45309` on `#fffbeb`, border `#fde68a`): 待复核、待跟进、待核对、未充值。
- **Danger Crimson** (`#b91c1c` on `#fef2f2`, border `#fecaca`): 未回款、演员费未付、异常提示与删除操作。
- **Violet Stage** (`#6d28d9` on `#f5f3ff`, border `#ddd6fe`): 排期下午时段与阶段标识。

### Named Rules
**The Calm Accent Rule.** 同一视图内主品牌蓝 `#2563eb` 仅占视觉面积 ≤10%；禁止在 KPI 卡片或平衡卡片上铺满高饱和深蓝渐变与彩色外发光。

## Typography

**Body & UI Font:** `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif`
**Mono / Code / Account ID Font:** `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`

**Character:** 采用系统原生中文黑体与无衬线数字优先栈，确保零外部字体加载闪烁，兼顾 Windows 微软雅黑与 macOS 苹方的锐利度与高频数字对齐。

### Hierarchy
- **Display** (`700`, `22px`–`24px`, `line-height: 1.25`): 页面主标题（`h1`），采用固定像素阶梯而非 `clamp()` 流体缩放。
- **Headline** (`650`, `16px`–`18px`, `line-height: 1.35`): 区块标题与弹窗标题（`h2`）。
- **Title** (`650`, `14px`–`15px`, `line-height: 1.4`): 卡片头、分组标题与表格子区块标题。
- **Body** (`400`–`500`, `13px`–`14px`, `line-height: 1.5`): 表单控件、表格单元格、抽屉正文与常规说明。
- **Label / Hint** (`500`–`600`, `12px`, `line-height: 1.4`): 表单标签、辅助提示（`.hint`）与状态徽章（正文辅助说明不低于 `12px`）。

### Named Rules
**The Tabular Ledger Rule.** 所有金额、日期、工分、客户计数、日预算与周期倒计时统一启用 `font-variant-numeric: tabular-nums`，确保纵列数字严格垂直对齐。

## Layout

- **Master Shell**: 主工作台采用左侧可折叠深色导航（`224px` / `68px`）+ 顶部吸顶栏（`60px`，含快捷查找 `Ctrl+K` / `Cmd+K`）；财务中心与个人业绩采用顶部吸顶导航栏（`58px`）+ `1560px` / `1220px` 居中容器。
- **Multi-column Reading Views**: 公告栏、反馈箱、团队知识库统一复用 `.reading-grid`（桌面最多 3 列、手机 1 列）+ 右侧正文抽屉。
- **Dense Tables & Sticky Headers**: 宽数据表（如 15 列财务流水、剪辑工分在线表、CRM 矩阵表）必须在自身 `.table-scroll` / `.table-wrap` 容器内横向滚动，表头使用 `position: sticky; top: 0;`。
- **Responsive Breakpoints**: 桌面 `1440×900`、平板 `960px–1180px` 与手机 `390×844`（`≤720px` / `≤760px`）均不得出现页面主体横向溢出。

## Elevation & Depth

本系统默认采用**扁平边框分层（Flat-By-Default）**：卡片、KPI 块、筛选栏与表格容器通过 `1px solid #e2e8f0` 与轻微背景明度差区分层级，仅在浮层交互中使用中性阴影。

### Shadow Vocabulary
- **Subtle Rest (`--shadow-xs`)**: `0 1px 2px rgba(15, 23, 42, 0.04)` — 按钮、输入框与常规卡片的极轻边界。
- **Hover Lift (`--shadow-sm`)**: `0 2px 6px rgba(15, 23, 42, 0.05), 0 1px 2px rgba(15, 23, 42, 0.04)` — 可点击卡片悬停反馈。
- **Overlay / Dialog (`--shadow-md`)**: `0 10px 28px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.05)` — 模态 `<dialog>`、命令面板、筛选浮层与 Toast。
- **Drawer (`--shadow-drawer`)**: `-12px 0 40px rgba(15, 23, 42, 0.12)` — 右侧详情抽屉。

### Named Rules
**The Neutral Shadow Rule.** 阴影只允许使用中性深岩蓝 `rgba(15, 23, 42, ...)`，禁止使用高饱和蓝色或彩色外发光阴影。

## Shapes

- **Radius Scale**: 小控件与按钮统一 `6px–8px`，常规卡片与面板统一 `10px–12px`，模态弹窗统一 `14px`，状态徽章与筛选芯片统一 `999px` 胶囊形。
- **Full Border Strategy**: 状态横幅、公告卡、日历日程块、Toast 与表格列拖拽指示均使用完整 `1px` 边框或柔和语义底色 / 状态圆点，**禁止**使用单边粗彩条（`border-left: 3px~4px solid ...`）。

## Components

### Buttons
- **Shape**: `8px` 圆角（小按钮 `.btn.small` / `.btn-sm` 为 `6px–7px`），最小高度 `36px`（小按钮 `30px`）。
- **Primary**: 实心 `#2563eb` 背景 + `#ffffff` 文字 + `--shadow-xs`（主工作台、财务中心、个人业绩三端完全一致）。
- **Secondary**: `#ffffff` 背景 + `#334155` 文字 + `1px solid #e2e8f0` 边框；悬停切至 `#f8fafc` + `#cbd5e1` 边框。
- **Danger**: `#fef2f2` 底色 + `#b91c1c` 文字 + `#fecaca` 边框。

### Cards / Containers
- **Corner Style**: `10px`（`--radius-md`）或 `12px`。
- **Background & Border**: `#ffffff` 底色配 `1px solid #e2e8f0`，拒绝“卡片套卡片”。
- **Internal Padding**: 面板头 `15px 18px`，KPI 卡片 `14px 16px`，表格首尾列保持 `14px–16px` 左右内边距。

### Inputs & Select Controls
- **Style**: `36px` 最小高度，`8px` 圆角，`1px solid #e2e8f0` 边框，白色底色，输入框光标使用 `#2563eb`。
- **Focus**: 统一 `:focus-visible` `2px solid #2563eb`（`outline-offset: 2px`）。

### Status Pills
- **Style**: `999px` 胶囊圆角，`11.5px–12px` 字号，`600` 字重，`1px` 语义边框配浅色语义底色（绿/琥珀/红/紫/灰）。

## Motion

工作台动效服从 **"The Calm Ledger Desk"** 的高频 `Operate` 节奏：快、轻、跟手、可打断、仅在状态变化需要解释「从哪来、到哪去、是否生效」时出现，禁止弹跳和阻挡手速的慢动画。

### Motion Tokens
- `--dur-instant: 90ms` — 按钮按压回弹（`scale(0.98)`）、开关即时响应
- `--dur-fast: 140ms` — 悬停色变、表格行高亮、页签切换、退场与菜单/提示收起
- `--dur-base: 200ms` — 原生 `<dialog>` / `[popover]` / Toast / 条件区块显现
- `--dur-slow: 260ms` — 右侧抽屉滑入、进度条缩放、主视图切换
- `--dur-pulse: 700ms` — 数值更新、自动保存完成与拖拽落位的柔和脉冲确认
- `--ease-out: cubic-bezier(0.16, 1, 0.3, 1)` — 入场减速曲线（抽屉、弹窗、Toast）
- `--ease-in: cubic-bezier(0.4, 0, 1, 1)` — 退场加速收尾（退场永远快于入场）
- `--ease-standard: cubic-bezier(0.2, 0, 0, 1)` — 控件状态、悬停、色差与进度条过渡

### Motion Rules
- **Compositor-Only**: 严格禁止对 `width` / `height` / `top` / `left` / `margin` / `padding` / `grid-template-columns` 或 `all` 设置过渡；进度条一律用 `transform: scaleX(...)`，浮层统一用 `transform` + `opacity`。
- **Top-Layer Dialog & Popover Transitions**: 全站原生 `<dialog>` 与 `[popover]` 统一使用 `transition-property: opacity, transform, display, overlay` + 独立声明 `transition-behavior: allow-discrete` + `@starting-style`，做到原生进出场平滑且无 JS 状态竞态。
- **Touch & Reduced Motion Guard**: 卡片悬停位移限制在 `@media (hover: hover) and (pointer-events: fine)` 内防止移动端粘滞；四端 CSS 统一在 `@media (prefers-reduced-motion: reduce)` 下抑制空间位移与循环呼吸，缩短时长为柔和透明度过渡（不粗暴 `animation: none` 破坏事件回调）。

## Do's and Don'ts

### Do:
- **Do** 在 `public/style.css`、`public/finance.css`、`public/my.css` 三端保持完全一致的色板变量、主按钮蓝、焦点环与表单控件高度（`36px`）。
- **Do** 保持零第三方 npm 运行时依赖，页内 PDF 预览固定使用本地 `public/pdfjs/`。
- **Do** 在 `/finance/` 保持严格 CSP：禁止内联 `<script>`、禁止内联 `onclick` 等事件属性、禁止 HTML 内联 `style="..."`、禁止外部 CDN。
- **Do** 保持财务表（`finance_*`）与 CRM 状态隔离及独立权限校验，编辑现有客户保留 `crmTab`、`filter`、`query`、`crmFilters` 与 `serviceBreaks` 逻辑。

### Don't:
- **Don't** 在首页或财务汇总首张 KPI 卡片使用大面积深蓝渐变与彩色发光阴影，也不要使用单边 `3px–4px` 粗彩条装饰卡片。
- **Don't** 在浅色背景上使用低于 WCAG AA 4.5:1 的浅灰正文（如 `#64748b` 叠 `#f6f8fb`），辅助说明文字请使用 `#4e5d73`。
- **Don't** 让独立弹窗或抽屉退化为手写 `<div class="modal">` 遮罩，优先使用原生 `<dialog>` 或右侧抽屉。
