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
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import { useQuery } from "../store";
import { Card, EmptyState, ErrorState, prefersReducedMotion, Skeleton, StatCard, TableSkeleton } from "../components/ui";
import { WorldClock } from "../components/WorldClock";
import { TrendChart } from "../components/TrendChart";
import { TodayTodos } from "../components/TodayTodos";
import { MonthLeads } from "../components/MonthLeads";
import { FollowupReminders } from "../components/FollowupReminders";
import { MemosModule } from "../components/MemosModule";
import { useModuleConfig } from "../modules/useModuleConfig";
import { useDashboardLayout } from "../modules/useDashboardLayout";
import { useDashboardDrag } from "../modules/useDashboardDrag";
import { useDashboardResize } from "../modules/useDashboardResize";
import { ratioLeftFraction, ratioToFr } from "../modules/dashboard-resize";
import { toRenderedTarget } from "../modules/dashboard-drag";
import type { DashboardModuleId } from "../modules/dashboard-layout";
import { ICONS } from "../components/icons";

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
  const customers = useQuery("dashboard-customers", () => api.customers.list("team"));
  const leads = useQuery("dashboard-leads", () => api.leads.list());
  const deals = useQuery("dashboard-deals", () => api.deals.list());

  const loading = customers.loading || leads.loading || deals.loading;
  const error = customers.error || leads.error || deals.error;

  const stats = useMemo(() => {
    const cs = customers.data?.customers ?? [];
    const ls = leads.data?.leads ?? [];
    const ds = deals.data?.deals ?? [];
    const events = (deals.data?.events ?? []) as DealEventRow[];
    const now = new Date();
    const range = monthRange(now);

    const won = ds.filter((d) => d.stage === "成交");
    const active = ds.filter((d) => d.stage !== "成交" && d.stage !== "丢单");
    const pipeline = active.reduce((sum, d) => sum + d.amount, 0);
    const quotedAmount = active.filter((d) => d.stage === "已报价").reduce((sum, d) => sum + d.amount, 0);

    // 本月新增线索（createdAt 在本月内）
    const leadsThisMonth = ls.filter((l) => inMonth(l.createdAt, range));
    // 本月新增商机（创建事件 type "created" 在本月内）
    const createdIds = new Set(
      events.filter((e) => e.type === "created" && inMonth(e.createdAt, range)).map((e) => e.dealId),
    );
    const newDealsActive = ds.filter((d) => createdIds.has(d.id) && d.stage !== "成交" && d.stage !== "丢单");
    const newPipeline = newDealsActive.reduce((sum, d) => sum + d.amount, 0);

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
      customers: cs.length,
      leads: ls.length,
      leadsThisMonth: leadsThisMonth.length,
      leadsPct: pct(leadsThisMonth.length, ls.length),
      active: active.length,
      won: won.length,
      newDealsActive: newDealsActive.length,
      newDealsPct: pct(newDealsActive.length, active.length),
      pipeline,
      quotedAmount,
      newPipeline,
      newPipelinePct: pct(newPipeline, pipeline),
      funnel,
      funnelBase,
      trend,
      feedEvents: events.slice(0, 8),
    };
  }, [customers.data, leads.data, deals.data]);

  const config = useModuleConfig();
  const layout = useDashboardLayout();
  const drag = useDashboardDrag(layout);
  // D2 批：鼠标拖动改大小（边沿三档吸附 + 中间缝改比例），与 D1 共用 .dash-columns 的 ref。
  const resize = useDashboardResize(layout);

  /**
   * D1 批：标题栏抓柄（⋮⋮）。只在桌面拖拽开启时渲染；KPI 没有抓柄、不可拖
   * （kpi 分支不传 dragHandle）。只认手柄拖拽，卡片内其他地方的点击不受影响。
   */
  const grip = (id: DashboardModuleId) =>
    drag.enabled ? (
      <span className="dash-grip" title="拖动调整位置" aria-label="拖动调整位置" {...drag.gripProps(id)}>
        ⋮⋮
      </span>
    ) : undefined;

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
              label="客户总数"
              value={String(stats.customers)}
              countTo={stats.customers}
              delta="团队范围"
              icon={ICONS.customers ? <ICONS.customers /> : undefined}
            />
            <StatCard
              label="线索总数"
              value={String(stats.leads)}
              countTo={stats.leads}
              delta={<><b>▲ {stats.leadsThisMonth}</b> 本月新增</>}
              progress={stats.leadsPct}
              target={`本月新增 ${stats.leadsThisMonth} · 占总数 ${stats.leadsPct}%`}
              icon={ICONS.leads ? <ICONS.leads /> : undefined}
            />
            <StatCard
              label="进行中商机"
              value={String(stats.active)}
              countTo={stats.active}
              delta={`${stats.won} 个已成交`}
              progress={stats.newDealsPct}
              target={`本月新增 ${stats.newDealsActive} · 占进行中 ${stats.newDealsPct}%`}
              icon={ICONS.briefcase ? <ICONS.briefcase /> : undefined}
            />
            <StatCard
              label="在途金额"
              value={`¥${stats.pipeline.toLocaleString()}`}
              countTo={stats.pipeline}
              format={(n) => `¥${Math.round(n).toLocaleString()}`}
              delta={`其中已报价 ¥${stats.quotedAmount.toLocaleString()}`}
              progress={stats.newPipelinePct}
              target={`本月新增 ¥${stats.newPipeline.toLocaleString()} · 占在途 ${stats.newPipelinePct}%`}
              icon={ICONS.money ? <ICONS.money /> : undefined}
            />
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
          <Card title="新增线索趋势" sub="近 6 个月，每月新增线索数" dragHandle={grip("trend")}>
            {stats.leads === 0 ? (
              <EmptyState title="暂无线索" hint="新建线索后，这里会显示近 6 个月每月新增线索数。" />
            ) : (
              <TrendChart data={stats.trend.map((t) => ({ label: t.label, value: t.count }))} kind={config.trendKind} barStyle={config.barStyle} lineStyle={config.lineStyle} />
            )}
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>{summary}</p>
          </Card>
        );
      }
      case "clock":
        return (
          <Card title="世界时间" className="clock-card" dragHandle={grip("clock")}>
            <p className="clock-hint">
              海外客户在不同时区，约电话、发邮件前先对一下当地时间。
            </p>
            <WorldClock dark />
          </Card>
        );
      case "funnel": {
        // 漏斗转化率（B 批）：用 funnel 现成数据算，N = 首步线索数，M = 末步成交数。
        const funnelLeads = stats.funnel[0]?.count ?? 0;
        const funnelWon = stats.funnel[4]?.count ?? 0;
        const funnelRate = funnelLeads > 0 ? Math.round((funnelWon / funnelLeads) * 100) : 0;
        const funnelSummary = `线索 ${funnelLeads} → 成交 ${funnelWon}，本月转化率 ${funnelRate}%`;
        return (
          <Card title="本月获客漏斗" sub="本月新增线索 · 各阶段为本月进入数" dragHandle={grip("funnel")}>
            {stats.funnel.every((s) => s.count === 0) ? (
              <EmptyState title="本月暂无获客进展" hint="新建线索并推进商机后，这里会显示本月漏斗。" />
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
            <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>{funnelSummary}</p>
          </Card>
        );
      }
      case "feed":
        return (
          <Card title="最新动态" dragHandle={grip("feed")}>
            {stats.feedEvents.length === 0 ? (
              <EmptyState title="暂无动态" hint="商机阶段变化、跟进记录会显示在这里。" />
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
        return <TodayTodos dragHandle={grip("todos")} />;
      case "leads":
        return <MonthLeads dragHandle={grip("leads")} />;
      case "followups":
        return <FollowupReminders dragHandle={grip("followups")} />;
      case "memos":
        return <MemosModule dragHandle={grip("memos")} />;
      default:
        return null;
    }
  };

  /**
   * 两列瀑布排布（2026-12-08）：按配置顺序依次放，遇到 col=full 的模块就先把
   * 当前一对左右列收口、full 模块自己占一行、再开新的一对左右列；左列和右列
   * 各自往下摞自己的模块（列内纵向 flex，gap --s4），卡短了下面那张直接顶上去，
   * 不再按行对齐——行网格时代一行里最长那张卡定行高，短的卡下面就空一大块。
   * KPI 默认就是 full，所以仍占整行置顶；其余模块的内部内容、数据口径、
   * TrendChart 接线一个字不动，只动外层排布。
   */
  type DashSegment =
    | { kind: "full"; id: DashboardModuleId; node: ReactNode }
    | {
        kind: "pair";
        left: { id: DashboardModuleId; node: ReactNode }[];
        right: { id: DashboardModuleId; node: ReactNode }[];
      };

  const segments: DashSegment[] = [];
  {
    let left: { id: DashboardModuleId; node: ReactNode }[] = [];
    let right: { id: DashboardModuleId; node: ReactNode }[] = [];
    const flushPair = () => {
      if (left.length === 0 && right.length === 0) return;
      segments.push({ kind: "pair", left, right });
      left = [];
      right = [];
    };
    for (const m of layout.modules.filter((entry) => entry.enabled)) {
      const node = renderModule(m.id);
      if (!node) continue;
      if (m.col === "full") {
        flushPair();
        segments.push({ kind: "full", id: m.id, node });
      } else if (m.col === "left") {
        left.push({ id: m.id, node });
      } else {
        right.push({ id: m.id, node });
      }
    }
    flushPair();
  }

  /* 视频2 细节1：加载时先给骨架屏（形状与真实布局对应），不要中间一个转圈、完事啪一下全弹出来 */
  if (loading)
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>仪表盘</h1>
            <p>今日业务一览 · 数据来自客户、线索与商机</p>
          </div>
        </div>
        <div className="stats-row">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="stat-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Skeleton width="45%" height={13} />
              <Skeleton width="60%" height={28} />
              <Skeleton width="35%" height={12} />
            </div>
          ))}
        </div>
        <div className="dash-columns">
          <div className="dash-pair">
            <div className="dash-col dash-col-left">
              <div className="dash-item">
                <Card title="新增线索趋势">
                  <Skeleton width="100%" height={180} />
                </Card>
              </div>
              <div className="dash-item">
                <Card title="本月获客漏斗">
                  <TableSkeleton rows={5} />
                </Card>
              </div>
            </div>
            <div className="dash-col dash-col-right">
              <div className="dash-item">
                <Card title="世界时间" className="clock-card">
                  <Skeleton width="100%" height={180} />
                </Card>
              </div>
              <div className="dash-item">
                <Card title="最新动态">
                  <TableSkeleton rows={5} />
                </Card>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  if (error) return <ErrorState error={error} onRetry={() => { customers.refetch(); leads.refetch(); deals.refetch(); }} />;

  /**
   * D1 批：拖拽占位。drag.target 是快照空间的落点（快照里没有被拖的整行段），
   * 用 toRenderedTarget 换算成渲染空间后再用；占位框高度取被拖卡片的实际高度。
   * 列内落点是“拖走被拖卡之后”的间隙下标，渲染时被拖卡还在原位，
   * 所以落点在被拖卡之后时下标 +1（占位框插到被拖卡后面那道缝里）。
   */
  const dragId = drag.drag?.id ?? null;
  const draggedFullSegmentIndex =
    dragId !== null ? segments.findIndex((s) => s.kind === "full" && s.id === dragId) : -1;
  const renderedTarget = drag.drag?.target ? toRenderedTarget(drag.drag.target, draggedFullSegmentIndex) : null;
  const placeholder = (key: string) => (
    <div key={key} className="dash-placeholder" style={{ height: drag.drag?.height ?? 120 }} aria-hidden="true" />
  );
  const fullPlaceholderAt =
    renderedTarget?.kind === "full" ? Math.max(0, Math.min(segments.length, renderedTarget.index)) : -1;
  const renderColItems = (
    items: { id: DashboardModuleId; node: ReactNode }[],
    segIndex: number,
    col: "left" | "right",
  ) => {
    const nodes = items.map((item) => (
      <div
        key={item.id}
        data-dash-module={item.id}
        className={`dash-item${dragId === item.id ? " dash-dragging" : ""}${resize.resize?.id === item.id ? " dash-resizing" : ""}`}
      >
        {item.node}
        {/* D2 批：卡片右边沿改大小手柄（KPI 没有，整行置顶的 KPI 在 full 段里也不渲染）。
            手柄从标题栏下方起（top: 48px，见 app.css），不盖住 D1 的标题栏抓柄；
            只在桌面改大小开启时渲染，手机 / 触屏没有。 */}
        {item.id !== "kpi" && resize.enabled && (
          <div
            className="dash-resize-handle"
            title="拖动调整大小"
            aria-label="拖动调整大小"
            {...resize.edgeProps(item.id)}
          />
        )}
      </div>
    ));
    if (renderedTarget?.kind === "col" && renderedTarget.segment === segIndex && renderedTarget.col === col && dragId) {
      const draggedPos = items.findIndex((it) => it.id === dragId);
      let idx = renderedTarget.index + (draggedPos !== -1 && renderedTarget.index > draggedPos ? 1 : 0);
      idx = Math.max(0, Math.min(nodes.length, idx));
      nodes.splice(idx, 0, placeholder(`ph-${segIndex}-${col}`));
    }
    return nodes;
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>仪表盘</h1>
          <p>今日业务一览 · 数据来自客户、线索与商机</p>
        </div>
      </div>

      {/* 仪表盘模块：按布局配置的顺序渲染已开启的模块，列归属按配置走。
          默认布局下排出来的样子与原来 V2 一模一样（KPI 整行置顶、左列趋势→漏斗、
          右列时间→动态）；两列各自往下摞，卡片高度由内容定，不拉齐。
          D1 批：段 / 列 / 卡片上的 data-dash-* 属性是拖拽落点量取的锚点，
          .dash-drag-on 只在桌面拖拽开启时挂上（手机 / 触屏没有抓柄）。
          D2 批：改大小复用同一套锚点量取边沿几何（.dash-resize-on 同条件挂上），
          比例行内样式只从 layout.ratio 来，KPI 整行不受影响。 */}
      <div
        className={`dash-columns${drag.enabled ? " dash-drag-on" : ""}${resize.enabled ? " dash-resize-on" : ""}`}
        ref={(el) => {
          // D1 与 D2 共用同一个根节点量取几何，两边各写自己的 ref。
          drag.columnsRef.current = el;
          resize.columnsRef.current = el;
        }}
      >
        {segments.map((seg, i) => (
          <Fragment key={seg.kind === "full" ? `full-${seg.id}` : `pair-${i}`}>
            {i === fullPlaceholderAt && placeholder(`ph-full-${i}`)}
            {seg.kind === "full" ? (
              <div
                data-dash-segment={i}
                data-dash-kind="full"
                data-dash-module={seg.id}
                className={`dash-full${dragId === seg.id ? " dash-dragging" : ""}${resize.resize?.id === seg.id ? " dash-resizing" : ""}`}
              >
                {seg.node}
                {/* D2 批：整行模块的右边沿手柄（KPI 除外，永远置顶整行、不可改大小）。 */}
                {seg.id !== "kpi" && resize.enabled && (
                  <div
                    className="dash-resize-handle"
                    title="拖动调整大小"
                    aria-label="拖动调整大小"
                    {...resize.edgeProps(seg.id)}
                  />
                )}
              </div>
            ) : (
              <div
                data-dash-segment={i}
                data-dash-kind="pair"
                className="dash-pair"
                // D2 批：左右列宽比例跟 layout.ratio 走（缝拖动中用预览比例实时画）；
                // CSS 里的 2fr 1fr 只剩回落值（默认比例 2:1 时两者一致）。
                style={{ gridTemplateColumns: ratioToFr(resize.previewRatio ?? layout.ratio) }}
              >
                <div className="dash-col dash-col-left" data-dash-col="left">
                  {renderColItems(seg.left, i, "left")}
                </div>
                <div className="dash-col dash-col-right" data-dash-col="right">
                  {renderColItems(seg.right, i, "right")}
                </div>
                {/* D2 批：两列中间的缝（只在桌面改大小开启时渲染）。
                    位置按当前比例算到缝正中：左列宽 + 半条缝宽，再左移半个手柄宽；
                    拖动时改全局左右比例，KPI 整行不受影响。 */}
                {resize.enabled && (
                  <div
                    className="dash-gutter"
                    title={`拖动调整左右列比例（当前 ${resize.previewRatio ?? layout.ratio}）`}
                    aria-label="拖动调整左右列比例"
                    style={{
                      left: `calc((100% - var(--s4)) * ${ratioLeftFraction(resize.previewRatio ?? layout.ratio)} + var(--s4) / 2 - 6px)`,
                    }}
                    {...resize.gutterProps}
                  >
                    <span className="dash-gutter-label">{resize.previewRatio ?? layout.ratio}</span>
                  </div>
                )}
              </div>
            )}
          </Fragment>
        ))}
        {fullPlaceholderAt === segments.length && placeholder("ph-full-end")}
        {/* D2 批：边沿拖动的虚影框（目标大小与落位），只在拖动中出现。 */}
        {resize.resize && (
          <div
            className="dash-resize-ghost"
            aria-hidden="true"
            style={{
              left: resize.resize.ghost.left,
              top: resize.resize.ghost.top,
              width: resize.resize.ghost.width,
              height: resize.resize.ghost.height,
            }}
          />
        )}
      </div>
    </div>
  );
}
