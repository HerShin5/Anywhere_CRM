/**
 * 仪表盘布局 · 模块注册表（F1 网格模型，2026-12-08；F3 清理旧两列模型）
 * ---------------------------------------------------------------
 * 仪表盘有哪些模块、每个模块默认开不开、默认放在 12 列画布的哪个格子、
 * 中文名和说明，以及 localStorage 读写 + 实时跟随事件，都定在这里。
 * 配置页（ModuleConfig.tsx）与 useDashboardLayout.ts 按这里的 id 与函数名来，不许擅自改名。
 *
 * 布局模型（12 列静态网格）：
 * 每个模块一个格子 rect = { x, y, w, h }（格子数，x/y 从 0 起；x + w ≤ 12）。
 * 渲染见 Dashboard.tsx（.dash-grid / .dash-cell），样式见 app.css。
 * 拖拽 / 编辑模式见 dashboard-grid-drag.ts 与 useDashboardGridDrag.ts。
 *
 * 唯一事实来源是 items；DashboardLayout 只有 { version: 2, items }，
 * 不再有旧两列模型的 modules / ratio / col 派生字段（F3 已随 D1 / D2 旧文件一起删）。
 *
 * 默认布局（= 现在 V2 的样子，12 列画布）：
 *   kpi    整行置顶            { x: 0, y: 0, w: 12, h: 1 }
 *   trend  左列上              { x: 0, y: 1, w: 8,  h: 2 }
 *   clock  右列上（比趋势高）  { x: 8, y: 1, w: 4,  h: 3 }
 *   funnel 左列下              { x: 0, y: 3, w: 8,  h: 2 }
 *   feed   右列下              { x: 8, y: 4, w: 4,  h: 2 }
 *   todos / leads / followups / memos 默认关闭、默认 rect { x: 0, y: 0, w: 4, h: 2 }
 *   （启用时由模块库放进第一个空位，此处只给默认值）。
 *   H2 批 8 个新模块（today-followups / whatsapp-pending / my-deals /
 *   pending-shipments / my-performance / today-leads / finder-leads /
 *   form-leads）同样默认关闭、默认 rect { x: 0, y: 0, w: 4, h: 2 }。
 *   H3 批 6 个新模块（perf-ranking / pool-pending / approval-tasks /
 *   today-reports / month-customers / s-customers）同样默认关闭、默认
 *   rect { x: 0, y: 0, w: 4, h: 2 }，只对 manager / admin / super_admin 可见。
 *   H4 批 2 个新模块（commission-pending / system-status）同样默认关闭、
 *   默认 rect { x: 0, y: 0, w: 4, h: 2 }：commission-pending 只对
 *   finance / admin / super_admin 可见，system-status 只对 super_admin 可见。
 *   4B-1 批 1 个新模块（month-collections）同样默认关闭、默认
 *   rect { x: 0, y: 0, w: 4, h: 2 }，只对 finance / admin / super_admin 可见。
 *   4B-2 批 1 个新模块（pending-members）同样默认关闭、默认
 *   rect { x: 0, y: 0, w: 4, h: 2 }，只对 admin / super_admin 可见。
 *
 * 迁移（loadDashboardLayout）：
 * - 存里是 version === 2 的网格布局：按项校验（id 合法、rect 四个数为整数且
 *   w/h 在 1..12、x 在 0..11、x + w ≤ 12、y ≥ 0，非法项回落该模块默认 rect；
 *   缺失模块按默认顺序补齐；未知 id 丢弃；坏 JSON / 非数组回整份默认）。
 *   已开启模块里若有 w < minW 的存量窄卡（G1 之前被压扁的卡），加载时自动
 *   修好（G2：repairNarrowRects），修过就把痊愈的布局写回 localStorage，
 *   没改动不写，别无故刷存储。
 * - 存里是老布局（modules 数组，含 col / ratio / width 字段）：先按原有的
 *   migrateLegacyWidth 把 width → col，再 col → rect（full → x: 0, w: 12；
 *   left → x: 0, w: 8；right → x: 8, w: 4；高度 trend 2、clock 3、其余 2、
 *   kpi 1；y 按原列内顺序往下排，维护 leftY / rightY 两个游标）；
 *   ratio 字段迁移时直接丢弃（网格时代不用）。迁移后 save 写回新格式。
 *   下面 migrateLegacyModules 里读 legacy 记录的 col / width，
 *   是读老用户存量数据的唯一例外，新模型里没有任何 col / ratio 字段。
 *
 * 写法复用 modules/themes.ts 的配置机制与持久化思路（读不到 / JSON 坏了 /
 * 某个 id 或 rect 不合法时按项回落默认值，不抛错；localStorage 不可用时同样回落），
 * 但键名与事件名另起，不与 "anywhere-module-config" 打架。
 *
 * localStorage 键名固定 "anywhere-dashboard-layout"。
 * 事件名固定 "anywhere-dashboard-layout-changed"（applyDashboardLayout 发出，
 * useDashboardLayout.ts 订阅；storage 事件负责跨标签页同步）。
 * 开机不需要额外应用：Dashboard 挂载时 useDashboardLayout 初始值就是 loadDashboardLayout()。
 *
 * 角色可见性（H1，2026-12-08）：DashboardModuleMeta.roles 是唯一事实来源，
 * isModuleVisibleToRole / visibleModulesForRole 共用；渲染、模块库、配置页
 * 三处只隐藏、只过滤，不删除——不可见模块的 rect 与 enabled 原样留在
 * 存储里（load / save / normalize 都不丢弃），角色变了能回来。
 */

/**
 * G2：加载时修复存量窄卡，要用 dashboard-grid-drag.ts 的 repairNarrowRects
 * （它内部用 nearestFreeRect 找最近空位）。这形成 layout ↔ drag 的循环引用，
 * 但两边只在函数体内用对方的导出，模块顶层不执行对方的代码（本文件顶层只建
 * DEFAULT_BY_ID，drag 顶层只有常量），ESM / 打包器下是安全的；
 * 不要在模块顶层调用对方的函数。
 */
import { repairNarrowRects } from "./dashboard-grid-drag";

/* ============ id 类型 ============ */
export type DashboardModuleId = "kpi" | "trend" | "clock" | "funnel" | "feed" | "todos" | "leads" | "followups" | "memos" | "today-followups" | "whatsapp-pending" | "my-deals" | "pending-shipments" | "my-performance" | "today-leads" | "finder-leads" | "form-leads" | "perf-ranking" | "pool-pending" | "approval-tasks" | "today-reports" | "month-customers" | "s-customers" | "commission-pending" | "system-status" | "month-collections" | "pending-members";

/** 网格格子：格子数，x / y 从 0 起；x + w ≤ 12，w / h 在 1..12。 */
export interface GridRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardModuleEntry {
  id: DashboardModuleId;
  enabled: boolean;
  rect: GridRect;
}

/** 改大小的三档尺寸预设（编辑模式用）：小 2×2、中 3×4、大 4×4（格子数）。 */
export const GRID_SIZE_PRESETS: readonly { label: string; w: number; h: number }[] = [
  { label: "小", w: 2, h: 2 },
  { label: "中", w: 3, h: 4 },
  { label: "大", w: 4, h: 4 },
];

export interface DashboardLayout {
  version: 2;
  items: DashboardModuleEntry[];
}

function cloneDefaultLayout(): DashboardLayout {
  return {
    version: 2,
    items: DEFAULT_DASHBOARD_LAYOUT.items.map((m) => ({ ...m, rect: { ...m.rect } })),
  };
}

/* ============ 模块元数据（给配置页用） ============ */

/**
 * 仪表盘角色（H1，2026-12-08）：与后端 Role 联合类型同值
 * （backend/src/types.ts 第 3 行），前端 user.role 是 string，这里只认这 5 个。
 * 老板 = super_admin = 大哥本人；销售主管按 manager 算。
 */
export type DashboardRole = "sales" | "manager" | "admin" | "finance" | "super_admin";

/** 全部 5 个角色（给路由 allowedRoles 这类要写全名单的地方用）。 */
export const ALL_DASHBOARD_ROLES: readonly DashboardRole[] = [
  "sales",
  "manager",
  "admin",
  "finance",
  "super_admin",
];

export interface DashboardModuleMeta {
  id: DashboardModuleId;
  label: string;
  hint: string;
  /**
   * 最小宽度（格子数，G1，2026-12-08）：卡片再怎么拖、再怎么缩也不会窄过它。
   * kpi 固定 12 格整行、不参与改大小，这里写 12 只是“它就是这么宽”。
   * 其余列表类模块 4 格才放得下标题与内容；世界时间 2026-12-09 从 3 格
   * 提到 4 格（时钟样式设计 §4.3：3 格时表盘一行只能放 2 个、翻页 1 个，
   * 内宽 354px 下 150px 表盘已很挤，4 格是体面下限）。
   */
  minW: number;
  /**
   * 可见角色（H1，2026-12-08）：角色决定能看到哪些模块，是唯一事实来源。
   * - 通用（全部 5 个角色）：kpi、clock、todos、memos、feed。
   * - 销售（sales / manager / admin / super_admin，不含 finance）：
   *   trend、funnel、leads、followups，以及 H2 批 6 个新模块
   *   today-followups、whatsapp-pending、my-deals、pending-shipments、
   *   my-performance、today-leads。
   *   （H2 另 2 个 finder-leads、form-leads 在 2B 后改成仅 super_admin，见下。）
   * - 销售主管（manager / admin / super_admin，不含 sales / finance）：
   *   H3 批 6 个新模块 perf-ranking、pool-pending、approval-tasks、
   *   today-reports、month-customers、s-customers。
   * - 财务（finance / admin / super_admin，不含 sales / manager）：
   *   H4 批 commission-pending（佣金待结算）；4B-1 批 month-collections
   *   （本月回款 / 待收款）。
   * - 管理员（admin / super_admin，不含 sales / manager / finance）：
   *   4B-2 批 pending-members（待审核成员）。
   * - 超级管理员专属（super_admin）：H4 批 system-status（系统状态），
   *   2B 批 finder-leads（搜客新线索）、form-leads（表单线索）。
   *   这是第一个 super 专属模块；H1 行里“admin 暂见全部”的暂定假设到此
   *   结束——admin 见除 3 个 super 专属模块外的全部 24 个，super_admin 见全部 27 个。
   * - admin 的范围：大哥 2026-12-08 拍板 1A——就按暂定（除 super 专属模块
   *   之外全部模块）。2B 后 super 专属模块有 3 个（system-status、
   *   finder-leads、form-leads），4B-2 后模块总数 27 个，所以 admin 见 24 个，
   *   super_admin 见全部 27 个。
   * super_admin 见全部是 roles 里含 super_admin 实现的，没有特殊分支。
   */
  roles: DashboardRole[];
}

export const MODULES: DashboardModuleMeta[] = [
  { id: "kpi", label: "KPI 概览", hint: "客户总数 / 线索总数 / 进行中商机 / 在途金额四张瓦片", minW: 12, roles: ["sales", "manager", "admin", "finance", "super_admin"] },
  { id: "trend", label: "新增线索趋势", hint: "近 6 个月每月新增线索数，柱状 / 曲线样式走模块化配置", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "clock", label: "世界时间", hint: "上海 / 香港 / 迪拜 / 伦敦 / 纽约 / 洛杉矶 6 个城市时间", minW: 4, roles: ["sales", "manager", "admin", "finance", "super_admin"] },
  { id: "funnel", label: "本月获客漏斗", hint: "本月流量 5 步：线索 → 已联系 → 报价中 → 谈判 → 成交", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "feed", label: "最新动态", hint: "商机阶段变化与跟进记录，超过 5 条时每 5 秒轮换一条", minW: 4, roles: ["sales", "manager", "admin", "finance", "super_admin"] },
  { id: "todos", label: "今日待办", hint: "今天到期或已逾期的待办，按截止日排序，最多 5 行", minW: 4, roles: ["sales", "manager", "admin", "finance", "super_admin"] },
  { id: "leads", label: "最新线索", hint: "本月新线索按智能评分取前 5 条，公司名 + 分数", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "followups", label: "跟进提醒", hint: "今天到期或已逾期的跟进提醒，按到期日排序，最多 5 行", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "memos", label: "备忘录", hint: "最近的备忘，置顶优先，再按更新时间倒序，最多 5 条", minW: 4, roles: ["sales", "manager", "admin", "finance", "super_admin"] },
  { id: "today-followups", label: "今日待跟进", hint: "今天要做的跟进动作：到期提醒与跟进类待办的并集去重，按到期日排序，最多 5 行", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "whatsapp-pending", label: "WhatsApp 待回复", hint: "未读的 WhatsApp 会话，按最后消息时间倒序，最多 5 条", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "my-deals", label: "我的进行中商机", hint: "我名下未成交未丢单的商机，按金额倒序，最多 5 条", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "pending-shipments", label: "待发货订单", hint: "里程碑未到发货步且未取消未完成的订单，按预计发货日排序，最多 5 条", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "my-performance", label: "本月我的业绩", hint: "本月我名下的提成单：成交额与提成", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "today-leads", label: "今日新增线索", hint: "今天新增的线索，按创建时间倒序，最多 5 条", minW: 4, roles: ["sales", "manager", "admin", "super_admin"] },
  { id: "finder-leads", label: "搜客新线索", hint: "本月搜客发现的新线索，按发现时间倒序，最多 5 条", minW: 4, roles: ["super_admin"] },
  { id: "form-leads", label: "表单线索", hint: "表单提交的线索，按提交时间倒序，最多 5 条", minW: 4, roles: ["super_admin"] },
  { id: "perf-ranking", label: "本月业绩排行", hint: "本月各业务员按成交额排前 5 名，名次 + 人名 + 成交额", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "pool-pending", label: "公池待认领", hint: "公池里待认领的客户，按进入公池时间倒序，最多 5 条", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "approval-tasks", label: "审批待办", hint: "待审批的事项，按提交时间倒序，最多 5 条", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "today-reports", label: "今日日报", hint: "今天提交的日报，按提交时间倒序，最多 5 条", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "month-customers", label: "本月新增客户", hint: "本月新认领的客户（Customer 无 createdAt，以认领时间为准），按认领时间倒序，最多 5 条", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "s-customers", label: "S 级客户", hint: "等级为 S 的客户，按最近更新倒序，最多 5 条", minW: 4, roles: ["manager", "admin", "super_admin"] },
  { id: "commission-pending", label: "佣金待结算", hint: "本月未锁定的提成单，按提成金额倒序，最多 5 条", minW: 4, roles: ["finance", "admin", "super_admin"] },
  { id: "system-status", label: "系统状态", hint: "后端服务、存储模式与获客队列状态（无 MySQL 单独连通性字段，不编造）", minW: 4, roles: ["super_admin"] },
  { id: "month-collections", label: "本月回款 / 待收款", hint: "本月银行到账的回款与未取消订单的待收款，按币种分列，最多 5 行", minW: 4, roles: ["finance", "admin", "super_admin"] },
  { id: "pending-members", label: "待审核成员", hint: "待审核的新成员，按申请时间倒序，最多 5 行", minW: 4, roles: ["admin", "super_admin"] },
];

/**
 * 该角色能不能看到这个模块（H1，2026-12-08）：只查 MODULES 的 roles，
 * 仪表盘渲染、模块库、配置页三处过滤共用这一个函数。
 * 未知角色 / 空角色一律看不见（默认藏起来，不默认放行）；
 * super_admin 见全部是 roles 含 super_admin 实现的，没有特殊分支。
 */
export function isModuleVisibleToRole(id: DashboardModuleId, role: string | null | undefined): boolean {
  if (!role) return false;
  return MODULES.find((m) => m.id === id)?.roles.includes(role as DashboardRole) ?? false;
}

/**
 * 该角色可见的全部模块元数据（H1，2026-12-08）：按 MODULES 的顺序返回，
 * 模块库与配置页按这个列。未知 / 空角色返回空数组。
 */
export function visibleModulesForRole(role: string | null | undefined): DashboardModuleMeta[] {
  if (!role) return [];
  return MODULES.filter((m) => m.roles.includes(role as DashboardRole));
}

/**
 * 按 id 查最小宽度（G1，2026-12-08）：拖拽改大小、尺寸预设、G2 修复共用这一个
 * 事实来源，不许各处手写散落的数字。未知 id 回落 1（不拦旧数据）。
 */
export function getModuleMinW(id: DashboardModuleId): number {
  return MODULES.find((m) => m.id === id)?.minW ?? 1;
}

/* ============ 默认布局（= 现在 V2 的样子，12 列画布） ============ */
const DEFAULT_ITEMS: DashboardModuleEntry[] = [
  { id: "kpi", enabled: true, rect: { x: 0, y: 0, w: 12, h: 1 } },
  { id: "trend", enabled: true, rect: { x: 0, y: 1, w: 8, h: 2 } },
  { id: "clock", enabled: true, rect: { x: 8, y: 1, w: 4, h: 3 } },
  { id: "funnel", enabled: true, rect: { x: 0, y: 3, w: 8, h: 2 } },
  { id: "feed", enabled: true, rect: { x: 8, y: 4, w: 4, h: 2 } },
  { id: "todos", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "leads", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "followups", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "memos", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "today-followups", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "whatsapp-pending", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "my-deals", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "pending-shipments", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "my-performance", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "today-leads", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "finder-leads", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "form-leads", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "perf-ranking", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "pool-pending", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "approval-tasks", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "today-reports", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "month-customers", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "s-customers", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "commission-pending", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "system-status", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "month-collections", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
  { id: "pending-members", enabled: false, rect: { x: 0, y: 0, w: 4, h: 2 } },
];

export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  version: 2,
  items: DEFAULT_ITEMS.map((m) => ({ ...m, rect: { ...m.rect } })),
};

/* ============ 读写 + 应用 ============ */
export const DASHBOARD_LAYOUT_STORAGE_KEY = "anywhere-dashboard-layout";
export const DASHBOARD_LAYOUT_CHANGED_EVENT = "anywhere-dashboard-layout-changed";

const MODULE_IDS: readonly DashboardModuleId[] = ["kpi", "trend", "clock", "funnel", "feed", "todos", "leads", "followups", "memos", "today-followups", "whatsapp-pending", "my-deals", "pending-shipments", "my-performance", "today-leads", "finder-leads", "form-leads", "perf-ranking", "pool-pending", "approval-tasks", "today-reports", "month-customers", "s-customers", "commission-pending", "system-status", "month-collections", "pending-members"];

function isModuleId(value: unknown): value is DashboardModuleId {
  return typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);
}

/** rect 合法：四个数都是整数，w / h 在 1..12，x 在 0..11，x + w ≤ 12，y ≥ 0。 */
export function isValidRect(value: unknown): value is GridRect {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<GridRect>;
  return (
    Number.isInteger(r.x) &&
    Number.isInteger(r.y) &&
    Number.isInteger(r.w) &&
    Number.isInteger(r.h) &&
    (r.w as number) >= 1 &&
    (r.w as number) <= 12 &&
    (r.h as number) >= 1 &&
    (r.h as number) <= 12 &&
    (r.x as number) >= 0 &&
    (r.x as number) <= 11 &&
    (r.x as number) + (r.w as number) <= 12 &&
    (r.y as number) >= 0
  );
}

/* ---- 老布局迁移（只读存量数据，新模型不用这些类型） ---- */

/** 老布局的列归属（仅迁移用，不导出）。 */
type LegacyColumn = "full" | "left" | "right";
const LEGACY_COLUMNS: readonly LegacyColumn[] = ["full", "left", "right"];

function isLegacyColumn(value: unknown): value is LegacyColumn {
  return typeof value === "string" && (LEGACY_COLUMNS as readonly string[]).includes(value);
}

/** 旧宽度值（2026-12-08 之前的 12 栏行网格）到列归属的映射。 */
type LegacyWidth = "full" | "two-thirds" | "half" | "third";

function isLegacyWidth(value: unknown): value is LegacyWidth {
  return (
    typeof value === "string" &&
    (["full", "two-thirds", "half", "third"] as readonly string[]).includes(value)
  );
}

/**
 * 旧 width 映射成列归属：full→full，two-thirds→left，third→right；
 * half 按存的顺序在左右轮流（调用方传进来的 nextHalfCol 是这次该给的，
 * 调完再翻到另一边；默认布局下 funnel→左、feed→右、todos→左、leads→右）。
 */
function migrateLegacyWidth(width: LegacyWidth, nextHalfCol: LegacyColumn): LegacyColumn {
  if (width === "full") return "full";
  if (width === "two-thirds") return "left";
  if (width === "third") return "right";
  return nextHalfCol;
}

/** 默认 rect → 老列归属（迁移时存里既无 col 又无 width 的项用默认 rect 推列归属）。 */
function rectToLegacyColumn(rect: GridRect): LegacyColumn {
  if (rect.w >= 12) return "full";
  return rect.x === 0 ? "left" : "right";
}

/** 列归属 → 网格位置（迁移用）：full 占满 12 列，left 从左沿起占 8 列，right 从第 8 列起占 4 列。 */
function colToRect(col: LegacyColumn, y: number, h: number): GridRect {
  if (col === "full") return { x: 0, y, w: 12, h };
  if (col === "left") return { x: 0, y, w: 8, h };
  return { x: 8, y, w: 4, h };
}

/** 迁移时的模块高度：trend 2、clock 3、其余 2、kpi 1。 */
function legacyModuleHeight(id: DashboardModuleId): number {
  if (id === "kpi") return 1;
  if (id === "trend") return 2;
  if (id === "clock") return 3;
  return 2;
}

const DEFAULT_BY_ID = new Map(DEFAULT_DASHBOARD_LAYOUT.items.map((m) => [m.id, m]));

/**
 * 读 v2 网格项：存里的合法项（同 id 只取第一次出现），顺序即用户排的顺序；
 * rect 不合法的项回落该模块默认 rect，enabled 不是布尔值时回落默认开关；
 * 未知 id 直接丢弃；存里没有的模块按默认顺序补在后面，保证 26 个模块一个不少。
 */
function readGridItems(stored: unknown[]): DashboardModuleEntry[] {
  const seen = new Map<DashboardModuleId, DashboardModuleEntry>();
  for (const item of stored) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Partial<DashboardModuleEntry>;
    if (!isModuleId(entry.id) || seen.has(entry.id)) continue;
    const fallback = DEFAULT_BY_ID.get(entry.id) as DashboardModuleEntry;
    seen.set(entry.id, {
      id: entry.id,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : fallback.enabled,
      rect: isValidRect(entry.rect) ? { ...entry.rect } : { ...fallback.rect },
    });
  }
  const items = [...seen.values()];
  for (const fallback of DEFAULT_DASHBOARD_LAYOUT.items) {
    if (!seen.has(fallback.id)) items.push({ ...fallback, rect: { ...fallback.rect } });
  }
  return items;
}

/** 老布局存里一项的形状（col / width 是老字段，只在这里读；ratio 直接丢弃，连读都不读）。 */
interface LegacyModuleRecord {
  id?: unknown;
  enabled?: unknown;
  col?: unknown;
  width?: unknown;
}

/**
 * 读老布局（modules 数组）并迁移成网格项：先按 migrateLegacyWidth 把 width→col
 * （有合法 col 时 col 优先，没有时看 width，都没有时回落默认列归属），再 col→rect；
 * y 按原列内顺序往下排（leftY / rightY 两个游标：full 项 y = max(leftY, rightY)，
 * 排完后 leftY = rightY = y + h；left 项 y = leftY，leftY += h；
 * right 项 y = rightY，rightY += h）。ratio 字段迁移时直接丢弃。
 * 存里没有的模块按默认 rect 补在后面（不参与游标排位）。
 */
function migrateLegacyModules(stored: unknown[]): DashboardModuleEntry[] {
  const seen = new Map<DashboardModuleId, DashboardModuleEntry>();
  // 旧 half 宽度轮流分左右的游标：第一个 half 给左列，下一个给右列，依此类推。
  let nextHalfCol: LegacyColumn = "left";
  let leftY = 0;
  let rightY = 0;
  for (const item of stored) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as LegacyModuleRecord;
    if (!isModuleId(entry.id) || seen.has(entry.id)) continue;
    const fallback = DEFAULT_BY_ID.get(entry.id) as DashboardModuleEntry;
    let col: LegacyColumn;
    if (isLegacyColumn(entry.col)) {
      col = entry.col;
    } else if (isLegacyWidth(entry.width)) {
      col = migrateLegacyWidth(entry.width, nextHalfCol);
      if (entry.width === "half") nextHalfCol = nextHalfCol === "left" ? "right" : "left";
    } else {
      col = rectToLegacyColumn(fallback.rect);
    }
    const h = legacyModuleHeight(entry.id);
    let y: number;
    if (col === "full") {
      y = Math.max(leftY, rightY);
      leftY = y + h;
      rightY = y + h;
    } else if (col === "left") {
      y = leftY;
      leftY += h;
    } else {
      y = rightY;
      rightY += h;
    }
    seen.set(entry.id, {
      id: entry.id,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : fallback.enabled,
      rect: colToRect(col, y, h),
    });
  }
  const items = [...seen.values()];
  for (const fallback of DEFAULT_DASHBOARD_LAYOUT.items) {
    if (!seen.has(fallback.id)) items.push({ ...fallback, rect: { ...fallback.rect } });
  }
  return items;
}

/**
 * 读布局：读不到 / JSON 坏了 / 既没有 items 数组也没有 modules 数组时回落整份默认值；
 * version === 2 的网格布局按项校验（见 readGridItems）；老布局（modules 数组，
 * 含 col / ratio / width 字段）自动迁移成网格（见 migrateLegacyModules），
 * 下次 save 写回的就是新格式。localStorage 不可用时同样回落默认值，不抛错。
 */
export function loadDashboardLayout(): DashboardLayout {
  try {
    const raw = localStorage.getItem(DASHBOARD_LAYOUT_STORAGE_KEY);
    if (!raw) return cloneDefaultLayout();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return cloneDefaultLayout();
    const record = parsed as { items?: unknown; modules?: unknown };
    if (Array.isArray(record.items)) {
      const items = readGridItems(record.items);
      // G2：存量窄卡加载时自动修好（repairNarrowRects：原地加宽，撞上就近搬家）。
      // 修过才把痊愈的布局写回 localStorage（下次加载已无窄卡，不再写）；
      // 没改动不写，别无故刷存储。迁移路径不用修：迁出来的 rect 宽度是
      // 12/8/4，天然 ≥ minW（migrateLegacyModules，回归测试核对）。
      const { items: repaired, repairedIds } = repairNarrowRects(items);
      if (repairedIds.length > 0) {
        const layout: DashboardLayout = { version: 2, items: repaired };
        saveDashboardLayout(layout);
        return layout;
      }
      return { version: 2, items };
    }
    if (Array.isArray(record.modules)) return { version: 2, items: migrateLegacyModules(record.modules) };
    return cloneDefaultLayout();
  } catch {
    return cloneDefaultLayout();
  }
}

/**
 * 写布局：整个 layout 对象原样写回（不许只写 { modules } / { items } 丢字段，
 * D1 / D2 教训）。存储不可用（如隐私模式）时静默失败，不阻塞页面。
 */
export function saveDashboardLayout(layout: DashboardLayout): void {
  try {
    localStorage.setItem(DASHBOARD_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // 存储不可用（如隐私模式）时静默失败，不阻塞页面。
  }
}

/**
 * 应用布局：发自定义事件让页面实时跟随（Dashboard 经 useDashboardLayout 订阅）。
 * 只发事件，不写 localStorage；持久化由 saveDashboardLayout 负责。
 */
export function applyDashboardLayout(layout: DashboardLayout): void {
  window.dispatchEvent(new CustomEvent(DASHBOARD_LAYOUT_CHANGED_EVENT, { detail: layout }));
}

/** 恢复 DEFAULT_DASHBOARD_LAYOUT 并 apply + save，返回恢复后的布局。 */
export function resetDashboardLayout(): DashboardLayout {
  const layout: DashboardLayout = cloneDefaultLayout();
  applyDashboardLayout(layout);
  saveDashboardLayout(layout);
  return layout;
}

/**
 * 按角色恢复默认布局（H1，2026-12-08）：只把当前角色可见的模块恢复成
 * 默认开关 / 默认 rect，不可见的模块原样保留在 items 里（enabled 与 rect
 * 都不动，角色变了能回来）。super_admin 可见全部 26 个，所以对他与
 * resetDashboardLayout() 完全等价；其余角色只动自己看得见的那部分。
 * 只返回新布局，不 apply、不 save，调用方自己决定写回（见 ModuleConfig）。
 */
export function resetVisibleDashboardLayout(
  layout: DashboardLayout,
  role: string | null | undefined,
): DashboardLayout {
  return {
    version: 2,
    items: layout.items.map((entry) => {
      if (!isModuleVisibleToRole(entry.id, role)) return { ...entry, rect: { ...entry.rect } };
      const fallback = DEFAULT_BY_ID.get(entry.id) as DashboardModuleEntry;
      return { ...fallback, rect: { ...fallback.rect } };
    }),
  };
}
