/**
 * 商机：默认阶段分组视图（Apple 风：大标题、统计副标题、分组圆角卡、行式商机、
 * 空阶段合并收一行），可切列表 / 看板（拖拽改阶段）；新建 / 编辑 / 归档 / 删除。
 * 七个阶段：询盘 → 已联系 → 已报价 → 样品 → 谈判 → 成交 / 丢单。
 * 卡片可拖拽到目标阶段列改阶段，下拉保留作键盘/触屏兜底；顶部可搜索筛选。
 * 新建/编辑选客户走远程搜索分页（默认 20 个、输入服务端搜），不全量渲染客户；
 * 阶段变更确认后乐观更新列表与计数（行上标处理中防重复），失败回滚并重开表单；
 * 搜索/闲置筛选时顶部统计标注「筛选后统计」。
 * 后端：GET /api/deals、POST /api/deals、PATCH /api/deals/:id、PATCH /api/deals/:id/stage、
 * DELETE /api/deals/:id（backend/src/routes/deals.ts）。
 * 注意：新建/编辑时客户、标题、产品、数量、单价、下一步、下一步时间都是后端必填；
 * 删除有关联单据的商机时后端会 400 拒绝，须先处理单据。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { currencySymbol } from "../currency";
import { DEAL_STAGES, api, apiClient } from "../api";
import type { Customer, Deal, DealStage } from "../api";
import { invalidateQueries, invalidateRelated, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Button, Card, CurrencyInput, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, formSnapshot, isFormDirty } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { DatePicker } from "../components/DatePicker";
import { confirmDialog } from "../components/Confirm";
import { useRoute } from "../router";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";

export function moneyText(amount: number, currency?: string): string {
  const code = (currency || "USD").toUpperCase();
  const symbol = currencySymbol(code);
  const text = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? `${symbol}${text}` : `${code} ${text}`;
}

interface FormState {
  customerId: string;
  title: string;
  product: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
}


type CustomerOption = Pick<Customer, "id" | "company" | "country">;
const CUSTOMER_PAGE_SIZE = 20;
function customerOptionLabel(c: CustomerOption): string {
  return c.country ? `${c.company}（${c.country}）` : c.company;
}

/** 新建/编辑商机的客户选择：远程搜索分页，不再全量渲染上千客户。
 * 打开只拉第一页 20 个，输入防抖 300ms 走服务端 q 搜索（scope=team，
 * 与旧全量下拉同范围），匹配多时「加载更多」逐页追加；已选客户独立保存
 * 回显，搜索结果里没有它也不会丢（编辑打开时靠商机自带的客户名回显，
 * 名字缺失时按 id 补拉一次客户详情）。键盘上下/回车/Esc/Tab 与全站下拉一致。 */
function CustomerRemoteSelect({ value, selected, disabled, onPick }: {
  value: string;
  selected: CustomerOption | null;
  disabled?: boolean;
  onPick: (c: CustomerOption | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<CustomerOption[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [highlight, setHighlight] = useState(0);
  const seqRef = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const load = async (q: string, nextPage: number, append: boolean) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError("");
    try {
      const r = await api.customers.searchPage({ scope: "team", q: q.trim(), page: nextPage, pageSize: CUSTOMER_PAGE_SIZE });
      if (seq !== seqRef.current) return;
      setTotal(r.total);
      setPage(nextPage);
      setOptions((prev) => (append ? [...prev, ...r.customers.filter((c) => !prev.some((p) => p.id === c.id))] : r.customers));
      if (!append) setHighlight(0);
    } catch (err) {
      if (seq === seqRef.current) setError(err instanceof Error ? err.message : "客户搜索失败，请重试");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  };

  // 打开默认只拉少量第一页；输入后防抖服务端搜，旧请求结果丢弃（seq）。
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => { void load(query, 1, false); }, query ? 300 : 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  // 已选客户名字缺失（旧缓存商机没带客户名）时按 id 补拉回显，值本身不丢。
  useEffect(() => {
    if (!value || (selected && selected.id === value)) return;
    let cancelled = false;
    apiClient<{ customer: Customer }>(`/api/customers/${encodeURIComponent(value)}/detail`)
      .then((r) => { if (!cancelled && valueRef.current === value && r.customer) onPick({ id: r.customer.id, company: r.customer.company, country: r.customer.country }); })
      .catch(() => { /* 回显补拉失败不挡保存：customerId 仍在表单里 */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, selected?.id]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) { setOpen(false); setQuery(""); }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const pick = (c: CustomerOption) => { onPick(c); setQuery(""); setOpen(false); };
  const shownSelected = selected && selected.id === value ? selected : null;
  const display = open ? query : shownSelected ? customerOptionLabel(shownSelected) : "";
  const itemStyle = (active: boolean): React.CSSProperties => ({
    display: "flex", justifyContent: "space-between", gap: 8, width: "100%", textAlign: "left",
    padding: "9px 12px", border: 0, borderRadius: 8, cursor: "pointer", fontSize: 14,
    background: active ? "var(--surface-hover)" : "transparent", color: "var(--text)",
  });
  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <Input
        value={display}
        disabled={disabled}
        placeholder={value && !shownSelected ? "已选客户（输入公司名可更换）" : "输入客户公司名搜索…"}
        aria-label="客户，输入公司名搜索选择"
        role="combobox"
        aria-expanded={open}
        aria-controls="deal-customer-listbox"
        aria-activedescendant={open && options[highlight] ? `deal-customer-opt-${options[highlight].id}` : undefined}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          if (!e.target.value && value) onPick(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHighlight((h) => Math.min(h + 1, options.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
          else if (e.key === "Enter") { const c = options[highlight]; if (open && c) { e.preventDefault(); pick(c); } }
          else if (e.key === "Escape") { setOpen(false); setQuery(""); }
          else if (e.key === "Tab") { setOpen(false); setQuery(""); }
        }}
      />
      {open && (
        <div id="deal-customer-listbox" role="listbox" aria-label="客户搜索结果"
          style={{ position: "absolute", left: 0, right: 0, top: "calc(100% + 4px)", zIndex: 60, maxHeight: 280, overflowY: "auto", padding: 4, background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 12, boxShadow: "var(--shadow-modal)" }}>
          {shownSelected && !query && (
            <div style={{ padding: "7px 12px", fontSize: 13, color: "var(--muted)" }}>当前客户：{customerOptionLabel(shownSelected)}</div>
          )}
          {loading && options.length === 0 ? (
            <div style={{ padding: "9px 12px", fontSize: 13, color: "var(--muted)" }} role="status">搜索客户中…</div>
          ) : error ? (
            <div style={{ padding: "9px 12px", fontSize: 13, color: "var(--rose)" }} role="alert">
              {error}
              <button type="button" style={{ marginLeft: 8, border: 0, background: "none", color: "var(--brand)", cursor: "pointer", fontSize: 13 }}
                onMouseDown={(e) => e.preventDefault()} onClick={() => void load(query, 1, false)}>重试</button>
            </div>
          ) : options.length === 0 ? (
            <div style={{ padding: "9px 12px", fontSize: 13, color: "var(--muted)" }}>没有匹配的客户，换个公司名试试</div>
          ) : options.map((c, i) => (
            <button key={c.id} type="button" role="option" id={`deal-customer-opt-${c.id}`} aria-selected={c.id === value}
              style={itemStyle(i === highlight)}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => pick(c)}>
              <span>{customerOptionLabel(c)}</span>
              {c.id === value && <span style={{ color: "var(--brand)", fontSize: 13 }}>✓ 当前</span>}
            </button>
          ))}
          {options.length < total && (
            <button type="button" disabled={loading} style={{ ...itemStyle(false), justifyContent: "center", color: "var(--brand)", fontSize: 13 }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void load(query, page + 1, true)}>
              {loading ? "加载中…" : `加载更多客户（已显示 ${options.length} / 共 ${total}）`}
            </button>
          )}
          {total > 0 && (
            <div style={{ padding: "5px 12px 7px", fontSize: 13, color: "var(--muted)" }}>
              共 {total} 个匹配客户{query ? "" : "，输入公司名可缩小范围"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 商机卡阶段选择框：完整显示阶段名（原生 select 在窄卡里只露一个字），
 * 扁平圆角与全站控件统一；点选后仍走原来的推进弹窗逻辑。
 * 2026-12-17 深挖：手写菜单换 Radix DropdownMenu（与顶栏三菜单同口径）——
 * ↑↓/Home/End/打字定位、Esc 关闭、焦点归还触发按钮、贴边翻转防溢出都由
 * Radix 接管，不再自维护 portal 定位/外部点击/滚动关闭。modal=false：
 * 看板横滚与拖拽不被菜单的模态锁挡住。 */
function StageSelect({ value, disabled, onPick, pill }: { value: DealStage; disabled?: boolean; onPick: (s: DealStage) => void; pill?: boolean }) {
  // 2026-12-18 登录态真点：原 DropdownMenu 非模态时键盘高亮不移动、Tab 焦点跳走菜单仍开；
  // 改用全站统一下拉 Select（Radix Select），键盘上下/Home/End/Esc/Tab 关闭与其它下拉完全一致。
  return (
    <div className="stage-select" onDragStart={(e) => e.preventDefault()}>
      <Select
        className={pill ? "stage-select-btn stage-pill" : "stage-select-btn"}
        value={value}
        disabled={disabled}
        aria-label={`改阶段，当前${value}`}
        onChange={(e) => onPick(e.target.value as DealStage)}
      >
        {DEAL_STAGES.map((s) => (
          <option key={s} value={s}>{s}</option>
        ))}
      </Select>
    </div>
  );
}

/** 行操作：主按钮直接写「编辑」一眼看懂用途（大哥 2026-12-22 截图指 ··· 不清楚），
 * 改阶段/归档/删除收进旁边的「更多」文字菜单（Radix DropdownMenu，
 * 键盘上下/Esc/焦点归还/贴边翻转由 Radix 接管，扁平发丝线与顶栏菜单同口径）。 */
function DealActionsMenu({ deal, canDelete, busy, onEdit, onArchive, onRemove, onStage, onLost, onReopen }: {
  deal: Deal; canDelete: boolean; busy?: boolean;
  onEdit: (d: Deal) => void; onArchive: (d: Deal) => void; onRemove: (d: Deal) => void;
  onStage?: (d: Deal, stage: DealStage) => void;
  onLost?: (d: Deal) => void;
  onReopen?: (d: Deal) => void;
}) {
  return (
    <div className="deal-actions">
      <button type="button" className="deal-edit-btn" disabled={busy} aria-label={`编辑商机：${deal.title}`}
        onClick={() => onEdit(deal)} onDragStart={(e) => e.preventDefault()}>{busy ? "处理中…" : "编辑"}</button>
    <DropdownMenuPrimitive.Root modal={false}>
      <DropdownMenuPrimitive.Trigger asChild>
        <button className="deal-more-btn" disabled={busy} aria-label={`更多操作：${deal.title}`} title={busy ? "阶段变更处理中，请稍等" : "改阶段 / 丢单复盘 / 重新打开 / 归档 / 删除"}
          onDragStart={(e) => e.preventDefault()}>更多</button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content className="topbar-dropdown deal-menu" sideOffset={6} align="end" aria-label="商机操作">
          {onStage && (
            <DropdownMenuPrimitive.Sub>
              <DropdownMenuPrimitive.SubTrigger className="topbar-menu-item">改阶段<span className="deal-menu-hint">{deal.stage} ›</span></DropdownMenuPrimitive.SubTrigger>
              <DropdownMenuPrimitive.Portal>
                <DropdownMenuPrimitive.SubContent className="topbar-dropdown deal-menu" sideOffset={4} alignOffset={-4}>
                  {DEAL_STAGES.map((stage) => (
                    <DropdownMenuPrimitive.Item key={stage} className="topbar-menu-item" disabled={stage === deal.stage}
                      onSelect={() => onStage(deal, stage)}>{stage}{stage === deal.stage && <span className="deal-menu-hint">当前</span>}</DropdownMenuPrimitive.Item>
                  ))}
                </DropdownMenuPrimitive.SubContent>
              </DropdownMenuPrimitive.Portal>
            </DropdownMenuPrimitive.Sub>
          )}
          {onLost && (
            <DropdownMenuPrimitive.Item className="topbar-menu-item" disabled={deal.stage === "成交" || deal.stage === "丢单" || !!deal.archivedAt}
              onSelect={() => onLost(deal)}>
              丢单复盘{deal.stage === "成交" && <span className="deal-menu-hint">已成交请归档</span>}{deal.stage === "丢单" && <span className="deal-menu-hint">已丢单</span>}
            </DropdownMenuPrimitive.Item>
          )}
          {onReopen && (deal.stage === "成交" || deal.stage === "丢单") && (
            <DropdownMenuPrimitive.Item className="topbar-menu-item" disabled={!!deal.archivedAt}
              onSelect={() => onReopen(deal)}>
              重新打开{deal.archivedAt && <span className="deal-menu-hint">先恢复归档</span>}
            </DropdownMenuPrimitive.Item>
          )}
          <DropdownMenuPrimitive.Item className="topbar-menu-item" disabled={deal.stage !== "成交"}
            onSelect={() => onArchive(deal)}>
            归档{deal.stage !== "成交" && <span className="deal-menu-hint">只有已成交可归档</span>}
          </DropdownMenuPrimitive.Item>
          {canDelete && (
            <DropdownMenuPrimitive.Item className="topbar-menu-item is-danger" onSelect={() => onRemove(deal)}>删除</DropdownMenuPrimitive.Item>
          )}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
    </div>
  );
}

/** 上海时区今天的日期串（YYYY-MM-DD），统计口径与全站一致。 */
function shanghaiToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
}

/** 闲置天数：阶段变更至今整天数；无时间/已关闭不显示。 */
export function idleDays(deal: Deal): number | null {
  if (!deal.stageChangedAt || deal.stage === "成交" || deal.stage === "丢单" || deal.archivedAt) return null;
  const t = Date.parse(deal.stageChangedAt);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

const EMPTY_FORM: FormState = {
  customerId: "",
  title: "",
  product: "",
  quantity: "1",
  unitPrice: "",
  currency: "USD",
  nextAction: "",
  nextActionAt: "",
  expectedCloseAt: "",
};

export function Deals() {
  const route = useRoute();
  const highlightId = route.query.get("id") || "";
  useEffect(() => {
    if (!highlightId) return;
    const t = window.setTimeout(() => {
      document.querySelector(`[data-deal-id="${CSS.escape(highlightId)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 300);
    return () => window.clearTimeout(t);
  }, [highlightId]);
  const { user } = useAuth();
  const canDeleteDeal = ["manager", "admin", "super_admin"].includes(user?.role || "");
  const toast = useToast();
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Deal | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  const [stageChangingId, setStageChangingId] = useState<string | null>(null);
  // 已选客户（远程搜索选择器回显用，独立于搜索结果保存，搜不到也不会丢）。
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  // 阶段变更乐观覆盖：确认后立刻把这条商机按新阶段显示（计数/分组同步变），
  // 后端成功且刷新回来后清除；失败清除覆盖即回滚，并重开表单提示重试。
  const [optimisticDeals, setOptimisticDeals] = useState<Record<string, Partial<Deal>>>({});
  const routeQ = route.query.get("q") || "";
  const [keyword, setKeyword] = useState(routeQ);
  useEffect(() => { if (routeQ) setKeyword(routeQ); }, [routeQ]);
  // 默认阶段视图；偏好存本机（新键，避免旧版默认看板的选择盖住新默认）。
  const [view, setView] = useState<"stage" | "list" | "board">(() => {
    const saved = localStorage.getItem("anywhere-deals-view-v2");
    return saved === "list" || saved === "board" ? saved : "stage";
  });
  const switchView = (v: "stage" | "list" | "board") => { setView(v); localStorage.setItem("anywhere-deals-view-v2", v); };
  const [dragDealId, setDragDealId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const [stageForm, setStageForm] = useState<{ deal: Deal; stage: DealStage; result: string; nextAction: string; nextActionAt: string; expectedCloseAt: string; transitionReason: string; wonReason: string } | null>(null);
  const [stageError, setStageError] = useState("");
  const [stageBaseline, setStageBaseline] = useState<string | null>(null);
  // 丢单复盘表单（后端 POST /api/deals/:id/lost：原因分类+详细原因必填、复访日期可选）
  const [lostForm, setLostForm] = useState<{ deal: Deal; category: string; reason: string; revisitAt: string } | null>(null);
  const [lostError, setLostError] = useState("");
  const [lostBaseline, setLostBaseline] = useState<string | null>(null);
  // 重新打开表单（后端 POST /api/deals/:id/reopen：回退阶段默认询盘+原因必填）
  const [reopenForm, setReopenForm] = useState<{ deal: Deal; stage: DealStage; reason: string; nextAction: string; nextActionAt: string; expectedCloseAt: string } | null>(null);
  const [reopenError, setReopenError] = useState("");
  const [reopenBaseline, setReopenBaseline] = useState<string | null>(null);
  const [visibleCount,setVisibleCount]=useState(20);
  const [idleOnly, setIdleOnly] = useState(false);
  // C 版看板：左阶段栏点选，null=自动选第一个有商机的阶段；搜索/闲置筛选变化时重置回自动。
  const [boardStage, setBoardStage] = useState<DealStage | null>(null);
  const q = useQuery("deals", () => api.deals.list());
  // 客户名由 /api/deals 顺带回（customerCompany），不再为拼名/下拉全量拉客户表；
  // 新建/编辑选客户走远程搜索分页（CustomerRemoteSelect）。
  const membersQ = useQuery("members", () => api.members.list());
  const ownerById = useMemo(() => new Map((membersQ.data?.accounts ?? []).map((m) => [m.id, m.name])), [membersQ.data]);
  const ownerName = (d: Deal) => ownerById.get(d.ownerId) || (user && d.ownerId === user.id ? user.name : "");
  const serverDeals = q.data?.deals ?? [];
  const allDeals = useMemo(
    () => serverDeals.map((d) => (optimisticDeals[d.id] ? { ...d, ...optimisticDeals[d.id] } : d)),
    [serverDeals, optimisticDeals],
  );
  const companyById = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of allDeals) if (d.customerCompany) map.set(d.customerId, d.customerCompany);
    if (selectedCustomer) map.set(selectedCustomer.id, selectedCustomer.company);
    return map;
  }, [allDeals, selectedCustomer]);
  const applyOptimisticDeal = (id: string, patch: Partial<Deal>) =>
    setOptimisticDeals((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const clearOptimisticDeal = (id: string) =>
    setOptimisticDeals((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  // 服务端数据已追上乐观阶段（刷新回来/别处改的）就清覆盖，避免旧覆盖盖住新数据。
  useEffect(() => {
    for (const [id, patch] of Object.entries(optimisticDeals)) {
      const server = serverDeals.find((d) => d.id === id);
      if (server && patch.stage && server.stage === patch.stage && stageChangingId !== id) clearOptimisticDeal(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverDeals, optimisticDeals, stageChangingId]);
  const searchedDeals = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return allDeals;
    return allDeals.filter((d) =>
      [d.title, d.product, d.nextAction, companyById.get(d.customerId)].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [allDeals, keyword, companyById]);
  const deals = useMemo(
    () => (idleOnly ? searchedDeals.filter((d) => (idleDays(d) ?? 0) > 7) : searchedDeals),
    [searchedDeals, idleOnly],
  );
  const listDeals = useMemo(() => [...deals].sort((a, b) =>
    (a.nextActionAt || "9999").localeCompare(b.nextActionAt || "9999")
    || DEAL_STAGES.indexOf(a.stage) - DEAL_STAGES.indexOf(b.stage)
    || a.title.localeCompare(b.title)), [deals]);
  const byStage = (stage: string) => deals.filter((d) => d.stage === stage);
  // 一行统计（真实计算，基于当前搜索筛选结果）：在途=未成交/未丢单/未归档；已成交与下方成交分组同口径（含已归档，归档数另注），不能顶部少算、分组多算；
  // 本周要跟=下一步时间在本周日（含）之前（含已逾期）；闲置=阶段超 7 天未变（无时间数据不显示该项）。
  const stats = useMemo(() => {
    const open = deals.filter((d) => d.stage !== "成交" && d.stage !== "丢单" && !d.archivedAt);
    const byCurrency = new Map<string, number>();
    for (const d of open) byCurrency.set((d.currency || "USD").toUpperCase(), (byCurrency.get((d.currency || "USD").toUpperCase()) || 0) + d.amount);
    const amountText = [...byCurrency.entries()].map(([c, v]) => moneyText(v, c)).join(" + ");
    const today = shanghaiToday();
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const sunday = new Date(`${today}T00:00:00Z`); sunday.setUTCDate(sunday.getUTCDate() + ((7 - dow) % 7));
    const sundayText = sunday.toISOString().slice(0, 10);
    const dueThisWeek = open.filter((d) => d.nextActionAt && d.nextActionAt.slice(0, 10) <= sundayText).length;
    const withStageTime = open.filter((d) => d.stageChangedAt && !Number.isNaN(Date.parse(d.stageChangedAt)));
    const idle = withStageTime.filter((d) => Date.now() - Date.parse(d.stageChangedAt!) > 7 * 24 * 3600 * 1000).length;
    const won = deals.filter((d) => d.stage === "成交");
    return { openCount: open.length, wonCount: won.length, wonArchived: won.filter((d) => d.archivedAt).length, amountText, dueThisWeek, idle: withStageTime.length ? idle : null };
  }, [deals]);

  const openCreate = () => {
    setSelectedCustomer(null);
    setForm(EMPTY_FORM);
    setFormBaseline(formSnapshot(EMPTY_FORM));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (d: Deal) => {
    const initialForm: FormState = {
      customerId: d.customerId,
      title: d.title,
      product: d.product || "",
      quantity: String(d.quantity ?? 1),
      unitPrice: String(d.unitPrice ?? ""),
      currency: d.currency || "USD",
      nextAction: d.nextAction || "",
      nextActionAt: (d.nextActionAt || "").slice(0, 10),
      expectedCloseAt: (d.expectedCloseAt || "").slice(0, 10),
    };
    setSelectedCustomer(d.customerCompany ? { id: d.customerId, company: d.customerCompany, country: d.customerCountry || "" } : null);
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setEditing(d);
  };

  const refresh = async (): Promise<boolean> => {
    invalidateRelated("deals");
    return q.refetch();
  };

  const save = async () => {
    if (!form.customerId) {
      setSaveError("请先选一个客户。");
      return;
    }
    if (!form.title.trim()) {
      setSaveError("商机标题必填。");
      return;
    }
    if (!form.product.trim()) {
      setSaveError("产品必填。");
      return;
    }
    if (!form.nextAction.trim() || !form.nextActionAt.trim()) {
      setSaveError("下一步动作和下一步时间必填（后端要求）。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        customerId: form.customerId,
        title: form.title.trim(),
        product: form.product.trim(),
        quantity: Number(form.quantity) || 0,
        unitPrice: Number(form.unitPrice) || 0,
        currency: form.currency,
        nextAction: form.nextAction.trim(),
        nextActionAt: form.nextActionAt.trim(),
        expectedCloseAt: form.expectedCloseAt.trim(),
      };
      if (showCreate) {
        await apiClient("/api/deals", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/deals/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      await refresh();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // 下拉与拖拽共用：先弹推进表单（后端要求结果/下一步/预计成交日等），
  // 预填现有值，确认后一次带齐提交并持久化，不再只传 stage 被校验拦下。
  // 丢单复盘入口：更多菜单「丢单复盘」、改阶段选丢单、拖到丢单都打开同一表单，
  // 提交走后端 /lost（分类+详细原因必填、复访可选），成功后阶段变丢单。
  const openLost = (d: Deal) => {
    if (stageChangingId === d.id) return;
    if (d.stage === "成交") { toast.error("成交商机请归档，不能标记丢单。"); return; }
    if (d.stage === "丢单" || d.archivedAt) { toast.error("这条商机已经丢单/归档了。"); return; }
    setLostError("");
    const initial = { deal: d, category: "", reason: "", revisitAt: "" };
    setLostForm(initial);
    setLostBaseline(formSnapshot(initial));
  };

  const submitLost = async () => {
    if (!lostForm || stageChangingId === lostForm.deal.id) return;
    if (!lostForm.category) { setLostError("请选择「丢单原因分类」。"); return; }
    if (!lostForm.reason.trim()) { setLostError("请填写「详细原因」，复盘要说清为什么丢。"); return; }
    const pending = lostForm;
    setStageChangingId(pending.deal.id); setLostError("");
    // 乐观更新：先关弹窗、列表与计数立刻按「丢单」显示，行上标处理中防重复；
    // 后端失败则清覆盖回滚到原阶段，并把填好的表单重开提示重试。
    applyOptimisticDeal(pending.deal.id, { stage: "丢单", stageChangedAt: new Date().toISOString() });
    setLostForm(null);
    try {
      await apiClient(`/api/deals/${encodeURIComponent(pending.deal.id)}/lost`, {
        method: "POST",
        body: JSON.stringify({ category: pending.category, reason: pending.reason.trim(), revisitAt: pending.revisitAt }),
      });
      toast.success("已丢单复盘，商机阶段变为「丢单」。");
      if (await refresh()) clearOptimisticDeal(pending.deal.id);
    } catch (err) {
      clearOptimisticDeal(pending.deal.id);
      const message = err instanceof Error ? err.message : "丢单复盘失败";
      setLostForm(pending);
      setLostError(`${message}（已恢复到原来的「${pending.deal.stage}」阶段，可改完重试）`);
      toast.error(`丢单复盘失败，已恢复原阶段：${message}`);
    } finally {
      setStageChangingId(null);
    }
  };

  const openReopen = (d: Deal, stage: DealStage = "询盘") => {
    if (stageChangingId === d.id) return;
    if (d.archivedAt) { toast.error("已归档商机请先恢复归档，再重新打开。"); return; }
    if (d.stage !== "成交" && d.stage !== "丢单") { toast.error("只有成交或丢单商机可以重新打开。"); return; }
    setReopenError("");
    const initial = {
      deal: d,
      stage: stage === "成交" || stage === "丢单" ? "询盘" as DealStage : stage,
      reason: "",
      nextAction: "继续跟进",
      nextActionAt: shanghaiToday(),
      expectedCloseAt: (d.expectedCloseAt || "").slice(0, 10),
    };
    setReopenForm(initial);
    setReopenBaseline(formSnapshot(initial));
  };

  const submitReopen = async () => {
    if (!reopenForm || stageChangingId === reopenForm.deal.id) return;
    if (!reopenForm.reason.trim()) { setReopenError("请填写「重新打开原因」。"); return; }
    if (!reopenForm.nextAction.trim()) { setReopenError("请填写「下一步动作」。"); return; }
    if (!reopenForm.nextActionAt) { setReopenError("请填写「下一步时间」。"); return; }
    if (DEAL_STAGES.indexOf(reopenForm.stage) >= 2 && !reopenForm.expectedCloseAt) { setReopenError("重新打开到已报价及后续阶段，请填写「预计成交日期」。"); return; }
    const pending = reopenForm;
    const target = pending.stage;
    const prevBoardStage = boardStage;
    setStageChangingId(pending.deal.id); setReopenError("");
    applyOptimisticDeal(pending.deal.id, {
      stage: target, nextAction: pending.nextAction.trim(), nextActionAt: pending.nextActionAt,
      expectedCloseAt: pending.expectedCloseAt, archivedAt: undefined, stageChangedAt: new Date().toISOString(),
    });
    setReopenForm(null);
    setBoardStage(target);
    try {
      await apiClient(`/api/deals/${encodeURIComponent(pending.deal.id)}/reopen`, {
        method: "POST",
        body: JSON.stringify({
          stage: target, reason: pending.reason.trim(),
          nextAction: pending.nextAction.trim(), nextActionAt: pending.nextActionAt,
          expectedCloseAt: pending.expectedCloseAt,
        }),
      });
      toast.success(`商机已重新打开到「${target}」，原复盘记录保留在时间线。`);
      if (await refresh()) clearOptimisticDeal(pending.deal.id);
    } catch (err) {
      clearOptimisticDeal(pending.deal.id);
      setBoardStage(prevBoardStage);
      const message = err instanceof Error ? err.message : "重新打开失败";
      setReopenForm(pending);
      setReopenError(`${message}（已恢复到原来的「${pending.deal.stage}」阶段，可改完重试）`);
      toast.error(`重新打开失败，已恢复原阶段：${message}`);
    } finally {
      setStageChangingId(null);
    }
  };

  const changeStage = (d: Deal, stage: DealStage) => {
    if (stageChangingId === d.id || stage === d.stage) return;
    if (d.stage === "成交" || d.stage === "丢单") { openReopen(d, stage); return; }
    if (stage === "丢单") { openLost(d); return; }
    setStageError("");
    const initialStageForm = {
      deal: d, stage,
      result: `推进到「${stage}」`,
      nextAction: d.nextAction || "继续跟进",
      nextActionAt: (d.nextActionAt || "").slice(0, 10),
      expectedCloseAt: (d.expectedCloseAt || "").slice(0, 10),
      transitionReason: "", wonReason: "",
    };
    setStageForm(initialStageForm);
    setStageBaseline(formSnapshot(initialStageForm));
  };

  const submitStage = async () => {
    if (!stageForm || stageChangingId === stageForm.deal.id) return;
    const { deal: d, stage } = stageForm;
    const idx = DEAL_STAGES.indexOf(stage); const fromIdx = DEAL_STAGES.indexOf(d.stage);
    if (!stageForm.result.trim()) { setStageError("请填写「推进结果」。"); return; }
    if (!stageForm.nextAction.trim()) { setStageError("请填写「下一步动作」。"); return; }
    if (!stageForm.nextActionAt) { setStageError("请填写「下一步时间」。"); return; }
    if (idx >= 2 && !stageForm.expectedCloseAt) { setStageError("进入已报价及后续阶段，请填写「预计成交日期」。"); return; }
    if ((Math.abs(idx - fromIdx) > 1 || idx < fromIdx) && !stageForm.transitionReason.trim()) { setStageError("跳阶段/回退请填写「变更原因」。"); return; }
    if (stage === "成交" && !stageForm.wonReason.trim()) { setStageError("确认成交请填写「成交依据」（客户确认依据）。"); return; }
    const pending = stageForm;
    setStageChangingId(d.id); setStageError("");
    applyOptimisticDeal(d.id, {
      stage, nextAction: pending.nextAction.trim(), nextActionAt: pending.nextActionAt,
      expectedCloseAt: pending.expectedCloseAt, stageChangedAt: new Date().toISOString(),
    });
    setStageForm(null);
    try {
      await apiClient(`/api/deals/${encodeURIComponent(d.id)}/stage`, {
        method: "PATCH",
        body: JSON.stringify({
          stage, result: pending.result.trim(), nextAction: pending.nextAction.trim(),
          nextActionAt: pending.nextActionAt, expectedCloseAt: pending.expectedCloseAt,
          transitionReason: pending.transitionReason.trim(), wonReason: pending.wonReason.trim(),
        }),
      });
      toast.success(`商机已推进到「${stage}」。`);
      if (await refresh()) clearOptimisticDeal(d.id);
    } catch (err) {
      clearOptimisticDeal(d.id);
      const message = err instanceof Error ? err.message : "改阶段失败";
      setStageForm(pending);
      setStageError(`${message}（已恢复到原来的「${d.stage}」阶段，可改完重试）`);
      toast.error(`改阶段失败，已恢复原阶段：${message}`);
    } finally {
      setStageChangingId(null);
    }
  };

  const archiveDeal = async (d: Deal) => {
    if (stageChangingId === d.id) return;
    try {
      await apiClient(`/api/deals/${encodeURIComponent(d.id)}/archive`, { method: "POST", body: "{}" });
      await refresh(); toast.success("商机已归档。");
    } catch (err) { toast.error(err instanceof Error ? err.message : "归档失败"); }
  };

  const remove = async (d: Deal) => {
    if (stageChangingId === d.id) return;
    if (!await confirmDialog(`确定删除商机「${d.title}」吗？它的跟进事件和待办会一起删掉；有关联单据时删不了。`, { danger: true })) return;
    try {
      await apiClient(`/api/deals/${encodeURIComponent(d.id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="deals-head">
        <div className="deals-head-title">
          <h1>商机</h1>
          <p className="deals-subtitle" aria-label="商机统计">
            {q.data ? (<>
              {(keyword.trim() || idleOnly) && <span>筛选后统计：</span>}
              <span>在途 {stats.openCount}（不含已成交 {stats.wonCount}{stats.wonArchived ? `，其中已归档 ${stats.wonArchived}` : ""}）{stats.amountText ? ` · ${stats.amountText}` : ""} · 本周要跟 {stats.dueThisWeek}</span>
              {stats.idle ? (
                <button type="button" className={`deals-idle-filter${idleOnly ? " is-on" : ""}`} aria-pressed={idleOnly}
                  onClick={() => { setIdleOnly((v) => !v); setVisibleCount(20); setBoardStage(null); }}>
                  闲置超 7 天 {stats.idle}{idleOnly ? " · 只看这些，点我取消" : " · 点我只看这些"}
                </button>
              ) : null}
              {(keyword.trim() || idleOnly) ? <span> · 筛选后 {deals.length} / {allDeals.length} 条</span> : null}
            </>) : "加载中"}
          </p>
        </div>
      </div>
      <div className="deals-toolbar">
        <Input className="deals-search" placeholder="搜索商机、产品、客户" value={keyword} onChange={(e) => {setKeyword(e.target.value);setVisibleCount(20);setBoardStage(null);}} aria-label="搜索商机、产品、客户" />
        <div className="deals-view-pill" role="group" aria-label="视图切换">
          <button aria-pressed={view === "stage"} className={view === "stage" ? "is-on" : ""} onClick={() => switchView("stage")}>阶段</button>
          <button aria-pressed={view === "list"} className={view === "list" ? "is-on" : ""} onClick={() => switchView("list")}>列表</button>
          <button aria-pressed={view === "board"} className={view === "board" ? "is-on" : ""} onClick={() => switchView("board")}>看板</button>
        </div>
        <Button className="deals-new-btn" onClick={openCreate}>新建商机</Button>
      </div>
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : deals.length === 0 ? (
        <Card>
          {idleOnly && searchedDeals.length > 0 ? (
            <EmptyState compact title="没有闲置超 7 天的商机" hint="当前搜索范围内没有阶段超 7 天未变的商机，清除筛选可查看全部商机。"
              action={<Button variant="subtle" onClick={() => setIdleOnly(false)}>清除筛选</Button>} />
          ) : (
            <ListEmptyState compact noun="商机" keyword={keyword} onClear={() => { setKeyword(""); setIdleOnly(false); }} title="还没有商机" hint="客户推进到报价阶段后，会自动出现在这里；也可以手工建。" action={<Button variant="subtle" onClick={openCreate}>新建商机</Button>} />
          )}
        </Card>
      ) : view === "stage" ? (
        <div className="deals-groups">
          {(() => {
            const emptyStages = DEAL_STAGES.filter((stage) => byStage(stage).length === 0);
            let emptyRendered = false;
            return DEAL_STAGES.map((stage) => {
              const list = byStage(stage);
              if (list.length === 0) {
                if (emptyRendered) return null;
                emptyRendered = true;
                return (
                  <section key="empty-stages" className="deals-group deals-group-empty" aria-label="空阶段">
                    <div className="deals-group-head"><span>{emptyStages.join(" · ")}</span><span>0</span></div>
                    <div className="deals-group-empty-text">暂无商机</div>
                  </section>
                );
              }
              const totalsByCurrency = new Map<string, number>();
              for (const d of list) totalsByCurrency.set((d.currency || "USD").toUpperCase(), (totalsByCurrency.get((d.currency || "USD").toUpperCase()) || 0) + d.amount);
              const totalText = [...totalsByCurrency.entries()].map(([c, v]) => moneyText(v, c)).join(" + ");
              return (
                <section key={stage} className="deals-group" aria-label={`${stage}阶段商机`}>
                  <div className="deals-group-head"><span>{stage}</span><span>{list.length}{totalText ? ` · ${totalText}` : ""}</span></div>
                  {list.slice(0,visibleCount).map((d) => (
                    <div key={d.id} data-deal-id={d.id} className={`deals-row${d.id === highlightId ? " is-highlight" : ""}`}>
                      <div className="deals-row-main">
                        <div className="deals-row-title">{d.title}<SampleBadge name={d.title} />{stageChangingId === d.id && <span role="status" style={{ marginLeft: 8, fontSize: 13, color: "var(--muted)" }}>处理中…</span>}</div>
                        <div className="deals-row-meta">{[d.product || "—", companyById.get(d.customerId), d.nextAction ? `下一步${d.nextAction}` : ""].filter(Boolean).join(" · ")}</div>
                      </div>
                      <div className="deals-row-amount">{moneyText(d.amount, d.currency)}</div>
                      <StageSelect pill value={d.stage} disabled={stageChangingId === d.id} onPick={(next) => changeStage(d, next)} />
                      <DealActionsMenu deal={d} canDelete={canDeleteDeal} busy={stageChangingId === d.id} onEdit={openEdit} onArchive={archiveDeal} onRemove={remove} onLost={openLost} onReopen={(d) => openReopen(d)} />
                    </div>
                  ))}
                </section>
              );
            });
          })()}
        </div>
      ) : view === "list" ? (
        <Card>
          <div className="deals-list-note">按下一步时间升序（越早越靠前），同日按阶段顺序</div>
          <div className="table-wrap">
            <table className="table deals-table">
              <thead><tr><th>商机</th><th>客户</th><th>阶段</th><th className="num">金额</th><th>下一步</th><th>下一步时间</th><th aria-label="操作" /></tr></thead>
              <tbody>
                {listDeals.slice(0,visibleCount).map((d) => (
                  <tr key={d.id} data-deal-id={d.id} className={d.id === highlightId ? "is-highlight" : undefined}>
                    <td><div className="kanban-card-title">{d.title}<SampleBadge name={d.title} />{stageChangingId === d.id && <span role="status" style={{ marginLeft: 8, fontSize: 13, color: "var(--muted)" }}>处理中…</span>}</div>
                      <div className="kanban-card-meta">{d.product || "—"} · {d.quantity} × {moneyText(d.unitPrice, d.currency)}</div></td>
                    <td>{companyById.get(d.customerId) || "—"}</td>
                    <td className="deals-table-stage"><StageSelect value={d.stage} disabled={stageChangingId === d.id} onPick={(s) => changeStage(d, s)} /></td>
                    <td className="num"><b>{moneyText(d.amount, d.currency)}</b></td>
                    <td>{d.nextAction || "—"}</td>
                    <td>{d.nextActionAt ? d.nextActionAt.slice(0, 10) : "—"}</td>
                    <td><DealActionsMenu deal={d} canDelete={canDeleteDeal} busy={stageChangingId === d.id} onEdit={openEdit} onArchive={archiveDeal} onRemove={remove} onLost={openLost} onReopen={(d) => openReopen(d)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {deals.length === 0 && <ListEmptyState compact noun="商机" keyword={keyword} onClear={() => setKeyword("")} title="还没有商机" hint="客户推进到报价阶段后，会自动出现在这里。" action={<Button variant="subtle" onClick={openCreate}>新建商机</Button>} />}
          </div>
        </Card>
      ) : (
        (() => {
          // C 版看板：左阶段栏（名+计数+金额，选中蓝，空阶段合并一行）+ 右该阶段商机列表。
          const stageTotal = (stage: DealStage) => {
            const totals = new Map<string, number>();
            for (const d of byStage(stage)) totals.set((d.currency || "USD").toUpperCase(), (totals.get((d.currency || "USD").toUpperCase()) || 0) + d.amount);
            return [...totals.entries()].map(([c, v]) => moneyText(v, c)).join(" + ");
          };
          const nonEmpty = DEAL_STAGES.filter((stage) => byStage(stage).length > 0);
          const emptyStages = DEAL_STAGES.filter((stage) => byStage(stage).length === 0);
          const activeStage: DealStage = boardStage ?? nonEmpty[0] ?? DEAL_STAGES[0];
          const activeList = byStage(activeStage);
          const dropProps = (stage: DealStage) => ({
            onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDragOverStage(stage); },
            onDragLeave: () => setDragOverStage((v) => (v === stage ? null : v)),
            onDrop: (e: React.DragEvent) => {
              e.preventDefault(); setDragOverStage(null);
              const id = e.dataTransfer.getData("text/plain") || dragDealId;
              const deal = allDeals.find((d) => d.id === id);
              setDragDealId(null);
              if (deal) void changeStage(deal, stage);
            },
          });
          return (
            <div className="deals-board-c">
              <nav className="deals-board-stages" aria-label="商机阶段">
                {nonEmpty.map((stage) => (
                  <button key={stage} type="button" aria-pressed={stage === activeStage}
                    className={`deals-board-stage${stage === activeStage ? " is-on" : ""}${dragOverStage === stage ? " is-drop" : ""}`}
                    onClick={() => { setBoardStage(stage); setVisibleCount(20); }} {...dropProps(stage)}>
                    <span className="deals-board-stage-main"><span>{stage}</span><b>{byStage(stage).length}</b></span>
                    <span className="deals-board-stage-amt">{stageTotal(stage)}</span>
                  </button>
                ))}
                {emptyStages.length > 0 && (
                  <div className="deals-board-stage deals-board-stage-empty" aria-label="空阶段">
                    <span className="deals-board-stage-main"><span>空阶段</span><b>0</b></span>
                    <span className="deals-board-empty-names">
                      {emptyStages.map((stage) => (
                        <button key={stage} type="button" aria-pressed={stage === activeStage}
                          className={`deals-board-empty-name${stage === activeStage ? " is-on" : ""}${dragOverStage === stage ? " is-drop" : ""}`}
                          onClick={() => { setBoardStage(stage); setVisibleCount(20); }} {...dropProps(stage)}>{stage}</button>
                      ))}
                    </span>
                  </div>
                )}
              </nav>
              <section className={`deals-board-list${activeList.length > visibleCount ? " has-more-bar" : ""}`} aria-label={`${activeStage}阶段商机`}>
                <div className="deals-board-list-head">
                  <span>{activeStage} · {activeList.length}</span>
                  <span>{stageTotal(activeStage)}</span>
                </div>
                {activeList.length === 0 ? (
                  <EmptyState compact title="暂无商机" hint={`「${activeStage}」阶段现在没有商机，拖商机到左侧阶段名可改到这一阶段。`} />
                ) : (<>
                  {activeList.slice(0, visibleCount).map((d: Deal, i: number) => {
                    const idle = idleDays(d);
                    return (
                      <div key={d.id} data-deal-id={d.id}
                        className={`deals-board-row kanban-card-enter${d.id === highlightId ? " is-highlight" : ""}`}
                        style={{ "--i": i, cursor: "grab", opacity: dragDealId === d.id ? 0.5 : 1 } as React.CSSProperties}
                        draggable={stageChangingId !== d.id}
                        onDragStart={(e) => { setDragDealId(d.id); e.dataTransfer.setData("text/plain", d.id); e.dataTransfer.effectAllowed = "move"; }}
                        onDragEnd={() => { setDragDealId(null); setDragOverStage(null); }}>
                        <div className="deals-board-row-main">
                          <div className="kanban-card-title">{d.title}<SampleBadge name={d.title} />{stageChangingId === d.id && <span role="status" style={{ marginLeft: 8, fontSize: 13, color: "var(--muted)" }}>处理中…</span>}
                            {idle !== null && idle >= 1 && <span className={`deal-idle-badge${idle > 7 ? " is-warn" : ""}`}>闲置 {idle} 天</span>}
                          </div>
                          <div className="kanban-card-meta">{[companyById.get(d.customerId), ownerName(d)].filter(Boolean).join(" · ") || "—"}</div>
                          <div className="kanban-card-meta">{d.product || "—"} · {d.quantity} × {moneyText(d.unitPrice, d.currency)}{d.nextAction ? ` · 下一步：${d.nextAction}` : ""}</div>
                        </div>
                        <div className="kanban-card-amount">{moneyText(d.amount, d.currency)}</div>
                        <DealActionsMenu deal={d} canDelete={canDeleteDeal} busy={stageChangingId === d.id} onEdit={openEdit} onArchive={archiveDeal} onRemove={remove} onStage={changeStage} onLost={openLost} onReopen={(d) => openReopen(d)} />
                      </div>
                    );
                  })}
                  {activeList.length > visibleCount && (
                    <div className="deals-board-more">
                      <button type="button" className="kanban-col-more deals-board-more-btn" onClick={() => setVisibleCount((v) => v + 50)}>加载更多（已显示 {Math.min(visibleCount, activeList.length)} / 共 {activeList.length} 条，还剩 {activeList.length - visibleCount} 条）</button>
                    </div>
                  )}
                </>)}
              </section>
            </div>
          );
        })()
      )}

      {view !== "board" && deals.length>visibleCount && <div className="deals-load-more"><button type="button" className="kanban-col-more deals-board-more-btn" onClick={()=>setVisibleCount(v=>v+50)}>加载更多（已显示 {Math.min(visibleCount,deals.length)} / 共 {deals.length} 条，还剩 {deals.length-visibleCount} 条）</button></div>}
      {lostForm && (
        <Modal title={`丢单复盘：${lostForm.deal.title}（${lostForm.deal.stage} → 丢单）`} onClose={() => setLostForm(null)} dirty={isFormDirty(lostForm, lostBaseline)} busy={stageChangingId === lostForm.deal.id}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>丢单原因分类 *
              <Select value={lostForm.category} onChange={(e) => setLostForm({ ...lostForm, category: e.target.value })} aria-label="丢单原因分类">
                <option value="">请选择原因分类</option>
                {["价格太高", "客户没预算", "选了竞品", "需求取消", "联系不上", "交期不合", "其他"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>详细原因 *
              <Input value={lostForm.reason} onChange={(e) => setLostForm({ ...lostForm, reason: e.target.value })} placeholder="例如：客户嫌报价比竞品高 15%，谈了两轮没谈下来" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>复访日期（可选）
              <DatePicker value={lostForm.revisitAt} onChange={(v) => setLostForm({ ...lostForm, revisitAt: v })} />
            </label>
            {lostError && <div className="form-error" role="alert">{lostError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <ModalCancelButton disabled={stageChangingId === lostForm.deal.id} />
              <Button onClick={submitLost} disabled={stageChangingId === lostForm.deal.id}>{stageChangingId === lostForm.deal.id ? "提交中…" : "确认丢单复盘"}</Button>
            </div>
          </div>
        </Modal>
      )}
      {reopenForm && (
        <Modal title={`重新打开：${reopenForm.deal.title}（${reopenForm.deal.stage} → 在途）`} onClose={() => setReopenForm(null)} dirty={isFormDirty(reopenForm, reopenBaseline)} busy={stageChangingId === reopenForm.deal.id}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>回退到阶段 *
              <Select value={reopenForm.stage} onChange={(e) => setReopenForm({ ...reopenForm, stage: e.target.value as DealStage })} aria-label="回退到阶段">
                {DEAL_STAGES.filter((stage) => stage !== "成交" && stage !== "丢单").map((stage) => (
                  <option key={stage} value={stage}>{stage}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>重新打开原因 *
              <Input value={reopenForm.reason} onChange={(e) => setReopenForm({ ...reopenForm, reason: e.target.value })} placeholder="例如：客户回来了，重新谈价格" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>下一步动作 *
              <Input value={reopenForm.nextAction} onChange={(e) => setReopenForm({ ...reopenForm, nextAction: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>下一步时间 *
                <DatePicker value={reopenForm.nextActionAt} onChange={(v) => setReopenForm({ ...reopenForm, nextActionAt: v })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>预计成交日期{DEAL_STAGES.indexOf(reopenForm.stage) >= 2 ? " *" : ""}
                <DatePicker value={reopenForm.expectedCloseAt} onChange={(v) => setReopenForm({ ...reopenForm, expectedCloseAt: v })} />
              </label>
            </div>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>原{reopenForm.deal.stage === "丢单" ? "丢单复盘" : "成交依据"}会保留在商机时间线里，不会删。</p>
            {reopenError && <div className="form-error" role="alert">{reopenError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <ModalCancelButton disabled={stageChangingId === reopenForm.deal.id} />
              <Button onClick={submitReopen} disabled={stageChangingId === reopenForm.deal.id}>{stageChangingId === reopenForm.deal.id ? "提交中…" : `确认重新打开到「${reopenForm.stage}」`}</Button>
            </div>
          </div>
        </Modal>
      )}
      {stageForm && (
        <Modal title={`推进阶段：${stageForm.deal.title}（${stageForm.deal.stage} → ${stageForm.stage}）`} onClose={() => setStageForm(null)} dirty={isFormDirty(stageForm, stageBaseline)} busy={stageChangingId === stageForm.deal.id}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>推进结果 *
              <Input value={stageForm.result} onChange={(e) => setStageForm({ ...stageForm, result: e.target.value })} placeholder="例如：客户确认报价，进入样品" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>下一步动作 *
              <Input value={stageForm.nextAction} onChange={(e) => setStageForm({ ...stageForm, nextAction: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>下一步时间 *
                <DatePicker value={stageForm.nextActionAt} onChange={(v) => setStageForm({ ...stageForm, nextActionAt: v })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>预计成交日期{DEAL_STAGES.indexOf(stageForm.stage) >= 2 ? " *" : ""}
                <DatePicker value={stageForm.expectedCloseAt} onChange={(v) => setStageForm({ ...stageForm, expectedCloseAt: v })} />
              </label>
            </div>
            {(Math.abs(DEAL_STAGES.indexOf(stageForm.stage) - DEAL_STAGES.indexOf(stageForm.deal.stage)) > 1 || DEAL_STAGES.indexOf(stageForm.stage) < DEAL_STAGES.indexOf(stageForm.deal.stage)) && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>变更原因（跳阶段/回退必填）*
                <Input value={stageForm.transitionReason} onChange={(e) => setStageForm({ ...stageForm, transitionReason: e.target.value })} />
              </label>
            )}
            {stageForm.stage === "成交" && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>成交依据（客户确认依据）*
                <Input value={stageForm.wonReason} onChange={(e) => setStageForm({ ...stageForm, wonReason: e.target.value })} placeholder="例如：客户已付定金 / 已签 PI" />
              </label>
            )}
            {stageError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{stageError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <ModalCancelButton disabled={stageChangingId === stageForm.deal.id} />
              <Button onClick={submitStage} disabled={stageChangingId === stageForm.deal.id}>{stageChangingId === stageForm.deal.id ? "推进中…" : `确认推进到「${stageForm.stage}」`}</Button>
            </div>
          </div>
        </Modal>
      )}
      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建商机" : `编辑商机：${editing?.title}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "grid", gap: 4, fontSize: 13 }}>
              <span>客户 *</span>
              <CustomerRemoteSelect
                value={form.customerId}
                selected={selectedCustomer}
                disabled={saving}
                onPick={(c) => {
                  setSelectedCustomer(c);
                  setForm((f) => ({ ...f, customerId: c?.id ?? "" }));
                }}
              />
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              商机标题 *
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：阿联酋经销商首批订单" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              产品 *
              <Input value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} placeholder="产品名" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                数量
                <Input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单价
                <Input value={form.unitPrice} onChange={(e) => setForm({ ...form, unitPrice: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 100 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              下一步动作 *
              <Input value={form.nextAction} onChange={(e) => setForm({ ...form, nextAction: e.target.value })} placeholder="例如：发报价单" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                下一步时间 *
                <DatePicker value={form.nextActionAt} onChange={(v) => setForm({ ...form, nextActionAt: v })} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                预计成交日
                <DatePicker value={form.expectedCloseAt} onChange={(v) => setForm({ ...form, expectedCloseAt: v })} />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
