# 两个未建模块的建造方案：本月回款/待收款、待审核成员

> 状态：只调查、不写代码。等大哥点头再开工。
> 日期：2026-12-08。调查人：协调员（子 Agent）。
> 背景：这两个模块在 H4 没建成，不是不想建，是后端没有它们要的数据——
> 订单没记“钱到账了没有”，成员没有“等审批”这一步。这份方案就是把缺的数据补上。

---

## 一、本月回款 / 待收款（month-collections）

### 先讲白话

打个比方：订单现在像一张**送货单**，上面写了“总共多少钱、付款方式写了什么字（比如 T/T 100% in advance）、做到第几步了”，但**没写“客户的钱到底打过来没有、打了多少、哪天打的”**。

里程碑里“30% 订金到账”“尾款到账”那两个名字，只是 checklist 上的步骤名——像在纸上打个勾，勾打了不代表钱真到账了，也不带金额和日期。所以现在没法算“这个月回了多少钱、还有多少钱没回”。

提成里有个 `basisType: "receipt"`（按回款算提成），别误会：那只是手工填的一个标记 + 一个手填的日期，后面没有一张真实的回款记录表撑着，不能拿来当回款数据用。

### 已核实的现状（都对过代码，不是猜的）

- 订单表 `orders`（`backend/src/mysql-store.ts` 第 3597 行起，`CREATE TABLE` 全量列出）：
  有 `amount`（订单总额）、`payment_term VARCHAR(255)`（付款方式，自由写的字符串，默认值 `'T/T 100% in advance'`）、`milestone_index INT`、日期字段 `confirmed_at / shipped_at / delivered_at / completed_at / cancelled_at / expected_ship_at`、`created_at / updated_at`。
  **没有**已回款金额、回款日期、收款状态这三类字段，也**没有**收款记录表。
- `paymentTerm`（`backend/src/types.ts` 第 696 行、`backend/src/routes/orders.ts` 第 357/443 行）：`z.string().max(255)`，纯字符串，写什么都行，不校验、不参与计算。
- 里程碑（`frontend/src/app/pages/Orders.tsx` 第 86 行，`backend/src/types.ts` 第 4599 行注释）：
  7 步固定流程：`合同签订 → 30% 订金到账 → 生产开始 → 生产完成 → 质检通过 → 发货 → 尾款到账`，`milestoneIndex` 0–7（0 未开始，7 全部完成）。推进只改一个数字（`orders.ts` 第 503 行 `PATCH` 只写 `milestoneIndex`），**不记时间**——所以“订金哪天到的”从里程碑里推不出来。
- 全库搜 `receivedAmount / paidAmount / amountPaid / 回款 / 收款`：命中的全是无关项（集成制品的 `receivedAt`、表单线索的 `lastReceivedAt`、单据 OCR 关键词“收款银行”），没有一处是回款数据字段。也没有 `payment` / `collection` / `receipt` 相关的路由文件。
- 现有订单接口（`backend/src/routes/orders.ts`）：`GET /api/orders/summary`（已有按月、按币种汇总订单总额的写法，可复用思路）、`GET /api/orders`（列表）、`GET /api/orders/:id`、导出。没有回款汇总接口。

### 最小设计（二选一）

#### 方案 A：给订单加两个字段（便宜，但算不准）

- `orders` 表加 `received_amount`（累计已回款金额）+ `last_received_at`（最后一次回款日期）。
- 优点：改动最小，不用新表；订单页直接改两个数就能记。
- 缺点（致命）：**算不准“本月回了多少”**。一笔订单订金 11 月到、尾款 12 月到，只有一个“最后回款日期”分不开两笔钱；一笔订单回款超过两次也记不全。模块名字叫“本月回款”，按月归属是核心口径，这个方案交不出准确的月数。

#### 方案 B：新建收款记录表（推荐）

- 新建 `payment_records` 表，一行就是一笔真实回款：`id / order_id / customer_id / amount / currency / received_at（到账日期）/ kind（订金 deposit / 尾款 final / 其他 other）/ note（备注）/ recorded_by（记账人）/ team_id / created_at`。
- 模块数据口径（按这个算，不编造）：
  - **本月已回款** = `received_at` 落在本月的全部记录，按币种求和（多币种时分币种列，不硬折成一种货币，除非大哥定折算规则）。
  - **待收款** = 未取消订单的 `订单总额 − 该订单累计已回款` 求和；已完成且已结清的订单待收款为 0。
  - 每行挂：金额、到账日期、对应订单（单号 + 客户名）、种类（订金/尾款）、记账人。点行跳订单详情。
- 优点：每月回款算得准；一笔订单多次回款、订金尾款分开都记得住；以后对账、导出都有据可查。
- 代价：多一张表 + 一个记回款的入口（订单详情页或订单行内操作加“记回款”按钮），比方案 A 多半天到一天的活。

### 要改的文件清单（方案 B）

| 层 | 文件 | 改什么 |
|---|---|---|
| 后端类型 | `backend/src/types.ts` | 加 `PaymentRecord` 类型；`Order` 不用动 |
| 后端存储 | `backend/src/mysql-store.ts` | `payment_records` 建表（照 `orders` 的 `ensureColumn` / `replaceRows` 模式）+ 读写 |
| 后端接口 | `backend/src/routes/orders.ts` 或新建 `backend/src/routes/payments.ts` | `POST /api/orders/:id/payments`（记一笔）、`GET /api/collections/summary?month=`（本月已回款 + 待收款汇总）、列表/删除（删错账用）；全部 `requireAuth` + `teamId` 隔离 |
| 前端模块 | `frontend/src/app/components/MonthCollections.tsx`（新建） | 照 `CommissionPending.tsx` 写法，复用汇总接口；最多 5 行 + “查看全部” |
| 前端接线 | `frontend/src/app/modules/dashboard-layout.ts`、`frontend/src/app/pages/Dashboard.tsx` | MODULES 加 `month-collections`（roles 待定，见下）、render 加一个 case |
| 前端入口 | `frontend/src/app/pages/Orders.tsx` | 订单详情/行内加“记回款”按钮，不然数据永远录不进来 |

### 需要大哥拍板的问题

1. 订金是不是固定 30%？里程碑名字写着 30%，但代码里没任何地方强制这个比例——是固定 30%，还是每单不一样？
2. 多币种怎么合计？分币种各列一行，还是统一折成人民币（按哪个汇率、哪天）？
3. 待收款包不包括已取消的订单？已完成但还没结清的订单算不算？
4. 谁能记回款？只财务，还是销售也能记自己单子的回款？记错了谁能改、谁能删？
5. 模块给谁看？建议跟“佣金待结算”一样（finance / admin / super_admin），要不要这样定？
6. 回款日期按银行到账日，还是登记日？（两者差几天，会影响“本月”归属。）

---

## 二、待审核成员（pending-members）

### 先讲白话

现在建成员是**一步到位**：管理员填完名字密码一点保存，这个人立刻就能登录干活，中间没有“先申请、等老板点头”这一步。账号只有两种状态——“在用”和“已停用”，没有第三种。

要做的事就是加一个中间态：新成员先是“待审核”，批了才能进门，驳了就进不来。

### 已核实的现状（都对过代码，不是猜的）

- 建成员一步到位（`backend/src/routes/iam.ts` 第 501 行起，`POST /api/accounts`）：建完直接 `status: "active"`，入参里根本没有 status 这一项；`PATCH /api/accounts/:id` 只允许 `status: "active" | "disabled"`。
- `User.status` 只有两种（`backend/src/types.ts` 第 439 行）：`"active" | "disabled"`。
- 成员管理页（`frontend/src/app/pages/Members.tsx`）：表单只给“在用 / 已停用”两个选项（第 334–336 行），列表只有“停用 / 启用”切换（第 171/268 行），全文没有待审核、邀请相关的入口。新建默认 `status: "active"`（第 51 行）。
- **关键点：登录天生会拦住待审核的人，不用另写拦截。** 登录只找 `status === "active"` 的账号（`backend/src/routes/auth.ts` 第 97–100 行），会话刷新同样要求 active（第 53 行）。所以只要把新成员设成 `pending`，他就登不进——这一步是现成的。
- 别混用：IAM 底层 `tenant_memberships` 表里有个 `invited` 状态（`backend/src/iam/iam-foundation.ts` 第 223 行），但那是平台多租户的底层机制，没有任何面向用户的邀请流程（路由层查不到 `invited` 的写入），**不能直接拿来当成员审批用**。
- 现成的审批流引擎存在（`backend/src/iam/approval-service.ts`）：审批实例有 `draft / running / approved / rejected / withdrawn / cancelled / failed` 状态，审批待办模块（`approval-tasks`）就在用它。可以复用，但比轻量方案重。
- 谁能建成员：`canManageAccounts` = 有 `member.manage` 权限（`backend/src/auth.ts` 第 626 行）；`canManageRole` 规定只有 super_admin 能建 admin（每团队限一名），其他管理员只能建销售/主管。成员管理页路由 `allowedRoles` 是 super_admin / admin / manager（`frontend/src/app/router.tsx` 第 91 行）。

### 最小设计（二选一）

#### 方案 A：轻量状态 + 批准/驳回接口（推荐）

- `User.status` 加一种：`"active" | "disabled" | "pending"`（只改类型，不用给 users 表加列）。
- 建成员时默认 `pending`（或加一个“需审批”开关，默认开——见待拍板问题 2）。
- 加两个接口：`POST /api/accounts/:id/approve`（pending → active）、`POST /api/accounts/:id/reject`（pending → 驳回；驳回后是删除还是留着改完再提，见待拍板问题 4）。
- 成员管理页加“待审核”列表（在现有页里加一个分类/标签页，不用新开页面），批/驳按钮放行内。
- 登录拦截：现成的（见上），不用改。
- 优点：改动最小，概念只有一个新状态；缺点：没有审批流的催办、撤回、审批记录这些花活——但成员审批本来也不需要。

#### 方案 B：复用现有审批流引擎

- 建成员申请走一条审批流（`approval-service` 建实例，审批人按工作流节点批），批完自动把账号从 pending 转 active。
- 优点：审批记录、催办、撤回全是现成的，以后别的审批也能复用同一套；缺点：要配工作流、走好几张表，第一次接起来比方案 A 重不少。

### 要改的文件清单（方案 A）

| 层 | 文件 | 改什么 |
|---|---|---|
| 后端类型 | `backend/src/types.ts` | `User.status` 加 `"pending"` |
| 后端接口 | `backend/src/routes/iam.ts` | `POST /api/accounts` 默认建 `pending`；加 approve / reject 两个端点（权限见待拍板问题 1）；`PATCH` 的 status 枚举同步加 pending（只允许管理员把 pending 改回 active，等于批准——二选一，别两套并存） |
| 后端登录 | `backend/src/routes/auth.ts` | 不用改（只认 active，pending 自动拦） |
| 前端页面 | `frontend/src/app/pages/Members.tsx` | 加“待审核”列表 + 批/驳按钮；表单 status 选项加“待审核” |
| 前端接线 | `frontend/src/app/modules/dashboard-layout.ts`、`frontend/src/app/pages/Dashboard.tsx` | MODULES 加 `pending-members`（roles 待定：建议 super_admin / admin，跟成员管理页入口一致，见待拍板问题 5）；render 加一个 case |
| 前端组件 | `frontend/src/app/components/PendingMembers.tsx`（新建） | 照 `PoolPending.tsx` 写法：待审核成员按申请时间倒序，最多 5 行，点行跳成员管理页 |

### 需要大哥拍板的问题

1. 谁能批成员？只 super_admin，还是 admin 也能批？（建议：跟“谁能建 admin”对齐——super_admin 批全部，admin 只能批销售/主管？还是都放给 super 一个人？）
2. 是不是所有新成员都要审批？还是加一个开关（比如销售要批、财务不用批）？默认建完是 pending 还是 active？
3. 申请人从哪来？是管理员在成员管理页里建（建完等批），还是新成员自己在登录页点“申请加入”？（现在系统明确写着“不允许外部注册，请联系管理员内部开通账号”，自助申请等于改这条规矩。）
4. 驳回后账号怎么办？直接删除，还是留着让申请人改完再提？
5. 模块给谁看？建议 super_admin / admin（跟成员管理页入口一致），要不要这样定？
6. 要不要通知审批人？批了/驳了要不要告诉申请人（站内信、飞书、企微，还是都不用）？

---

## 三、两个模块的共性

- 仪表盘的角色过滤不用动：H1 的 `roles` 元数据机制复用，新模块只要在 `MODULES` 里写好 roles，模块库、配置页、渲染、加回四处自动按角色过滤。
- 两个模块的 roles 目前都还是**建议值**，不是决定——等大哥先定上面 11 个问题（回款 6 个 + 成员 5 个），再开工写代码。
- 工作量估计（只供参考，不作承诺）：回款方案 B 约等于 H2 一个批的量（新表 + 3 个接口 + 1 个模块 + 1 个记账入口）；成员方案 A 比 H4 还小（一个状态 + 两个接口 + 一页一模块）。
