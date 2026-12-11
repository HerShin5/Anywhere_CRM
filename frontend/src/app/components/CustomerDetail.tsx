/**
 * 客户详情三栏（优化第二批，学 HubSpot：左属性 / 中时间线 / 右关联卡）。
 * 数据走 GET /api/customers/:id/detail 聚合接口，深链 ?id= 不在当前分页也能打开。
 * WhatsApp：detail 只含落库消息（meta.whatsappIncluded 明示，仅负责人本人）；
 * 负责人时再调插件实时接口合并去重，失败不假装——明示只显示落库部分。
 * finance 视图（meta.financeView）隐藏通信相关（邮件/WhatsApp/跟进筛选与账号行）。
 * 公池/无权客户 detail 返回 404：有列表行兜底时显示基本信息+认领入口，否则错误态。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { apiClient, CONTACT_METHODS } from "../api";
import type { Customer, CustomerDetail as Detail, TimelineItem, TimelineType } from "../api";
import { useQuery } from "../store";
import { navigate } from "../router";
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton } from "./ui";
import { ICONS } from "./icons";
import { groupTimelineItems } from "./timeline-group";
import type { TimelineGroup } from "./timeline-group";

const TYPE_META: Record<TimelineType, { label: string; icon: string; tone: "muted" | "green" | "amber" | "rose" | "brand" | "info" }> = {
  activity: { label: "跟进", icon: "note", tone: "info" },
  email: { label: "邮件", icon: "mail", tone: "brand" },
  whatsapp: { label: "WhatsApp", icon: "chat", tone: "green" },
  deal: { label: "商机", icon: "trending", tone: "amber" },
  order: { label: "订单", icon: "package", tone: "info" },
  payment: { label: "回款", icon: "money", tone: "green" },
  commission: { label: "提成", icon: "money", tone: "muted" },
};

type TimelineFilter = "all" | "activity" | "email" | "whatsapp" | "biz";
const BIZ_TYPES: TimelineType[] = ["deal", "order", "payment", "commission"];

/** 默认收起（大哥 2026-12-11 定）：最近若干组直接显示，更早按日期分组收起。 */
const RECENT_GROUP_COUNT = 5;
type DateBucket = "today" | "yesterday" | "week" | "earlier";
const BUCKET_LABEL: Record<DateBucket, string> = {
  today: "今天", yesterday: "昨天", week: "本周", earlier: "更早",
};
function dateBucket(iso: string, now = new Date()): DateBucket {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "earlier";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((day(now) - day(d)) / 86400000);
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays <= 7) return "week";
  return "earlier";
}

function fmtTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function fmtMoney(amount: number, currency: string): string {
  return `${currency || "USD"} ${Number(amount || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}
function moneyByCurrency(map: Record<string, number>): string {
  const entries = Object.entries(map || {});
  return entries.length ? entries.map(([c, v]) => fmtMoney(v, c)).join(" · ") : "—";
}

interface LiveWaMessage {
  id: string;
  direction: "inbound" | "outbound";
  content: string;
  contentTranslated?: string;
  status?: string;
  createdAt: string;
}

export function CustomerDetailView({
  id,
  fallback,
  canDelete,
  currentUserId,
  currentRole,
  onEdit,
  onClaim,
  onRelease,
  onDelete,
}: {
  id: string;
  fallback: Customer | null;
  canDelete: boolean;
  currentUserId?: string;
  currentRole?: string;
  onEdit: (c: Customer) => void;
  onClaim: (c: Customer) => void;
  onRelease: (c: Customer) => void;
  onDelete: (c: Customer) => void;
}) {
  const q = useQuery(`customer-detail-${id}`, () =>
    apiClient<Detail>(`/api/customers/${encodeURIComponent(id)}/detail`),
  );
  const detail = q.data;
  const financeView = Boolean(detail?.meta.financeView);
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [expandedBuckets, setExpandedBuckets] = useState<Set<DateBucket>>(new Set());
  const timelineScrollRef = useRef<HTMLOListElement>(null);
  const [liveWa, setLiveWa] = useState<TimelineItem[]>([]);
  const [waLiveError, setWaLiveError] = useState<string | null>(null);
  const [waLiveLoading, setWaLiveLoading] = useState(false);

  // 插件实时 WhatsApp 合并：仅 meta.whatsappIncluded（负责人本人）才调，
  // 无权不显示入口、不泄露；失败保留落库部分并明示。
  const whatsappIncluded = Boolean(detail?.meta.whatsappIncluded);
  useEffect(() => {
    setLiveWa([]);
    setWaLiveError(null);
    if (!whatsappIncluded) return;
    let cancelled = false;
    setWaLiveLoading(true);
    apiClient<{ messages: LiveWaMessage[] }>(`/api/whatsapp/customers/${encodeURIComponent(id)}/messages`)
      .then((r) => {
        if (cancelled) return;
        const stored = (detail?.timeline ?? []).filter((t) => t.type === "whatsapp");
        const seen = new Set(stored.map((t) => `${t.direction || ""}|${t.content}|${t.at}`));
        const extra: TimelineItem[] = [];
        for (const m of r.messages ?? []) {
          const content = m.contentTranslated || m.content || "";
          const keys = [
            `${m.direction}|${content}|${m.createdAt}`,
            `${m.direction}|${m.content || ""}|${m.createdAt}`,
          ];
          if (keys.some((k) => seen.has(k))) continue;
          keys.forEach((k) => seen.add(k));
          extra.push({
            id: `whatsapp-live:${m.id}`,
            type: "whatsapp",
            title: m.direction === "inbound" ? "WhatsApp 收到" : "WhatsApp 发出",
            content,
            at: m.createdAt,
            direction: m.direction,
            meta: { status: m.status || "", live: true },
          });
        }
        setLiveWa(extra);
      })
      .catch((err) => {
        if (!cancelled) setWaLiveError(err instanceof Error ? err.message : "插件实时消息拉取失败");
      })
      .finally(() => {
        if (!cancelled) setWaLiveLoading(false);
      });
    return () => { cancelled = true; };
    // detail.timeline 变化（刷新）时重新合并
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, whatsappIncluded, detail?.meta.timelineTotal]);

  const timeline = useMemo(() => {
    const merged = [...(detail?.timeline ?? []), ...liveWa];
    merged.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    return merged;
  }, [detail, liveWa]);

  const visibleTimeline = timeline.filter((t) => {
    if (filter === "all") return true;
    if (filter === "biz") return BIZ_TYPES.includes(t.type);
    return t.type === filter;
  });
  // 降噪：连续同类重复系统动态折叠成一组；默认只铺最近若干组，
  // 更早的按今天/昨天/本周/更早收起，点开才展开（大哥定：平时收起）。
  const timelineGroups = useMemo(() => groupTimelineItems(visibleTimeline), [visibleTimeline]);
  const recentGroups = timelineGroups.slice(0, RECENT_GROUP_COUNT);
  const olderBuckets = useMemo(() => {
    const map = new Map<DateBucket, TimelineGroup[]>();
    for (const g of timelineGroups.slice(RECENT_GROUP_COUNT)) {
      const b = dateBucket(g.head.at);
      const arr = map.get(b) ?? [];
      arr.push(g);
      map.set(b, arr);
    }
    return (["today", "yesterday", "week", "earlier"] as DateBucket[])
      .filter((b) => map.has(b))
      .map((b) => ({ bucket: b, groups: map.get(b)!, count: map.get(b)!.reduce((n, g) => n + g.items.length, 0) }));
  }, [timelineGroups]);
  const switchFilter = (f: TimelineFilter) => {
    setFilter(f);
    setExpandedGroups(new Set());
    setExpandedBuckets(new Set());
    timelineScrollRef.current?.scrollTo({ top: 0 });
  };
  const toggleGroup = (key: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  const toggleBucket = (b: DateBucket) =>
    setExpandedBuckets((prev) => {
      const next = new Set(prev);
      if (next.has(b)) next.delete(b); else next.add(b);
      return next;
    });

  if (q.loading && !detail) {
    return (
      <div className="page-grid" role="status" aria-label="加载客户详情">
        <Skeleton width={220} height={26} />
        <div className="cust-detail-grid">
          <Skeleton height={320} />
          <Skeleton height={320} />
          <Skeleton height={320} />
        </div>
      </div>
    );
  }

  if (!detail) {
    // 404：公池客户（先认领再看详情）或无权。从列表点进来的公池客户有行数据兜底，
    // 保留认领入口；深链直达且无权则只给错误态，不泄露存在性细节。
    if (fallback && !fallback.ownerId) {
      return (
        <div className="page-grid">
          <div className="page-head">
            <div>
              <Button variant="ghost" onClick={() => navigate("/customers")}>← 返回客户列表</Button>
              <h1 style={{ marginTop: 8 }}>{fallback.company}</h1>
              <p>该客户在公共池，认领到自己名下后才能看完整详情与时间线。</p>
            </div>
          </div>
          <Card title="客户信息">
            <dl className="kv">
              <dt>联系人</dt><dd>{fallback.contact || "—"}</dd>
              <dt>国家</dt><dd>{fallback.country || "—"}</dd>
              <dt>阶段</dt><dd>{fallback.stage || "—"}</dd>
              <dt>分级</dt><dd>{fallback.grade} 级</dd>
              <dt>来源</dt><dd>{fallback.source || "—"}</dd>
              <dt>负责人</dt><dd>公池（待认领）</dd>
            </dl>
            <div style={{ marginTop: 20, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button onClick={() => onClaim(fallback)}>认领这个客户</Button>
              <Button variant="subtle" onClick={() => navigate("/customers")}>返回列表</Button>
            </div>
          </Card>
        </div>
      );
    }
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <Button variant="ghost" onClick={() => navigate("/customers")}>← 返回客户列表</Button>
            <h1 style={{ marginTop: 8 }}>客户详情</h1>
          </div>
        </div>
        <Card>
          <ErrorState
            error={new Error(q.error ? `${q.error.message}（客户不存在、无权查看，或在公共池需先认领）` : "客户不存在或无权查看")}
            onRetry={() => q.refetch()}
          />
        </Card>
      </div>
    );
  }

  const c = detail.customer;
  const contactMethodLabel = CONTACT_METHODS.find((m) => m.value === (c.contactMethod || "whatsapp"))?.label || "WhatsApp";
  const contactValue =
    c.contactMethod === "telegram" ? c.telegram
    : c.contactMethod === "wecom" ? c.wechat
    : c.contactMethod === "phone" ? c.phone
    : c.contactMethod === "email" ? c.email
    : c.whatsapp;
  const filters: { key: TimelineFilter; label: string }[] = financeView
    ? [{ key: "all", label: "全部" }, { key: "biz", label: "订单 / 回款 / 提成" }]
    : [
        { key: "all", label: "全部" },
        { key: "activity", label: "跟进" },
        { key: "email", label: "邮件" },
        ...(whatsappIncluded ? [{ key: "whatsapp" as TimelineFilter, label: "WhatsApp" }] : []),
        { key: "biz", label: "商机 / 订单" },
      ];

  const renderGroup = (g: TimelineGroup) => {
    const t = g.head;
    const meta = TYPE_META[t.type];
    const Icon = ICONS[meta.icon];
    const folded = g.items.length > 1;
    const open = expandedGroups.has(g.key);
    const oldest = g.items[g.items.length - 1];
    return (
      <li key={g.key} className="cust-tl-item">
        <span className={`cust-tl-icon tone-${meta.tone}`} aria-hidden="true">{Icon ? <Icon size={14} /> : null}</span>
        <div className="cust-tl-body">
          <div className="cust-tl-head">
            <span className="cust-tl-title">{t.title}</span>
            <Badge tone={meta.tone}>{meta.label}</Badge>
            {folded && <Badge tone="amber">重复 {g.items.length} 次</Badge>}
            {t.direction && <Badge tone="muted">{t.direction === "inbound" ? "收到 ↓" : "发出 ↑"}</Badge>}
            {Boolean(t.meta?.live) && <Badge tone="muted">插件实时</Badge>}
            <time className="cust-tl-time">{folded ? `${fmtTime(oldest.at)} – ${fmtTime(t.at)}` : fmtTime(t.at)}</time>
          </div>
          {t.content && <p className="cust-tl-content">{t.content}</p>}
          {folded && (
            <button type="button" className="cust-tl-expand" aria-expanded={open} onClick={() => toggleGroup(g.key)}>
              {open ? "收起" : `展开这 ${g.items.length} 条`}
            </button>
          )}
          {folded && open && (
            <ul className="cust-tl-sublist">
              {g.items.map((it) => (
                <li key={it.id}>
                  <time>{fmtTime(it.at)}</time>
                  <span>{it.content || it.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="page-grid">
      <div className="page-head cust-detail-head">
        <div style={{ minWidth: 0 }}>
          <Button variant="ghost" onClick={() => navigate("/customers")}>← 返回客户列表</Button>
          <h1 style={{ marginTop: 6, overflowWrap: "anywhere" }}>{c.company}</h1>
          <p style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
            <Badge tone={c.lifecycleStatus === "won" ? "green" : "muted"} dot>
              {c.lifecycleStatus === "won" ? "已成交" : "跟进中"}
            </Badge>
            <span>{c.stage}</span>
            <span>负责人：{c.ownerName || (!c.ownerId ? "公池" : c.ownerId === currentUserId ? "我" : "同事")}</span>
            {financeView && <Badge tone="amber">财务视图</Badge>}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!c.ownerId && <Button onClick={() => onClaim(c)}>认领</Button>}
          {c.ownerId && (c.ownerId === currentUserId || currentRole === "super_admin") && (
            <Button variant="subtle" onClick={() => onRelease(c)}>放入公池</Button>
          )}
          <Button variant="subtle" onClick={() => onEdit(c)}>编辑</Button>
          {canDelete && <Button variant="subtle" onClick={() => onDelete(c)}>删除</Button>}
        </div>
      </div>

      <div className="cust-detail-grid">
        {/* 左：属性（HubSpot 左栏） */}
        <div className="cust-detail-col">
          <Card title="客户信息">
            <dl className="kv cust-kv">
              <dt>联系人</dt><dd>{c.contact || "—"}</dd>
              <dt>国家</dt><dd>{c.country || "—"}</dd>
              <dt>客户号码</dt><dd>{c.customerNumber || "—"}</dd>
              <dt>客户来源</dt><dd>{c.source || "—"}</dd>
              {!financeView && (
                <>
                  <dt>首选联系</dt><dd>{contactMethodLabel} {contactValue || "—"}</dd>
                  <dt>WhatsApp</dt><dd>{c.whatsapp || "—"}</dd>
                  <dt>Telegram</dt><dd>{c.telegram || "—"}</dd>
                  <dt>微信</dt><dd>{c.wechat || "—"}</dd>
                  <dt>邮箱</dt><dd>{c.email || "—"}</dd>
                  <dt>电话</dt><dd>{c.phone || "—"}</dd>
                </>
              )}
              <dt>阶段</dt><dd>{c.stage || "—"}</dd>
              <dt>分级</dt><dd>{c.grade} 级</dd>
              <dt>健康度</dt>
              <dd>
                <span className="num">{c.health} / 100</span>
                <span className="cust-health" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, c.health || 0))}%` }} />
                </span>
              </dd>
              <dt>金额</dt><dd className="num">¥{Number(c.amount || 0).toLocaleString()}</dd>
              <dt>负责人</dt><dd>{c.ownerName || "未分配"}</dd>
              <dt>标签</dt>
              <dd>
                {(c.tags || []).length === 0 ? "—" : (
                  <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                    {(c.tags || []).map((t) => <span key={t} className="tag">{t}</span>)}
                  </span>
                )}
              </dd>
            </dl>
          </Card>
        </div>

        {/* 中：时间线 */}
        <div className="cust-detail-col cust-detail-main">
          <Card
            title={<>时间线 <span className="count-pill">{timeline.length}</span></>}
            sub={detail.meta.timelineTotal > detail.timeline.length ? `共 ${detail.meta.timelineTotal} 条，显示最近 ${detail.timeline.length} 条` : undefined}
          >
            <div className="seg-row">
              <div className="seg cust-seg" role="tablist" aria-label="按类型筛选时间线">
                {filters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    role="tab"
                    aria-selected={filter === f.key}
                    className={filter === f.key ? "on" : undefined}
                    onClick={() => switchFilter(f.key)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            {whatsappIncluded && waLiveLoading && <p className="cust-note">正在合并 WhatsApp 插件实时消息…</p>}
            {whatsappIncluded && waLiveError && (
              <p className="cust-note is-warn">WhatsApp 插件实时消息拉取失败（{waLiveError}），下面只显示已落库的消息。</p>
            )}
            {!financeView && !whatsappIncluded && (
              <p className="cust-note">WhatsApp 对话仅客户负责人本人可见，当前账号不显示。</p>
            )}
            {visibleTimeline.length === 0 ? (
              <EmptyState title="暂无动态" hint={filter === "all" ? "跟进、邮件、商机和订单动态会汇总到这里。" : "这个类型下还没有记录，换个筛选试试。"} />
            ) : (
              <ol className="cust-timeline" ref={timelineScrollRef}>
                {recentGroups.map((g) => renderGroup(g))}
                {olderBuckets.map(({ bucket, groups, count }) => {
                  const open = expandedBuckets.has(bucket);
                  return (
                    <li key={bucket} className="cust-tl-bucket">
                      <button
                        type="button"
                        className="cust-tl-bucket-btn"
                        aria-expanded={open}
                        onClick={() => toggleBucket(bucket)}
                      >
                        <span>{BUCKET_LABEL[bucket]} · {count} 条</span>
                        <span className="cust-tl-bucket-toggle">{open ? "收起 ▴" : "展开 ▾"}</span>
                      </button>
                      {open && <ol className="cust-timeline cust-timeline-nested">{groups.map((g) => renderGroup(g))}</ol>}
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
        </div>

        {/* 右：关联卡（商机 / 订单 / 提成） */}
        <div className="cust-detail-col">
          {!financeView && (
            <Card title={<>商机 <span className="count-pill">{detail.deals.summary.count}</span></>} extra={<Button variant="ghost" onClick={() => navigate("/deals")}>去商机页</Button>}>
              <p className="cust-sum">进行中 {detail.deals.summary.activeCount} · {moneyByCurrency(detail.deals.summary.activeAmountByCurrency)}</p>
              <p className="cust-sum">已成交 {detail.deals.summary.wonCount} · {moneyByCurrency(detail.deals.summary.wonAmountByCurrency)}</p>
              {detail.deals.items.length === 0 ? (
                <EmptyState title="暂无商机" />
              ) : (
                <ul className="cust-rel-list">
                  {detail.deals.items.slice(0, 6).map((d) => (
                    <li key={d.id}>
                      <div className="cust-rel-title">{d.title}</div>
                      <div className="cust-rel-meta">
                        <Badge tone={d.stage === "成交" ? "green" : d.stage === "丢单" ? "rose" : "info"}>{d.stage}</Badge>
                        <span className="num">{fmtMoney(d.amount, d.currency)}</span>
                        {d.nextActionAt && <span>下一步 {d.nextActionAt.slice(0, 10)}</span>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          <Card title={<>订单 <span className="count-pill">{detail.orders.summary.count}</span></>} extra={<Button variant="ghost" onClick={() => navigate("/orders")}>去订单页</Button>}>
            <p className="cust-sum">进行中 {detail.orders.summary.activeCount} · 合计 {moneyByCurrency(detail.orders.summary.amountByCurrency)}</p>
            {detail.orders.items.length === 0 ? (
              <EmptyState title="暂无订单" />
            ) : (
              <ul className="cust-rel-list">
                {detail.orders.items.slice(0, 6).map((o) => (
                  <li key={o.id}>
                    <div className="cust-rel-title">{o.companyOrderNo || o.orderNo}</div>
                    <div className="cust-rel-meta">
                      <Badge tone="muted">{o.status}</Badge>
                      <span className="num">{fmtMoney(o.amount, o.currency)}</span>
                      {o.createdAt && <span>{o.createdAt.slice(0, 10)}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={<>提成 <span className="count-pill">{detail.commission.summary.count}</span></>} extra={<Button variant="ghost" onClick={() => navigate("/commission")}>去提成页</Button>}>
            <p className="cust-sum">销售额 {moneyByCurrency(detail.commission.summary.salesAmountByCurrency)}</p>
            <p className="cust-sum">结算 {moneyByCurrency(detail.commission.summary.settlementAmountByCurrency)}</p>
            {detail.commission.items.length === 0 ? (
              <EmptyState title="暂无提成记录" />
            ) : (
              <ul className="cust-rel-list">
                {detail.commission.items.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <div className="cust-rel-title">{r.month} · {r.productName || "—"}</div>
                    <div className="cust-rel-meta">
                      <Badge tone="muted">{r.status}</Badge>
                      <span className="num">{fmtMoney(r.salesAmount, r.currency)}</span>
                      {r.ownerName && <span>{r.ownerName}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
