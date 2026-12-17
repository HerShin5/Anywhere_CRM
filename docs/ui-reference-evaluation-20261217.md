# 前端参考仓评估（2026-12-17）

范围：昨晚给的 stringers + 15 个前端仓库清单（Playwright、Taste Skill、shadcn/ui、
Motion、UI UX Pro Max、Sonner、Penpot、Impeccable、Lucide、Storybook、
Emil Kowalski Skills、Tailwind、Magic UI、Radix、Floating UI）。
口径：已有自研 UI 不推翻；扁平干净、无立体阴影、重点清楚；动效适配才加；
不盲目全装，只小步落地能验证的。

## 先说现状（很多已经在用了）

- 已装在用：Tailwind、Lucide（lucide-react）、Playwright（@playwright/test）、
  Radix 三件（checkbox/label/slot，登录页）、shadcn 同款地基
  （cva + clsx + tailwind-merge，login-ui 按件抄的 button/input/checkbox/label）。
- 已有自研等价物：Toast（Sonner 式堆叠+离场）、Modal 焦点陷阱/Esc 栈/dirty 守卫、
  DatePicker 浮层翻转、全局 prefers-reduced-motion、按钮按压 scale(0.97)、
  动效 token（--motion-fast 等）。这些再装库等于换一套重做，不值得。

## 逐个判断

| 仓库 | 判断 | 理由 |
| --- | --- | --- |
| stringers | 不装、不借代码 | iOS 独立 App 全家桶：SwiftUI/Expo 动效、付费墙、ASO、App Store 预检、520k App 数据 MCP。跟网页 CRM 不对口；唯一可借的是「DESIGN.md 数值化规范+反 AI 味」思路，咱们已有 app.css token 与扁平口径，不需要再引一套。装它还要 API key。 |
| Playwright | 已在用 | 前端 e2e 已声明；继续按需补用例即可，不新增。 |
| Taste Skill / UI UX Pro Max | 只当检查清单 | 审美/规范类 skill，价值在评审口径不在代码；已用扁平、重点清楚、状态不只靠颜色等口径落地，不装进仓库。 |
| shadcn/ui | 按件抄（已在做） | 本质是 Radix+Tailwind 的复制式组件；缺哪件抄哪件改成站内 token，不整套引入、不换主题体系。 |
| Motion（原 Framer Motion） | 不装 | 现有 CSS 动效+View Transition 已覆盖；引动画库会涨包、且容易滑向花哨，与扁平克制冲突。复杂手势动画真出现再评估。 |
| Sonner | 不装，借行为 | 自研 Toast 已有堆叠/离场/动作按钮；借「悬停/聚焦暂停自动消失」这一条已落地（见下）。 |
| Penpot | 不碰 | 设计工具，不是代码依赖；团队没有 Penpot 协作流，引入只多一个要维护的系统。 |
| Impeccable | 借查错口径 | 用它查：点击热区、焦点可见、状态齐全（hover/focus/disabled）、不只靠颜色。本批据此补了 toast 关闭热区与焦点环。 |
| Lucide | 已在用 | lucide-react 已是图标来源；注意自研 icons.tsx 与之并存，后续新图标优先 Lucide、逐步收敛，不本批大换。 |
| Storybook | 不碰 | 组件多但页面型为主，维护 stories 成本高、收益低；真要组件画廊先用现有页面巡检。 |
| Emil Kowalski Skills | 借动效口径 | 已落地过按压反馈/减动效；本批补「不 transition-all，只过渡真变化的属性」（登录输入框）。 |
| Tailwind | 已在用 | 与 app.css 变量并存是既定现状，不本批统一。 |
| Magic UI | 不碰 | 营销向炫效组件（跑马灯/光晕/粒子），与 CRM 高密度工作台、扁平克制相反。 |
| Radix | 扩用行为、不急装包 | 已装三件；菜单键盘口径（↑↓/Home/End、Esc 还焦点、触发键送焦点进菜单）本批用自研小函数补齐，没装 dropdown-menu 包。等真出现复杂子菜单/右键菜单再装对应 Radix 件。 |
| Floating UI | 借 flip+shift 口径、不装包 | 日期面板/阶段菜单已有手写翻转，缺的是矮窗口夹边；本批抽纯函数 floatingPanelPosition 统一。浮层种类再多（tooltip/popover 满天飞）时再装 @floating-ui/react。 |

## 本批落地（分支 feat/ui-reference-small-wins-20261217，零新依赖）

1. Radix/shadcn 菜单键盘：顶栏主题/铃铛/头像菜单与商机阶段菜单支持
   触发按钮 ↓/↑ 打开并送焦点进菜单、菜单内 ↑↓ 循环、Home/End 跳首尾；
   阶段菜单 Esc/选定后焦点还给触发按钮；铃铛键盘打开同样拉最近通知。
2. Floating UI flip+shift：`floatingPanelPosition` 纯函数统一日期面板与阶段菜单定位，
   矮窗口上下都放不下时夹回视口内，底部按钮不再溢出屏幕点不到。
3. Sonner/Emil/Impeccable 小修：Toast 悬停/键盘聚焦暂停自动消失、移开再计时
   （错误仍不自动消失）；toast 关闭按钮热区放大到 28px 并补焦点环；
   登录输入框去 transition-all、去 shadow-sm 改扁平（与 checkbox 同口径）。

验证：frontend test 过（self-test 257 项，含本批纯函数与接线断言）、
frontend build 过。未做登录态真点验收，未部署（见 AGENTS.md 记录行）。

## 后续真值得再看的（不在本批）

- 图标收敛：icons.tsx 自研图标逐步换 Lucide，减少两套并存。
- 若出现 tooltip/popover 普遍需求，再评估 @floating-ui/react 或 Radix Tooltip/Popover 按件装。
- Playwright e2e 补菜单键盘与浮层贴边用例（本批先用纯函数+接线断言锁住）。
