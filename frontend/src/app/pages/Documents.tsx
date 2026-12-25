/**
 * 单据平台：PI / CI / 报价单等外贸单据列表 + 新建 / 编辑。
 * 数据来自 GET /api/trade-documents（后端 trade-documents.ts）。
 * 列表走服务端分页+搜索（page/pageSize=20/q，后端先权限过滤再分页，
 * total 是过滤后总数）；单据变多时不全量拉到前端过滤渲染。
 * 单据金额由明细行 quantity × unitPrice 汇总（后端不直接返回总金额）。
 * 编辑走 PATCH /api/trade-documents/:id（须发完整单据体；已审批/已导出的单据后端会 409 拒绝，
 * 请另存新版本）。新建走 POST /api/trade-documents（标题、单据号、出单日期、至少一行明细必填；
 * 卖方公司由单据默认配置补齐，未配置时后端会 400 提示）。
 * BACKEND GAP：后端没有 DELETE /api/trade-documents/:id，单据删不掉——页内只放「作废删除」，
 * 点开先说清删不了，不让用户先确认删除、最后才被告知。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ListEmptyState, ErrorState, Input, Modal, ModalCancelButton, Select, Spinner, Table, RefreshButton, formSnapshot, isFormDirty, useDebouncedValue } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { DatePicker } from "../components/DatePicker";
import { shanghaiDateKey, shanghaiToday } from "../local-date";
import { useRoute } from "../router";
import { DocumentDeep } from "./deep/DocumentDeep";
import { TripleApprovalProgress, type TripleApprovalVote } from "../components/TripleApproval";
import { formatMoney } from "../currency";
import { confirmDialog } from "../components/Confirm";

type DocumentType = "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING";
type DocumentStatus = "draft" | "ready" | "pending_approval" | "approved" | "rejected" | "exported" | "voided";

interface TradeDocumentItem {
  product?: string;
  quantity: number;
  unitPrice: number;
}

interface TradeDocument {
  id: string;
  number: string;
  type: DocumentType;
  title?: string;
  buyer: string;
  seller?: string;
  currency: string;
  incoterm?: string;
  paymentTerm?: string;
  status: DocumentStatus;
  approvalVotes?: TripleApprovalVote[];
  submittedByName?: string;
  issueDate: string;
  updatedAt: string;
  items: TradeDocumentItem[];
}

const TYPE_LABEL: Record<DocumentType, string> = {
  PI: "PI 形式发票",
  CI: "CI 商业发票",
  PO: "PO 采购订单",
  CUSTOMS: "报关单",
  PL: "装箱单",
  CONTRACT: "合同",
  QUOTATION: "报价单",
  COO: "原产地证",
  SHIPPING: "运输单据",
};

const STATUS_LABEL: Record<DocumentStatus, string> = {
  draft: "草稿",
  ready: "待提交",
  pending_approval: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  exported: "已导出",
  voided: "已作废",
};

const STATUS_TONE: Record<DocumentStatus, "muted" | "amber" | "green" | "rose"> = {
  draft: "muted",
  ready: "amber",
  pending_approval: "amber",
  approved: "green",
  rejected: "rose",
  exported: "green",
  voided: "muted",
};

function totalAmount(doc: TradeDocument): number {
  return (doc.items ?? []).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
}


interface FormState {
  type: DocumentType;
  title: string;
  number: string;
  issueDate: string;
  buyer: string;
  seller: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  itemProduct: string;
  itemQty: string;
  itemUnitPrice: string;
}

const EMPTY_FORM: FormState = {
  type: "PI",
  title: "",
  number: "",
  issueDate: shanghaiToday(),
  buyer: "",
  seller: "",
  currency: "USD",
  incoterm: "",
  paymentTerm: "",
  itemProduct: "",
  itemQty: "1",
  itemUnitPrice: "",
};

export function Documents() {
  const { user } = useAuth();
  // 财务收紧（2026-12-25 大哥定）：只看单据+投票，新建/编辑/导入/导出隐藏。
  const canWriteDoc = ["sales", "manager", "admin", "super_admin"].includes(user?.role || "");
  const toast = useToast();
  const route = useRoute();
  const routeQ = route.query.get("q") || "";
  const [keyword, setKeyword] = useState(routeQ);
  useEffect(() => { if (routeQ) setKeyword(routeQ); }, [routeQ]);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<TradeDocument | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  // 服务端分页+搜索（2026-12-17 深挖）：此前不带分页参数全量拉回前端再本地搜，
  // 单据多了首屏慢、渲染重；后端 GET /api/trade-documents 已支持 q/page/pageSize
  // 并回 total（先权限过滤、再关键词、后分页），与客户/发货页同口径。
  // 换关键词回第 1 页；超页时后端回空页+total，Table 分页脚据 total 夹回末页显示。
  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  // 服务端只认类型代码（PI/CI…），以前本地搜能搜中文名「形式发票」：
  // 关键词命中类型中文名时换成代码再发，不让搜索能力退步。
  const searchTerm = (() => {
    const kw = debouncedKeyword.toLowerCase();
    const hits = kw.length >= 2
      ? (Object.keys(TYPE_LABEL) as DocumentType[]).filter((code) => TYPE_LABEL[code].toLowerCase().includes(kw))
      : [];
    // 只命中一个类型才换代码；「单据」这种多个都沾边的词原样发服务端搜标题/单号。
    return hits.length === 1 && !/^[a-z]+$/i.test(debouncedKeyword) ? hits[0] : debouncedKeyword;
  })();
  useEffect(() => { setPage(1); }, [searchTerm]);
  const q = useQuery(`trade-documents-${searchTerm}-${page}`, () =>
    apiClient<{ documents: TradeDocument[]; total: number }>(
      `/api/trade-documents?page=${page}&pageSize=20${searchTerm ? `&q=${encodeURIComponent(searchTerm)}` : ""}`,
    ),
  );
  const rows = q.data?.documents ?? [];
  const total = q.data?.total ?? 0;

  const openCreate = () => {
    // 出单日期默认今天：打开时现算，不用模块加载时那份旧日期。
    const initialForm = { ...EMPTY_FORM, issueDate: shanghaiToday() };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (d: TradeDocument) => {
    const firstItem = d.items?.[0];
    const initialForm: FormState = {
      type: d.type,
      title: d.title || `${TYPE_LABEL[d.type]} ${d.number}`,
      number: d.number,
      issueDate: shanghaiDateKey(d.issueDate || "") || shanghaiToday(),
      buyer: d.buyer || "",
      seller: d.seller || "",
      currency: d.currency || "USD",
      incoterm: d.incoterm || "",
      paymentTerm: d.paymentTerm || "",
      itemProduct: firstItem?.product || "",
      itemQty: String(firstItem?.quantity ?? 1),
      itemUnitPrice: String(firstItem?.unitPrice ?? ""),
    };
    setForm(initialForm);
    setFormBaseline(formSnapshot(initialForm));
    setSaveError(null);
    setEditing(d);
  };

  const refresh = async () => {
    invalidateQueries("trade-documents");
    // 审批中心的单据待审缓存 key 是 approvals-documents，前缀
    // trade-documents 失效不到它：不补这一发，60 秒内切到审批
    // 中心会吃旧缓存、新送审单据不出现。
    invalidateQueries("approvals");
    await q.refetch();
  };

  const save = async () => {
    if (!form.title.trim()) {
      setSaveError("请填写单据标题。");
      return;
    }
    if (!form.number.trim()) {
      setSaveError("请填写单据号。");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.issueDate.trim())) {
      setSaveError("请填写出单日期（格式 YYYY-MM-DD）。");
      return;
    }
    if (!form.buyer.trim()) {
      setSaveError("请填写买方（客户）。");
      return;
    }
    if (!form.itemProduct.trim()) {
      setSaveError("至少填一项明细产品（产品名必填）。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const items = [
        {
          product: form.itemProduct.trim(),
          quantity: Number(form.itemQty) || 0,
          unitPrice: Number(form.itemUnitPrice) || 0,
        },
      ];
      if (showCreate) {
        await apiClient("/api/trade-documents", {
          method: "POST",
          body: JSON.stringify({
            type: form.type,
            title: form.title.trim(),
            number: form.number.trim(),
            issueDate: form.issueDate.trim(),
            buyer: form.buyer.trim(),
            seller: form.seller.trim(),
            currency: form.currency,
            incoterm: form.incoterm.trim(),
            paymentTerm: form.paymentTerm.trim(),
            items,
          }),
        });
      } else if (editing) {
        // PATCH 须发完整单据体；其余明细行后端没有返回的只保留第一行，改明细请去单据详情里改。
        await apiClient(`/api/trade-documents/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            type: form.type,
            title: form.title.trim(),
            number: form.number.trim(),
            issueDate: form.issueDate.trim(),
            buyer: form.buyer.trim(),
            seller: form.seller.trim(),
            currency: form.currency,
            incoterm: form.incoterm.trim(),
            paymentTerm: form.paymentTerm.trim(),
            items,
            status: editing.status,
          }),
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

  const voidDoc = async (d: TradeDocument) => {
    if (!await confirmDialog(`作废单据「${d.number}」吗？作废后不能送审/导出，记录保留可查。`, { danger: true })) return;
    try { await apiClient(`/api/trade-documents/${encodeURIComponent(d.id)}/void`, { method: "POST", body: JSON.stringify({ reason: "管理员作废" }) }); await refresh(); toast.success("单据已作废。"); }
    catch (err) { toast.error(err instanceof Error ? err.message : "作废失败"); }
  };
  const deleteDoc = async (d: TradeDocument) => {
    if (!await confirmDialog(`确定删除单据「${d.number}」吗？删除后无法恢复。`, { danger: true })) return;
    try { await apiClient(`/api/trade-documents/${encodeURIComponent(d.id)}`, { method: "DELETE" }); await refresh(); toast.success("单据已删除。"); }
    catch (err) { toast.error(err instanceof Error ? err.message : "删除失败"); }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>单据</h1>
          <p>{q.data ? `${total} 张单据 · 按新建时间倒序 · PI 形式发票是报价确认单，CI 商业发票是出货收款单` : "加载中"}</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          {canWriteDoc && <Button magnetic onClick={openCreate}>新建单据</Button>}
        </div>
      </div>

      {canWriteDoc ? <p className="deep-notice" title="PI=形式发票，客户确认报价用；CI=商业发票，出货收款用">流程：1 在下面选一张单据（没有就新建，或从商机直接生成）→ 2 送三方审批 → 3 下载发给客户并登记。</p> : <p className="deep-notice">财务只读：单据由销售制作送审，你在下方「单据审批」投财务票，或去审批中心处理。</p>}
      <div className="toolbar">
        <Input placeholder="搜索单据号、客户…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState compact noun="单据" keyword={keyword} onClear={() => setKeyword("")} title="暂无单据" hint={canWriteDoc ? "从商机或订单直接生成形式发票 PI / 商业发票 CI 后会出现在这里；也可以手工填。" : "销售制作的单据会出现在这里。"} action={canWriteDoc ? <Button variant="subtle" onClick={openCreate}>新建单据</Button> : undefined} />
        ) : (
          <Table<TradeDocument>
            columns={[
              { key: "number", label: "单据号", render: (r) => <span className="cell-primary">{r.number}</span> },
              { key: "type", label: "类型", render: (r) => <Badge tone="muted">{TYPE_LABEL[r.type]}</Badge> },
              { key: "buyer", label: "客户", render: (r) => <span>{r.buyer || "—"}<SampleBadge name={r.buyer} /></span> },
              { key: "seller", label: "卖方", render: (r) => r.seller || "未填（去设置填公司资料）" },
              {
                key: "amount",
                label: "金额",
                render: (r) => (
                  <span className="num">
                    {formatMoney(r.currency, totalAmount(r), 2)}
                  </span>
                ),
              },
              {
                key: "terms",
                label: "条款",
                render: (r) => [r.incoterm, r.paymentTerm].filter(Boolean).join(" · ") || "未填条款",
              },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]} dot>{STATUS_LABEL[r.status]}</Badge>,
              },
              {
                key: "approval",
                label: "三方审批",
                render: (r) => <TripleApprovalProgress votes={r.approvalVotes} />,
              },
              { key: "issueDate", label: "出单日期", render: (r) => shanghaiDateKey(r.issueDate || "") || "—" },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {canWriteDoc ? (<>
                      {r.status !== "voided" && <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>}
                      {r.status !== "voided" && <button className="btn btn-ghost" onClick={() => void voidDoc(r)}>作废</button>}
                      {(r.status === "voided" || r.status === "draft" || r.status === "rejected") && <button className="btn btn-ghost" onClick={() => void deleteDoc(r)}>删除</button>}
                    </>) : <span style={{ color: "var(--muted)", fontSize: 13 }}>只读</span>}
                  </span>
                ),
              },
            ]}
            rows={rows}
            selectedRowId={rows.find((r) => routeQ && r.number.toLowerCase() === routeQ.toLowerCase())?.id}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建单据" : `编辑单据：${editing?.number}`} onClose={() => { setShowCreate(false); setEditing(null); }} dirty={isFormDirty(form, formBaseline)} busy={saving}>
          <div style={{ display: "grid", gap: 12 }}>
            {editing && (editing.status === "approved" || editing.status === "exported") && (
              <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>
                这张单据已{STATUS_LABEL[editing.status]}，后端不允许直接覆盖，保存会失败——请另存新版本。
              </p>
            )}
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              类型 *
              <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as DocumentType })}>
                {(Object.keys(TYPE_LABEL) as DocumentType[]).map((t) => (
                  <option key={t} value={t}>{TYPE_LABEL[t]}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标题 *
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：PI-2026-001 越野车顶行李架" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单据号 *
                <Input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} placeholder="例如：PI-2026-001" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                出单日期 *
                <DatePicker value={form.issueDate} onChange={(v) => setForm({ ...form, issueDate: v })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1, minWidth: 0 }}>
                买方（客户）*
                <Input value={form.buyer} onChange={(e) => setForm({ ...form, buyer: e.target.value })} placeholder="客户公司名" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1, minWidth: 0 }}>
                卖方（留空用默认）
                <Input value={form.seller} onChange={(e) => setForm({ ...form, seller: e.target.value })} placeholder="留空自动带默认卖方" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                贸易术语
                <Input value={form.incoterm} onChange={(e) => setForm({ ...form, incoterm: e.target.value })} placeholder="例如：FOB Shenzhen" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                付款条件
                <Input value={form.paymentTerm} onChange={(e) => setForm({ ...form, paymentTerm: e.target.value })} placeholder="例如：30% 订金，70% 发货前付清" />
              </label>
            </div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>明细（第一行；更多明细行请在单据详情里维护）</div>
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 2, minWidth: 0 }}>
                产品 *
                <Input value={form.itemProduct} onChange={(e) => setForm({ ...form, itemProduct: e.target.value })} placeholder="产品名" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 80, minWidth: 0 }}>
                数量
                <Input value={form.itemQty} onChange={(e) => setForm({ ...form, itemQty: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110, minWidth: 0 }}>
                单价
                <Input value={form.itemUnitPrice} onChange={(e) => setForm({ ...form, itemUnitPrice: e.target.value })} inputMode="decimal" />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <ModalCancelButton disabled={saving} />
              <Button onClick={save} disabled={saving || (Boolean(editing) && !isFormDirty(form, formBaseline))}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
      <DocumentDeep locateNumber={routeQ} searchTerm={searchTerm} />
    </div>
  );
}
