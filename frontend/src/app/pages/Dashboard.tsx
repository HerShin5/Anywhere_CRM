/**
 * 仪表盘：KPI 瓦片 + 新增线索趋势 + 世界时间 + 本月获客漏斗 + 最新动态。
 * 数字全部来自三个列表接口的客户端聚合（与架构文档 §5 一致）。
 *
 * 口径（2026-12-08 第 2 批，全部真实来源、无编造）：
 * - KPI 进度条 = 本月新增占比（本月新增数 / 总数）。客户总数没有 createdAt，
 *   算不出本月新增客户，所以客户卡不放进度条、不写目标行，只留 delta 行“团队范围”。
 * - 线索：本月新增 = leads.createdAt 在本月内。
 * - 商机：本月新增 = 商机事件里 type "created" 且 createdAt 在本月内（后端建商机时必写一条创建事件）。
 * - 在途金额：本月新增 = 本月新增商机里仍在进行中的金额合计。
 * - 漏斗 5 步（本月流量）：线索 = 本月新增线索数；已联系/报价中/谈判 = 本月进入该阶段的
 *   商机数（阶段变更事件 toStage 在本月内，按商机去重）；成交 = closedAt 在本月内的
 *   已成交商机（老数据缺 closedAt 时退到“成交”阶段变更事件）。商机本身没有
 *   createdAt/updatedAt，所以不用“本月新建商机”以外的口径冒充当月数。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, apiClient } from "../api";
import { useAuth, useQuery } from "../store";
import { Button, Card, EmptyState, ErrorState, Modal, prefersReducedMotion, Skeleton, StatCard } from "../components/ui";
import { useToast } from "../components/Toast";
import { ClockCard } from "../components/ClockCard";
import { TrendChart } from "../components/TrendChart";
import { TodayTodos } from "../components/TodayTodos";
import { MonthLeads } from "../components/MonthLeads";
import { FollowupReminders } from "../components/FollowupReminders";
import { MemosModule } from "../components/MemosModule";
import { TodayFollowups } from "../components/TodayFollowups";
import { WhatsappPending } from "../components/WhatsappPending";
import { MyDeals } from "../components/MyDeals";
import { PendingShipments } from "../components/PendingShipments";
import { MyPerformance } from "../components/MyPerformance";
import { PerfRanking } from "../components/PerfRanking";
import { TodayLeads } from "../components/TodayLeads";
import { FinderLeads } from "../components/FinderLeads";
import { FormLeads } from "../components/FormLeads";
import { PoolPending } from "../components/PoolPending";
import { ApprovalTasks } from "../components/ApprovalTasks";
import { TodayReports } from "../components/TodayReports";
import { MonthCustomers } from "../components/MonthCustomers";
import { SCustomers } from "../components/SCustomers";
import { MonthCollections } from "../components/MonthCollections";
import { PendingMembers } from "../components/PendingMembers";
import { SystemStatus } from "../components/SystemStatus";
import { useModuleConfig } from "../modules/useModuleConfig";
import { useDashboardLayout } from "../modules/useDashboardLayout";
import { useDashboardGridDrag } from "../modules/useDashboardGridDrag";
import {
  GRID_SIZE_PRESETS,
  MODULES,
  applyDashboardLayout,
  getModuleMinW,
  isModuleVisibleToRole,
  saveDashboardLayout,
} from "../modules/dashboard-layout";
import type { DashboardLayout, DashboardModuleEntry, DashboardModuleId } from "../modules/dashboard-layout";
import {
  addModuleToLayout,
  applySizePreset,
  removeModuleFromLayout,
} from "../modules/dashboard-grid-drag";
import { ICONS } from "../components/icons";
import { formatMoney, formatMoneyByCurrency } from "../currency";

type DealEventRow = {
  id: string;
  dealId?: string;
  type?: string;
  toStage?: string;
  createdAt?: string;
  title?: string;
  content?: string;
  operatorName?: string;
};

/** 当月起止（本地时区）：用于“本月新增/进入”口径。 */
function monthRange(now: Date): { start: number; end: number } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  return { start, end };
}
function inMonth(iso: string | undefined, range: { start: number; end: number }): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t >= range.start && t < range.end;
}
/** 动态时间写成 MM-DD HH:mm（方向 1 样张写法）。 */
function fmtFeedTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function Dashboard() {
  const { user } = useAuth();
  // 财务无线索/商机权限（后端 role-gate 403）：不发这两个请求、不露相关瓦片，
  // 此前无条件请求被 403 后整页只剩「加载失败」。缓存 key 带角色，防同浏览器
  // 切账号串到上一角色的空/满数据。财务 KPI 改看订单/单据/待三方审批。
  const isFinance = user?.role === "finance";
  const customers = useQuery("dashboard-customers-v2", () => api.customers.list("team"));
  // 403 兜底：角色判定万一与后端闸不一致（如旧包/角色码变化），线索/商机
  // 按空处理、仪表盘照常出财务数，不整页「加载失败」。
  const emptyOn403 = <T,>(p: Promise<T>, empty: T): Promise<T> =>
    p.catch((err) => {
      if (err && typeof err === "object" && (err as { status?: unknown }).status === 403) return empty;
      throw err;
    });
  const leads = useQuery(`dashboard-leads-v3-${user?.role ?? "none"}`, () =>
    isFinance ? Promise.resolve({ leads: [], total: 0 }) : emptyOn403(api.leads.list(), { leads: [], total: 0 }));
  const deals = useQuery(`dashboard-deals-v2-${user?.role ?? "none"}`, () =>
    isFinance ? Promise.resolve({ deals: [], events: [] }) : emptyOn403(api.deals.list(), { deals: [], events: [] }));
  const financeOrders = useQuery(`dashboard-finance-orders-${user?.role ?? "none"}`, () =>
    isFinance
      ? apiClient<{ orders: unknown[]; total?: number }>("/api/orders?page=1&pageSize=5")
      : Promise.resolve({ orders: [], total: 0 }));
  const financeDocs = useQuery(`dashboard-finance-docs-${user?.role ?? "none"}`, () =>
    isFinance
      ? apiClient<{ documents: Array<{ status: string }>; total?: number }>("/api/trade-documents?status=pending_approval&page=1&pageSize=200")
      : Promise.resolve({ documents: [], total: 0 }));
  // 本月回款瓦片直接出真数（与回款模块同接口同缓存 key），模块被隐藏时
  // 不再写「见下方模块」把人支去看不存在的东西。
  const financeMonth = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}`; })();
  const financeCollections = useQuery(`collections-${financeMonth}`, () =>
    isFinance
      ? apiClient<{ collectedByCurrency: Record<string, number>; outstandingByCurrency: Record<string, number> }>(`/api/collections/summary?month=${financeMonth}`)
      : Promise.resolve({ collectedByCurrency: {}, outstandingByCurrency: {} }));
  const moneyByCurrency = (values: Record<string, number>) => {
    const entries = Object.entries(values || {}).filter(([, v]) => Number(v || 0) !== 0);
    return entries.length ? entries.map(([c, v]) => `${c} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(" / ") : "—";
  };

  const loading = customers.loading || leads.loading || deals.loading
    || (isFinance && (financeOrders.loading || financeDocs.loading));
  const error = customers.error || leads.error || deals.error
    || (isFinance ? financeOrders.error || financeDocs.error : null);

  const stats = useMemo(() => {
    const cs = customers.data?.customers ?? [];
    const ls = leads.data?.leads ?? [];
    const leadsTotal = leads.data?.total ?? 0;
    const ds = deals.data?.deals ?? [];
    const events = (deals.data?.events ?? []) as DealEventRow[];
    const now = new Date();
    const range = monthRange(now);

    const won = ds.filter((d) => d.stage === "成交");
    const active = ds.filter((d) => !d.archivedAt && d.stage !== "成交" && d.stage !== "丢单");
    // 币种统一口径：USD 显示 $、CNY 显示 ¥，多币种分列，绝不跨币种相加。
    const pipelineRows = active.map((d) => ({ currency: d.currency || "USD", amount: d.amount }));
    const quotedRows = active.filter((d) => d.stage === "已报价").map((d) => ({ currency: d.currency || "USD", amount: d.amount }));
    const pipelineCurrencies = [...new Set(pipelineRows.map((r) => r.currency.toUpperCase()))];
    const pipeline = pipelineCurrencies.length === 1 ? pipelineRows.reduce((sum, d) => sum + d.amount, 0) : 0;
    const pipelineCurrency = pipelineCurrencies[0] || "USD";

    // 本月新增线索（createdAt 在本月内）
    const leadsThisMonth = ls.filter((l) => inMonth(l.createdAt, range));
    // 本月新增商机（创建事件 type "created" 在本月内）
    const createdIds = new Set(
      events.filter((e) => e.type === "created" && inMonth(e.createdAt, range)).map((e) => e.dealId),
    );
    const newDealsActive = ds.filter((d) => createdIds.has(d.id) && !d.archivedAt && d.stage !== "成交" && d.stage !== "丢单");
    const newPipelineRows = newDealsActive.map((d) => ({ currency: d.currency || "USD", amount: d.amount }));
    const newPipeline = pipelineCurrencies.length === 1 ? newPipelineRows.reduce((sum, d) => sum + d.amount, 0) : 0;

    // 本月进入某阶段的商机数（阶段变更事件 toStage 在本月内，按商机去重）
    const enteredThisMonth = (stage: string): number =>
      new Set(events.filter((e) => e.toStage === stage && inMonth(e.createdAt, range)).map((e) => e.dealId)).size;
    // 本月成交：closedAt 在本月内；老数据缺 closedAt 时退到“成交”阶段变更事件
    const wonEventIds = new Set(
      events.filter((e) => e.toStage === "成交" && inMonth(e.createdAt, range)).map((e) => e.dealId),
    );
    const wonThisMonth = ds.filter(
      (d) => d.stage === "成交" && (inMonth(d.closedAt, range) || (d.closedAt === undefined && wonEventIds.has(d.id))),
    ).length;

    // 漏斗 5 步（本月流量，条宽按首步比例）
    const funnel = [
      { name: "线索", count: leadsThisMonth.length },
      { name: "已联系", count: enteredThisMonth("已联系") },
      { name: "报价中", count: enteredThisMonth("已报价") },
      { name: "谈判", count: enteredThisMonth("谈判") },
      { name: "成交", count: wonThisMonth },
    ];
    const funnelBase = Math.max(1, funnel[0].count);

    // 近 6 个月每月新增线索数（leads.createdAt 真实算）
    const trend: { label: string; count: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const m = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const start = m.getTime();
      const end = new Date(m.getFullYear(), m.getMonth() + 1, 1).getTime();
      const count = ls.filter((l) => {
        if (!l.createdAt) return false;
        const t = new Date(l.createdAt).getTime();
        return !Number.isNaN(t) && t >= start && t < end;
      }).length;
      trend.push({ label: `${m.getMonth() + 1}月`, count });
    }

    const pct = (n: number, total: number) => (total > 0 ? Math.round((n / total) * 100) : 0);
    return {
      customers: customers.data?.scopeCounts?.team ?? cs.length,
      leads: leadsTotal,
      leadsThisMonth: leadsThisMonth.length,
      leadsPct: pct(leadsThisMonth.length, leadsTotal),
      active: active.length,
      won: won.length,
      newDealsActive: newDealsActive.length,
      newDealsPct: pct(newDealsActive.length, active.length),
      pipeline,
      pipelineCurrency,
      pipelineText: formatMoneyByCurrency(pipelineRows),
      quotedText: formatMoneyByCurrency(quotedRows),
      newPipelineText: formatMoneyByCurrency(newPipelineRows),
      newPipelinePct: pipelineCurrencies.length === 1 ? pct(newPipeline, pipeline) : pct(newDealsActive.length, active.length),
      funnel,
      funnelBase,
      trend,
      feedEvents: events.slice(0, 8),
    };
  }, [customers.data, leads.data, deals.data]);

  const config = useModuleConfig();
  // H1 角色可见性（2026-12-08）：当前角色看不见的模块不渲染，但 rect 与
  // enabled 原样留在 layout.items 里（这里只过滤、不删除），角色变了能回来。
  // user 一定存在（main.tsx 未登录直接显示 Login），role 为空时按看不见处理。
  // F1 网格：只读布局（useDashboardLayout 订阅事件 + 跨标签同步），
  // 不接 D1 拖动 / D2 改大小——静态网格先行，拖拽与编辑模式是 F2 的事。
  const layout = useDashboardLayout();
  const toast = useToast();

  // F2 编辑模式：平时正常使用（点卡片跳转照常，无拖拽、无手柄）；点页头
  // “编辑布局”才进编辑模式（手柄 / 删除 / 改大小 / 添加模块入口出现），
  // 点“完成”或按 Esc 退出。只在桌面显示入口（hook.enabled：pointer:fine
  // 且宽 > 1024px），手机 / 触屏不渲染。
  const [editing, setEditing] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);

  // FLIP 落位动画（2026-12-14 大哥反馈拖拽别扭）：写回前记下每张卡的
  // 视觉位置（含被拖卡跟随指针的位移），布局生效后从旧位置平滑滑到新位置——
  // 松手落位、其他卡让位、改大小都走同一套，不再瞬移。
  const flipFromRef = useRef<Map<string, DOMRect> | null>(null);
  const captureFlip = () => {
    const grid = gridDragRef.current?.gridRef.current;
    if (!grid || prefersReducedMotion()) return;
    const map = new Map<string, DOMRect>();
    grid.querySelectorAll<HTMLElement>("[data-dash-module]").forEach((el) => {
      const id = el.dataset.dashModule;
      if (id) map.set(id, el.getBoundingClientRect());
    });
    flipFromRef.current = map;
  };
  useLayoutEffect(() => {
    const from = flipFromRef.current;
    flipFromRef.current = null;
    const grid = gridDragRef.current?.gridRef.current;
    if (!from || !grid) return;
    grid.querySelectorAll<HTMLElement>("[data-dash-module]").forEach((el) => {
      const id = el.dataset.dashModule;
      const prev = id ? from.get(id) : undefined;
      if (!prev) return;
      const now = el.getBoundingClientRect();
      const dx = prev.left - now.left;
      const dy = prev.top - now.top;
      const sx = now.width > 0 ? prev.width / now.width : 1;
      const sy = now.height > 0 ? prev.height / now.height : 1;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, transformOrigin: "top left" },
          { transform: "translate(0px, 0px) scale(1, 1)", transformOrigin: "top left" },
        ],
        { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    });
  }, [layout.items]);

  /** 写回整个 layout 对象（不许只写部分字段），配置页订阅同一事件自动同步。 */
  const commitLayout = (nextItems: DashboardModuleEntry[]) => {
    captureFlip();
    const next: DashboardLayout = { version: 2, items: nextItems };
    applyDashboardLayout(next);
    saveDashboardLayout(next);
  };

  const visibleModuleIds = layout.items
    .filter((entry) => entry.enabled && isModuleVisibleToRole(entry.id, user?.role))
    .map((entry) => entry.id);
  const gridDrag = useDashboardGridDrag(layout, {
    editing,
    visibleIds: visibleModuleIds,
    onCommit: commitLayout,
    onRequestExitEdit: () => {
      setEditing(false);
      setLibraryOpen(false);
    },
    // G1：拖拽改大小在 minW 下原位放不下时布局不动，toast 提示挪开旁边的卡。
    onResizeBlocked: () => {
      toast.error("空间不够，先挪开旁边的卡");
    },
    // 拖拽取消 / 推移失败：明说已回原位，不假装拖成功了。
    onDragBlocked: (reason) => {
      toast.info(reason === "cancelled" ? "已取消拖拽，卡片回到原位" : "这里放不下，卡片回到原位");
    },
  });

  // 拖动中其他卡按 preview 让位时平滑滑动（2026-12-14 碰撞推移重做）：
  // preview 一变，逐卡量当前视觉位置（含上一段滑动动画），取消旧动画后
  // 从视觉位置滑到新格子位置；被拖卡跟随指针，不参与。减动效直接落位。
  const previewItems = gridDrag.previewItems;
  const draggingId = gridDrag.drag?.id;
  // 只在让位结果真变时跑滑动动画：指针在同一格内移动 preview 引用也变，
  // 若每次都重启画，让位的卡会被反复打断、滑不到位。
  const previewSig = previewItems
    ? previewItems.map((p) => `${p.id}:${p.rect.x},${p.rect.y}`).join("|")
    : "";
  useLayoutEffect(() => {
    if (!previewSig || prefersReducedMotion()) return;
    const grid = gridDragRef.current?.gridRef.current;
    if (!grid) return;
    grid.querySelectorAll<HTMLElement>("[data-dash-module]").forEach((el) => {
      if (el.dataset.dashModule === draggingId) return;
      const visual = el.getBoundingClientRect();
      el.getAnimations().forEach((a) => a.cancel());
      const now = el.getBoundingClientRect();
      const dx = visual.left - now.left;
      const dy = visual.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    });
  }, [previewSig, draggingId]);

  const gridDragRef = useRef(gridDrag);
  gridDragRef.current = gridDrag;

  // 窗口缩到手机宽度 / 换成触屏时正在编辑就退出编辑模式（手机单列、无编辑模式）。
  useEffect(() => {
    if (!gridDrag.enabled && editing) {
      setEditing(false);
      setLibraryOpen(false);
    }
  }, [gridDrag.enabled, editing]);

  const labelOf = (id: DashboardModuleId): string =>
    MODULES.find((m) => m.id === id)?.label ?? id;

  /** 编辑模式标题栏控件：尺寸预设（KPI 除外）+ 删除。删除只下架卡片，不动数据。
      G1：低于该模块 minW 的预设档位直接置灰、点不了（title 说明太小放不下），
      如本月新线索只剩“大 4×4”可点，世界时间可点“中 3×4”与“大 4×4”。 */
  const editTitleControls = (id: DashboardModuleId) => {
    if (!editing) return null;
    const minW = getModuleMinW(id);
    return (
      <>
        {id !== "kpi" &&
          GRID_SIZE_PRESETS.map((p) => {
            const tooSmall = p.w < minW;
            return (
              <button
                key={p.label}
                type="button"
                className="dash-edit-size-btn"
                disabled={tooSmall}
                title={tooSmall ? `${p.label} ${p.w}×${p.h}太小放不下` : `改成${p.label} ${p.w}×${p.h}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const res = applySizePreset(layout.items, id, p, undefined, visibleModuleIds);
                  if (!res) {
                    toast.error("空间不够，先挪开旁边的卡");
                    return;
                  }
                  commitLayout(res.items);
                  toast.success(`已把${labelOf(id)}改成${p.label} ${p.w}×${p.h}`);
                }}
              >
                {p.label} {p.w}×{p.h}
              </button>
            );
          })}
        <button
          type="button"
          className="dash-edit-delete"
          aria-label={`移除${labelOf(id)}`}
          title={`移除${labelOf(id)}`}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            commitLayout(removeModuleFromLayout(layout.items, id));
            toast.success(`已移除${labelOf(id)}，可随时从模块库加回来`);
          }}
        >
          ×
        </button>
      </>
    );
  };

  /** 拖动手柄：编辑模式下常显，32×32 点击区，放在卡片标题栏右侧。 */
  const gripFor = (id: DashboardModuleId) => {
    if (!editing) return undefined;
    return (
      <button
        type="button"
        className="dash-edit-grip"
        aria-label="拖动调整位置"
        title="拖动调整位置"
        {...gridDrag.gripProps(id)}
      >
        ⋮⋮
      </button>
    );
  };

  /** 模块库加回画布：放进第一个空位，落位后 toast 并写回。
      H1：把当前角色传给 addModuleToLayout，看不见的 id 会被它拒绝加回
      （模块库只列可见模块，正常流程走不到这里；被拒时不写回、不报已添加）。 */
  const handleAddModule = (id: DashboardModuleId) => {
    const res = addModuleToLayout(layout.items, id, user?.role ?? null);
    const entry = res.items.find((m) => m.id === id);
    if (!entry?.enabled) {
      toast.error(`当前角色看不到${labelOf(id)}，无法添加`);
      return;
    }
    commitLayout(res.items);
    toast.success(`已添加${labelOf(id)}，下一步可拖动调整位置`, { label: "知道了", onClick: () => {} });
  };

  // 最新动态轮换：超过 5 条时每 5 秒轮换一条（淡入新进入的一条，整列表不滚动）；
  // 悬停暂停，减动效时不轮换。
  const [feedRot, setFeedRot] = useState(0);
  const [feedPaused, setFeedPaused] = useState(false);
  const rotating = stats.feedEvents.length > 5;
  useEffect(() => {
    if (!rotating || feedPaused || prefersReducedMotion()) return;
    const id = window.setInterval(() => setFeedRot((r) => (r + 1) % stats.feedEvents.length), 5000);
    return () => window.clearInterval(id);
  }, [rotating, feedPaused, stats.feedEvents.length]);
  const feedVisible = useMemo(() => {
    if (!rotating) return stats.feedEvents;
    return Array.from({ length: 5 }, (_, i) => stats.feedEvents[(feedRot + i) % stats.feedEvents.length]);
  }, [rotating, stats.feedEvents, feedRot]);

  /**
   * 按模块 id 渲染一张卡。数据聚合、KPI、漏斗、趋势的计算代码原样不动，
   * 只是把原来两行写死的卡片搬进各自的模块里。
   * todos / leads 的内容由 B 批实现（TodayTodos / MonthLeads 组件，默认关闭）；
   * followups / memos 的内容由 B 批“一起做”实现（FollowupReminders / MemosModule 组件，默认关闭）。
   */
  const renderModule = (id: DashboardModuleId) => {
    switch (id) {
      case "kpi":
        return (
          <div className="stats-row">
            <StatCard
              label={user?.role === "sales" ? "我的客户" : "客户总数"}
              value={String(stats.customers)}
              countTo={stats.customers}
              delta={user?.role === "sales" ? "本人范围" : "团队范围"}
              progress={100}
              target={user?.role === "sales" ? "本人范围全部客户" : "团队范围全部客户"}
              icon={ICONS.customers ? <ICONS.customers /> : undefined}
            />
            {isFinance ? (
              <>
                <StatCard label="订单总数" value={String(financeOrders.data?.total ?? financeOrders.data?.orders.length ?? 0)} countTo={financeOrders.data?.total ?? 0} delta="全公司范围" progress={100} target="全公司订单" icon={ICONS.briefcase ? <ICONS.briefcase /> : undefined} />
                <StatCard label="待三方审批单据" value={String(financeDocs.data?.total ?? financeDocs.data?.documents.length ?? 0)} countTo={financeDocs.data?.total ?? 0} delta="等财务 / 主管 / 老板投票" progress={100} target="去审批中心投票" icon={ICONS.money ? <ICONS.money /> : undefined} />
                <StatCard label="本月回款" value={moneyByCurrency(financeCollections.data?.collectedByCurrency ?? {})} delta={`待收款 ${moneyByCurrency(financeCollections.data?.outstandingByCurrency ?? {})}`} progress={100} target="按币种分列，不跨币种合计" icon={ICONS.money ? <ICONS.money /> : undefined} />
              </>
            ) : (
              <>
            <StatCard
              label={user?.role === "sales" ? "我的线索" : "线索总数"}
              value={String(stats.leads)}
              countTo={stats.leads}
              delta={<><b>▲ {stats.leadsThisMonth}</b> 本月新增</>}
              progress={stats.leadsPct}
              target={`本月新增 ${stats.leadsThisMonth} · 占总数 ${stats.leadsPct}%`}
              icon={ICONS.leads ? <ICONS.leads /> : undefined}
            />
            <StatCard
              label={user?.role === "sales" ? "我的活跃商机" : "活跃商机"}
              value={String(stats.active)}
              countTo={stats.active}
              delta={`${stats.won} 个已成交 · 未成交/未丢单/未归档`}
              progress={stats.newDealsPct}
              target={`本月新增 ${stats.newDealsActive} · 占进行中 ${stats.newDealsPct}%`}
              icon={ICONS.briefcase ? <ICONS.briefcase /> : undefined}
            />
            <StatCard
              label={user?.role === "sales" ? "我的在途金额" : "在途金额"}
              value={stats.pipelineText}
              countTo={stats.pipeline || undefined}
              format={(n) => formatMoney(stats.pipelineCurrency, Math.round(n))}
              delta={`其中已报价 ${stats.quotedText}`}
              progress={stats.newPipelinePct}
              target={`本月新增 ${stats.newPipelineText} · 占在途 ${stats.newPipelinePct}%`}
              icon={ICONS.money ? <ICONS.money /> : undefined}
            />
              </>
            )}
          </div>
        );
      case "trend": {
        // 趋势摘要（B 批）：全部用现成的 trend 数组算，本月 = trend[5]，上月 = trend[4]。
        const cur = stats.trend[5]?.count ?? 0;
        const prev = stats.trend[4]?.count ?? 0;
        const max = Math.max(0, ...stats.trend.map((t) => t.count));
        const diff = cur - prev;
        const diffText = diff > 0 ? `+${diff}` : diff === 0 ? "持平" : `${diff}`;
        const summary = `本月新增 ${cur} · 较上月 ${diffText} · 最高单月 ${max}`;
        return (
          <Card title="新增线索趋势" sub="近 6 个月，每月新增线索数" dragHandle={gripFor("trend")} extra={editTitleControls("trend")}>
            {stats.leads === 0 ? (
              <EmptyState compact title="暂无线索" hint="新建线索后，这里会显示近 6 个月每月新增线索数。" />
            ) : (
              <TrendChart data={stats.trend.map((t) => ({ label: t.label, value: t.count }))} kind={config.trendKind} barStyle={config.barStyle} lineStyle={config.lineStyle} />
            )}
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>{summary}</p>
          </Card>
        );
      }
      case "clock": {
        // 世界时间（时钟样式设计 §3.6）：渲染全在 ClockCard 里——它读
        // config.clock、用 ResizeObserver 量卡体内宽算容量、标题栏挂齿轮设置。
        const clockRect = layout.items.find((m) => m.id === "clock")?.rect ?? { w: 4, h: 3 };
        return (
          <ClockCard rect={clockRect} dragHandle={gripFor("clock")} editControls={editTitleControls("clock")} />
        );
      }
      case "funnel": {
        // 漏斗转化率（B 批）：用 funnel 现成数据算，N = 首步线索数，M = 末步成交数。
        const funnelLeads = stats.funnel[0]?.count ?? 0;
        const funnelWon = stats.funnel[4]?.count ?? 0;
        const funnelRate = funnelLeads > 0 ? Math.round((funnelWon / funnelLeads) * 100) : 0;
        const funnelSummary = `线索 ${funnelLeads} → 成交 ${funnelWon}，本月转化率 ${funnelRate}%`;
        return (
          <Card title="本月获客漏斗" sub="本月新增线索 · 各阶段为本月进入数" dragHandle={gripFor("funnel")} extra={editTitleControls("funnel")}>
            {stats.funnel.every((s) => s.count === 0) ? (
              <EmptyState compact title="本月暂无获客进展" hint="新建线索并推进商机后，这里会显示本月漏斗。" />
            ) : (
              <div>
                {stats.funnel.map((s) => (
                  <div key={s.name} className="funnel-step">
                    <span className="funnel-dot" />
                    <span className="funnel-name">{s.name}</span>
                    <div className="funnel-track">
                      <div
                        className="funnel-fill"
                        style={{ width: `${Math.min(100, Math.round((s.count / stats.funnelBase) * 100))}%` }}
                      />
                    </div>
                    <span className="funnel-num num">{s.count}</span>
                  </div>
                ))}
              </div>
            )}
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>{funnelSummary}</p>
          </Card>
        );
      }
      case "feed":
        return (
          <Card title="最新动态" dragHandle={gripFor("feed")} extra={editTitleControls("feed")}>
            {stats.feedEvents.length === 0 ? (
              <EmptyState compact title="暂无动态" hint="商机阶段变化、跟进记录会显示在这里。" />
            ) : (
              <div onMouseEnter={() => setFeedPaused(true)} onMouseLeave={() => setFeedPaused(false)}>
                {feedVisible.map((e, i) => (
                  <div key={e.id} className={`feed-item${rotating && i === feedVisible.length - 1 ? " feed-enter" : ""}`}>
                    <span className="feed-time">{fmtFeedTime(e.createdAt)}</span>
                    <span>{e.title || e.content || "商机更新"}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      case "todos":
        return <TodayTodos dragHandle={gripFor("todos")} editExtra={editTitleControls("todos")} />;
      case "leads":
        return <MonthLeads dragHandle={gripFor("leads")} editExtra={editTitleControls("leads")} />;
      case "followups":
        return <FollowupReminders dragHandle={gripFor("followups")} editExtra={editTitleControls("followups")} />;
      case "memos":
        return <MemosModule dragHandle={gripFor("memos")} editExtra={editTitleControls("memos")} />;
      case "today-followups":
        return <TodayFollowups dragHandle={gripFor("today-followups")} editExtra={editTitleControls("today-followups")} />;
      case "whatsapp-pending":
        return <WhatsappPending dragHandle={gripFor("whatsapp-pending")} editExtra={editTitleControls("whatsapp-pending")} />;
      case "my-deals":
        return <MyDeals dragHandle={gripFor("my-deals")} editExtra={editTitleControls("my-deals")} />;
      case "pending-shipments":
        return <PendingShipments dragHandle={gripFor("pending-shipments")} editExtra={editTitleControls("pending-shipments")} />;
      case "my-performance":
        return <MyPerformance dragHandle={gripFor("my-performance")} editExtra={editTitleControls("my-performance")} />;
      case "perf-ranking":
        return <PerfRanking dragHandle={gripFor("perf-ranking")} editExtra={editTitleControls("perf-ranking")} />;
      case "today-leads":
        return <TodayLeads dragHandle={gripFor("today-leads")} editExtra={editTitleControls("today-leads")} />;
      case "finder-leads":
        return <FinderLeads dragHandle={gripFor("finder-leads")} editExtra={editTitleControls("finder-leads")} />;
      case "form-leads":
        return <FormLeads dragHandle={gripFor("form-leads")} editExtra={editTitleControls("form-leads")} />;
      case "pool-pending":
        return <PoolPending dragHandle={gripFor("pool-pending")} editExtra={editTitleControls("pool-pending")} />;
      case "approval-tasks":
        return <ApprovalTasks dragHandle={gripFor("approval-tasks")} editExtra={editTitleControls("approval-tasks")} />;
      case "today-reports":
        return <TodayReports dragHandle={gripFor("today-reports")} editExtra={editTitleControls("today-reports")} />;
      case "month-customers":
        return <MonthCustomers dragHandle={gripFor("month-customers")} editExtra={editTitleControls("month-customers")} />;
      case "s-customers":
        return <SCustomers dragHandle={gripFor("s-customers")} editExtra={editTitleControls("s-customers")} />;
      case "month-collections":
        return <MonthCollections dragHandle={gripFor("month-collections")} editExtra={editTitleControls("month-collections")} />;
      case "pending-members":
        return <PendingMembers dragHandle={gripFor("pending-members")} editExtra={editTitleControls("pending-members")} />;
      case "system-status":
        return <SystemStatus dragHandle={gripFor("system-status")} editExtra={editTitleControls("system-status")} />;
      default:
        return null;
    }
  };

  /**
   * 12 列网格排布（F1）：已开启的模块按 layout.items 的顺序（= 配置顺序）各占
   * 一个 .dash-cell，位置与大小由 rect 行内写（gridColumn / gridRow）。
   * H1：再按角色过滤一次——看不见的模块不渲染（rect 与 enabled 保留在存储里）。
   * 各模块内部内容、数据口径、TrendChart 接线一个字不动，只动外层排布。
   * 默认布局排出来的样子与两列瀑布时代一致（KPI 整行置顶、左 trend→funnel、
   * 右 clock→feed）；不做拖拽 / 编辑模式，那是 F2 的事。
   */
  const enabledModules = layout.items.filter(
    (entry) => entry.enabled && isModuleVisibleToRole(entry.id, user?.role),
  );
  // 普通模式与编辑布局同一张网格：已开启模块按 rect 穿插直接可见
  // （世界时间在趋势/漏斗之间等），不再把次级卡抽成全宽手风琴藏起来。
  const canvasModules = enabledModules;

  /* 加载骨架对卡片布局（2026-12-22）：按用户真实布局（canvasModules 的 rect）
     逐格摆同形状卡片骨架——KPI 四瓦片带进度条位、趋势是柱、漏斗是五步条、
     动态是时间行、其余模块是标题+行。旧版写死默认 rect 且漏斗/动态塞通用
     表格骨架（表头+六列+448px），与真卡对不上、数据到达整页跳变。 */
  const skeletonModule = (id: DashboardModuleId) => {
    switch (id) {
      case "kpi":
        return (
          <div className="stats-row" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="stat-card dash-skeleton-kpi">
                <Skeleton width="45%" height={13} />
                <Skeleton width="60%" height={30} />
                <Skeleton width="70%" height={13} />
                <Skeleton width="100%" height={6} style={{ marginTop: "auto" }} />
                <Skeleton width="55%" height={13} />
              </div>
            ))}
          </div>
        );
      case "trend":
        return (
          <Card title="新增线索趋势" sub="近 6 个月，每月新增线索数" className="dash-skeleton-card">
            <div className="dash-skeleton-body" aria-hidden="true">
              <div className="dash-skeleton-bars">
                {[42, 58, 50, 72, 64, 88].map((h, i) => (
                  <Skeleton key={i} width="100%" height={`${h}%`} />
                ))}
              </div>
              <Skeleton width="62%" height={13} />
            </div>
          </Card>
        );
      case "clock":
        return (
          <Card title="世界时间" className="clock-card dash-skeleton-card">
            <div className="dash-skeleton-lines" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="dash-skeleton-feed-row">
                  <Skeleton width="38%" height={14} />
                  <Skeleton width="30%" height={20} style={{ marginLeft: "auto" }} />
                </div>
              ))}
            </div>
          </Card>
        );
      case "funnel":
        return (
          <Card title="本月获客漏斗" sub="本月新增线索 · 各阶段为本月进入数" className="dash-skeleton-card">
            <div aria-hidden="true">
              {[100, 72, 52, 36, 22].map((w, i) => (
                <div key={i} className="dash-skeleton-funnel-row">
                  <Skeleton width={9} height={9} style={{ borderRadius: "50%", flex: "none" }} />
                  <Skeleton width={64} height={13} style={{ flex: "none" }} />
                  <Skeleton width={`${w}%`} height={10} />
                  <Skeleton width={28} height={13} style={{ flex: "none", marginLeft: "auto" }} />
                </div>
              ))}
              <Skeleton width="58%" height={13} style={{ marginTop: 10 }} />
            </div>
          </Card>
        );
      case "feed":
        return (
          <Card title="最新动态" className="dash-skeleton-card">
            <div aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="dash-skeleton-feed-row">
                  <Skeleton width={62} height={13} style={{ flex: "none" }} />
                  <Skeleton width={`${88 - i * 9}%`} height={13} />
                </div>
              ))}
            </div>
          </Card>
        );
      default:
        return (
          <Card title={labelOf(id)} className="dash-skeleton-card">
            <div className="dash-skeleton-lines" aria-hidden="true">
              {[92, 78, 84, 64].map((w, i) => (
                <Skeleton key={i} width={`${w}%`} height={14} />
              ))}
            </div>
          </Card>
        );
    }
  };
  if (loading)
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>仪表盘</h1>
            <p>{isFinance ? "今日财务一览 · 数据来自客户、订单与单据" : "今日业务一览 · 数据来自客户、线索与商机"}</p>
          </div>
        </div>
        <div className="dash-grid" role="status" aria-label="仪表盘加载中">
          {canvasModules.map((m) => (
            <div
              key={m.id}
              className="dash-cell"
              style={{
                gridColumn: `${m.rect.x + 1} / span ${m.rect.w}`,
                gridRow: `${m.rect.y + 1} / span ${m.rect.h}`,
              }}
            >
              {skeletonModule(m.id)}
            </div>
          ))}
        </div>
      </div>
    );
  if (error) return <ErrorState error={error} onRetry={() => { customers.refetch(); leads.refetch(); deals.refetch(); }} />;

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>仪表盘</h1>
          <p>{editing ? "布局只保存在这台电脑的这个浏览器里，换电脑或换浏览器不会同步、要重新排。" : isFinance ? "今日财务一览 · 数据来自客户、订单与单据" : "今日业务一览 · 数据来自客户、线索与商机"}</p>
        </div>
        {/* F2 编辑入口：只在桌面渲染（pointer:fine 且宽 > 1024px）。
            “添加模块”放在“编辑布局”旁边，只在编辑模式下出现。 */}
        <div className="dash-head-actions">
        {gridDrag.enabled && (
          <>
            {editing && (
              <Button variant="subtle" onClick={() => setLibraryOpen(true)}>
                添加模块
              </Button>
            )}
            <Button
              variant={editing ? "primary" : "subtle"}
              onClick={() => {
                if (editing) setLibraryOpen(false);
                setEditing((v) => !v);
              }}
            >
              {editing ? "完成" : "编辑布局"}
            </Button>
          </>
        )}
        </div>
      </div>

      {/* 仪表盘模块：按布局配置的顺序渲染已开启的模块，位置与大小按 rect 走。
          默认布局下排出来的样子与原来 V2 一模一样（KPI 整行置顶、左 trend→funnel、
          右 clock→feed）；各格行高由自己的 rect 定，不拉齐、不等高。
          F2：编辑模式下每格右下角有改大小手柄（KPI 除外）；拖动时被拖的卡
          半透明跟随指针（transform），目标位置显示琥珀占位框；改大小时
          显示目标尺寸的虚影框 + 尺寸标签。 */}
      <div
        className={`dash-grid${editing ? " dash-editing" : ""}`}
        ref={gridDrag.gridRef}
      >
        {canvasModules.map((m) => {
          const node = renderModule(m.id);
          if (!node) return null;
          const isDragging = gridDrag.drag?.id === m.id;
          // 拖动中其他卡按 preview rect 渲染让位（碰撞推移，2026-12-14）；
          // 被拖卡留在原格 + transform 跟随指针，松手提交同一份 preview。
          const previewRect =
            !isDragging && previewItems
              ? previewItems.find((p) => p.id === m.id)?.rect
              : undefined;
          const { x, y, w, h } = previewRect ?? m.rect;
          const isResizing = gridDrag.resize?.id === m.id;
          const style: React.CSSProperties = {
            gridColumn: `${x + 1} / span ${w}`,
            gridRow: `${y + 1} / span ${h}`,
          };
          if (isDragging) {
            style.transform = `translate(${gridDrag.drag?.deltaX ?? 0}px, ${gridDrag.drag?.deltaY ?? 0}px)`;
          }
          return (
            <div
              key={m.id}
              data-dash-module={m.id}
              className={`dash-cell${isDragging ? " dash-cell-dragging" : ""}${isResizing ? " dash-cell-resizing" : ""}`}
              style={style}
            >
              {/* KPI 没有 Card 标题栏，编辑模式下给它一条窄工具条：标题 + 删除 + 拖动手柄；
                  KPI 不参与改大小，所以这里没有尺寸预设（editTitleControls 里已排除）。 */}
              {m.id === "kpi" && editing && (
                <div className="dash-kpi-bar">
                  <span className="dash-kpi-bar-title">KPI 概览</span>
                  <span className="dash-kpi-bar-actions">
                    {editTitleControls("kpi")}
                    {gripFor("kpi")}
                  </span>
                </div>
              )}
              {node}
              {editing && m.id !== "kpi" && (
                <button
                  type="button"
                  className="dash-edit-resize"
                  aria-label="拖动调整大小"
                  title="拖动调整大小"
                  {...gridDrag.resizeHandleProps(m.id)}
                />
              )}
            </div>
          );
        })}
        {/* 拖动落点占位框（2026-12-14 重做）：虚线框 + 极淡底，像素尺寸与
            被拖卡片一模一样，绝对定位不进网格排布（空行不再撑出橙色大空白）；
            位置按格吸附并平滑滑动，松手就落进这个框。原位也画，标明“家”在哪。 */}
        {gridDrag.drag && (
          <div
            className="dash-grid-placeholder"
            aria-hidden="true"
            style={{
              left: gridDrag.drag.targetPx.left,
              top: gridDrag.drag.targetPx.top,
              width: gridDrag.drag.targetPx.width,
              height: gridDrag.drag.targetPx.height,
            }}
          >
            <span className="dash-grid-ghost-label">松手放到这里</span>
          </div>
        )}
        {/* 改大小虚影框：同虚线风格，内附当前尺寸标签（如 8×2）。 */}
        {gridDrag.resize && (
          <div
            className="dash-grid-placeholder"
            aria-hidden="true"
            style={{
              left: gridDrag.resize.ghostPx.left,
              top: gridDrag.resize.ghostPx.top,
              width: gridDrag.resize.ghostPx.width,
              height: gridDrag.resize.ghostPx.height,
            }}
          >
            <span className="dash-grid-ghost-label">
              {gridDrag.resize.ghost.w}×{gridDrag.resize.ghost.h}
            </span>
          </div>
        )}
      </div>

      {/* F2 模块库：编辑模式内点“添加模块”打开，只列当前角色可见的模块
          （中文名 + hint，来自 MODULES 元数据）；看不见的连名字都不出现。
          已在画布上的标“已添加”、点不了；未添加的点一下放进第一个空位，
          落位后 toast 并写回。本次共 23 个模块，全新卡片种类不做。 */}
      {libraryOpen && (
        <Modal title="添加模块" onClose={() => setLibraryOpen(false)}>
          <div className="dash-library">
            {MODULES.filter((meta) => isModuleVisibleToRole(meta.id, user?.role)).map((meta) => {
              const added = layout.items.find((i) => i.id === meta.id)?.enabled ?? false;
              return (
                <div key={meta.id} className="dash-library-row">
                  <div className="dash-library-text">
                    <div className="dash-library-label">{meta.label}</div>
                    <div className="dash-library-hint">{meta.hint}</div>
                  </div>
                  {added ? (
                    <Button variant="subtle" disabled>
                      已添加
                    </Button>
                  ) : (
                    <Button variant="subtle" onClick={() => handleAddModule(meta.id)}>
                      添加
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </Modal>
      )}
    </div>
  );
}
