# Service CRM 前端架构 v2.0

> 2026-12-11 更新：旧版前端已退役删除（归档 tag `legacy-frontend-final`），React 新版为唯一前端，入口 `index.html` 单入口。下文双入口/旧版并行描述为历史记录。
>
> 2026-12-06 · 前端架构师
> 目标：给 Batch 2/3/4 的 100+ 个后端 API 配一个真正能用的现代前端。
> 现状：旧前端是 1.9MB 单文件 `index.html` + 字符串拼 HTML 的 `prototype-api.ts`（4517 行），
> 没有组件化、没有路由、没有数据层。新功能只有后端 API，没有界面。

## 1. 开源调研结论

| 项目 | Stars | 架构要点 | 借鉴点 |
|---|---|---|---|
| **Twenty** | 61,932 | React 18 + Vite；`twenty-ui` 组件库；`twenty-front` / `twenty-server` 分离；视图 = Table / Kanban / Calendar；元数据引擎驱动 | 视图模式（表格/看板/日历三件套）；组件库分层；每 workspace 独立 schema 的隔离思想 |
| **Refine** | ~30k | Headless core `@refinedev/core` + TanStack Query；`dataProvider` 契约（getList/getOne/create/update/delete）；routerProvider 抽象；UI 适配器可换（Ant Design / MUI / Mantine） | **核心采纳**：业务逻辑与 UI 解耦；所有后端通信走一个 dataProvider；资源（resource）定义路由 |
| **Ant Design Pro** | — | ProLayout（侧边栏 + 顶栏 + 内容区）；ProTable / ProForm；umi 路由 | 布局模式：侧边导航 + 顶栏 + 内容区；表格即页面 |

### 选型决定

- **采用 Refine 的架构模式，不直接引入 Refine 依赖**。原因：
  1. 后端是自研 REST，返回形状不标准（`{ customers }` / `{ leads }` / `{ deals, events }`），Refine 的 Simple REST dataProvider 需要大量适配；
  2. 现有前端 `node_modules` 为空，workspace 根已有 React 19 + Vite 6 + echarts，引入 antd + @refinedev/* 会新增数百 MB 依赖和构建风险；
  3. 团队（大哥）只略懂 HTML，轻量自研组件比 antd 黑盒更容易读、改、修。
- **采用 Twenty 的视图模式**：客户/线索用表格视图，商机用看板视图，仪表盘用图表。
- **采用 Ant Design Pro 的布局**：左侧导航 + 顶部栏 + 内容区。
- **样式**：复用旧 `index.html` 已有的 CSS 变量（`--brand: #be123c` 等），新旧界面视觉一致，零设计成本。

## 2. 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 框架 | React 19 + TypeScript（strict） | 已在 workspace 根安装 |
| 构建 | Vite 6 | 已有配置，只加一个入口 |
| 路由 | 自研 hash 路由（~40 行） | 零依赖；`#/customers` 形式，后端零配置 |
| 数据层 | 自研 `dataProvider` + `useQuery` 缓存 | 仿 TanStack Query：stale-while-revalidate、按 key 失效 |
| 状态 | React Context（Auth）+ 局部 useState | 不引入 Recoil/Jotai，够用 |
| 图表 | echarts 6（已有依赖） | 仪表盘趋势图 |
| 样式 | 原生 CSS + CSS 变量 | 复用旧主题 token，支持换肤变量 |

## 3. 目录结构

```
frontend/
  app.html                  # 新应用入口（Vite 第二入口，旧 index.html 不动）
  vite.config.ts            # build.rollupOptions.input 增加 app.html
  src/app/
    main.tsx                # 挂载点
    app.css                 # 主题变量 + 组件样式
    api.ts                  # dataProvider：fetch 封装 + 资源方法 + 类型
    router.tsx              # hash 路由 hook + 路由表
    store.tsx               # AuthProvider + useQuery 缓存
    components/
      ui.tsx                # Button/Card/Table/Badge/Input/Modal/Spinner/Empty
      Layout.tsx            # 侧边栏 + 顶栏 + 内容区
    pages/
      Dashboard.tsx         # 概览：统计卡 + 趋势图 + 待办
      Customers.tsx         # 客户表格 + 详情抽屉 + 新建
      Leads.tsx             # 线索表格 + 分配
      Deals.tsx             # 商机看板（询盘→已联系→已报价→样品→谈判→成交/丢单）
      Mail.tsx              # 邮件中心：模板列表 + 追踪统计
      Files.tsx             # 文件中心：分类 + 统计
      AiSteward.tsx         # 大内总管对话界面
      Settings.tsx          # 个人设置 + MCP 密钥 + 团队
```

## 4. 关键设计

### 4.1 认证（与旧前端完全一致）
- 同源 Cookie 会话 + `gj_csrf` Cookie；写操作带 `x-csrf-token` 请求头（与旧 `api()` 一字不差）。
- 401 → 清本地用户态 → 跳回旧登录页 `/`。
- 所有 API 调用经 `apiClient`，禁止页面直接 `fetch`。

### 4.2 dataProvider（仿 Refine 契约）
```ts
api.customers.list({ scope })   // GET /api/customers?scope=
api.leads.list()                // GET /api/leads
api.deals.list()                // GET /api/deals
api.aiSteward.chat(text)        // POST /api/ai-steward/chat
api.mailTemplates.list()        // GET /api/mail-templates
api.fileCenter.stats()          // GET /api/file-center/stats
```
每个资源一个方法组，返回已解析的 JSON；新增后端接口时只加方法，不改调用方。

### 4.3 路由
hash 路由：`#/dashboard`、`#/customers`、`#/leads`、`#/deals`、`#/mail`、`#/files`、`#/ai`、`#/settings`。
详情用查询串：`#/customers?id=<id>` 打开抽屉，不新增路由。

### 4.4 视图模式（学 Twenty）
- 表格视图：客户、线索、邮件模板、文件。
- 看板视图：商机按 7 个阶段分列，可拖拽改阶段（第一版用下拉改阶段，拖拽后续）。
- 对话视图：AI 管家。

### 4.5 与旧前端共存与上线路径
1. **并行期**：新应用在 `app.html`，旧 `index.html` 不动；入口页加"试用新版"链接。
2. **切换**：新版跑稳后，把 `app.html` 设为默认入口，旧版保留为 `/legacy.html` 备用。
3. **下线**：旧 `prototype-api.ts` 只在确认无流量后归档。

## 5. API 映射（已核实后端真实形状）

| 页面 | 接口 | 返回 |
|---|---|---|
| 仪表盘 | `GET /api/customers?scope=team`、`GET /api/leads`、`GET /api/deals` | 客户端聚合统计 |
| 客户 | `GET /api/customers?scope=`、`POST /api/customers`、`PATCH /api/customers/:id` | `{ customers, ...counts }` |
| 线索 | `GET /api/leads`、`POST /api/leads/:id/assign` | `{ leads }` |
| 商机 | `GET /api/deals` | `{ deals, events }`，stage ∈ 询盘/已联系/已报价/样品/谈判/成交/丢单 |
| 邮件 | `GET /api/mail-templates` | 模板列表 |
| 文件 | `GET /api/file-center/stats` | 分类统计 |
| AI 管家 | `POST /api/ai-steward/chat`、`POST /api/ai-steward/confirm` | 对话 + 二次确认 |
| 设置 | `GET /api/auth/me` | `{ user }` |

## 6. 设计系统（大哥补充要求，2026-12-06）

> 不要浓重 AI 味；要像真正产品设计师做的。参考 huashu-design、Apple HIG、
> Google Material Design 3、Linear / Vercel。

### 6.1 huashu-design 方法（31,723 Stars，MIT，alchaincyf/huashu-design）
- **先读已有资产再设计**：品牌色 #be123c 与全部基础 token 取自旧 `index.html` 的 `:root`，
  不是凭空编的；缺失的 token 才补。绝不从记忆猜品牌色。
- **反 AI slop**：三版对照盲选的教训是——只加禁令会变得"太规整、太无聊"；
  正确做法是给真实参照（Apple HIG / Material 3 / Linear）+ 看得见的 token，
  让每一处都有出处。
- **6 维度专家评审**（概念一票否决 + 哲学一致性 / 视觉层级 / 细节执行 / 功能性 / 创新性），
  本次交付按下面 5 维度自检（§6.4）。

### 6.2 设计决策（有出处，非臆造）
| 决策 | 出处 | 落点 |
|---|---|---|
| 浅色 + 留白 + 发丝线，无阴影卡片 | Linear / Vercel | 卡片 1px 边框，阴影只在 Modal 用一次 |
| 五档字阶按角色取 | Apple HIG / hex 设计系统规则 | 20/15/14/12/11px，各有固定行高 |
| 8px 网格、4px 基数 | Material Design 3 / huashu 间距规范 | 全部间距取自 --s1..--s7 |
| 字体用系统栈，不引 webfont | Apple HIG | SF Pro / PingFang SC / Microsoft YaHei |
| 一屏一个品牌色填充按钮 | hex 设计系统规则 6 | 主按钮唯一品牌填充，其余中性 |
| 按钮 6px 圆角、卡片 10px、浮层 12px | shadcn/ui + Linear | 拒绝 24px 大圆角（AI 味重灾区） |
| 等宽数字（tabular-nums） | Linear | 金额列不跳动 |
| 描边 SVG 图标，1.5px 线宽 | Linear / Feather | 不用文字形符号画图标，不用 emoji |
| 句首大写、克制用色 | Apple HIG | 状态色只在 Badge 处出现 |

### 6.3 Tokens（`src/app/app.css`）
品牌色与基础 token 沿用旧 `index.html`；新增的只有 hover、focus ring、
等宽数字等缺失项。组件里不写裸色值/裸字号，一律 `var(--*)`。

### 6.4 五维度自检（本次交付）
| 维度 | 结论 |
|---|---|
| 视觉层级 | 页标题 20px / 区块 15px / 正文 14px / 辅助 12px，层级清晰；一屏一个主按钮 |
| 排版 | 系统字体栈；行高 22px 正文；字间距 -0.01em~-0.02em 标题微收 |
| 颜色 | 单一品牌色 #be123c；语义色只在状态 Badge；中性灰三档 |
| 间距 | 4px 基数、8px 网格；内容区 24px、卡片内 16px、行高 44px 表格 |
| 交互 | hover 120ms ease；focus 3px ring；按钮 disabled 降透明度；危险操作二次确认 |

## 7. 待后续（本次不做）

- 前端 MySQL 持久化是后端的事，与前端无关；前端只调 API。
- 拖拽看板、echarts 以外的高级图表、移动端适配。
- 把旧 1.9MB `index.html` 的全部历史页面迁移到新应用（按页面逐个搬，先搬高频的 8 个）。
- 上线前在有真实后端的机器上走一遍登录→各页面的冒烟测试（本机无运行后端，只能做构建校验）。
