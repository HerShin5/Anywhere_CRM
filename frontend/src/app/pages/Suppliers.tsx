/**
 * 供应商：团队共用的供应商库（按 teamId 取全量）。
 * 后端：GET/POST /api/suppliers、PATCH /api/suppliers/:id、
 * POST /api/suppliers/bulk-delete（注册在 backend/src/routes/customers.ts）。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, useDebouncedValue, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

export interface Supplier {
  id: string;
  company: string;
  country: string;
  category: string;
  contact?: string;
  phone?: string;
  email?: string;
  status: "active" | "evaluating" | "paused";
  remark?: string;
  createdAt: string;
}

const STATUS_LABEL: Record<Supplier["status"], string> = {
  active: "合作中",
  evaluating: "考察中",
  paused: "已停用",
};

const STATUS_TONE: Record<Supplier["status"], "green" | "amber" | "muted"> = {
  active: "green",
  evaluating: "amber",
  paused: "muted",
};

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "—";
}

interface FormState {
  company: string;
  country: string;
  category: string;
  contact: string;
  phone: string;
  email: string;
  status: Supplier["status"];
  remark: string;
}

const EMPTY_FORM: FormState = {
  company: "",
  country: "",
  category: "",
  contact: "",
  phone: "",
  email: "",
  status: "active",
  remark: "",
};

export function Suppliers() {
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [debouncedKeyword]);
  const q = useQuery(`suppliers-${debouncedKeyword}-${page}`, () =>
    apiClient<{ suppliers: Supplier[]; total: number; allTotal?: number }>(
      `/api/suppliers?page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const rows = q.data?.suppliers ?? [];
  const total = q.data?.total ?? 0;
  // allTotal 是筛选前的库内总数（老后端没这字段时回落 total，不编数）。
  const allTotal = q.data?.allTotal ?? total;

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (s: Supplier) => {
    setForm({
      company: s.company,
      country: s.country || "",
      category: s.category || "",
      contact: s.contact || "",
      phone: s.phone || "",
      email: s.email || "",
      status: s.status,
      remark: s.remark || "",
    });
    setSaveError(null);
    setEditing(s);
  };

  const save = async () => {
    if (!form.company.trim()) {
      setSaveError("供应商名称必填。");
      return;
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      setSaveError("邮箱格式不对。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        company: form.company.trim(),
        country: form.country.trim(),
        category: form.category.trim(),
        contact: form.contact.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        status: form.status,
        remark: form.remark.trim(),
      };
      if (showCreate) {
        await apiClient("/api/suppliers", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/suppliers/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      invalidateQueries("suppliers");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (s: Supplier) => {
    if (!await confirmDialog(`确定删除供应商「${s.company}」吗？删除后不可恢复。`, { danger: true })) return;
    try {
      await apiClient("/api/suppliers/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: [s.id] }),
      });
      invalidateQueries("suppliers");
      await q.refetch();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>供应商</h1>
          {/* 计数标注：以前拿本页行数当总数，翻页/筛选时都误导；
              现在分清当前筛选命中数与供应商库总数（同客户页口径）。 */}
          <p>{q.data
            ? debouncedKeyword
              ? `当前筛选 ${total} 家 · 供应商库共 ${allTotal} 家`
              : `共 ${total} 家供应商`
            : "加载中"} · 团队共用的供应商库</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
          <Button magnetic onClick={openCreate}>新建供应商</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索名称、国家、主营产品…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          debouncedKeyword ? (
            <EmptyState title="当前筛选下没有供应商" hint={`供应商库共 ${allTotal} 家，换个关键词或清空搜索框再看。`} />
          ) : (
            <EmptyState title="没有供应商" hint="点右上角「新建供应商」，先录入一家试试。" />
          )
        ) : (
          <Table<Supplier>
            columns={[
              { key: "company", label: "名称", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家/地区", render: (r) => r.country || "—" },
              { key: "category", label: "主营产品", render: (r) => r.category || "—" },
              { key: "contact", label: "联系人", render: (r) => r.contact || "—" },
              { key: "phone", label: "电话", render: (r) => r.phone || "—" },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status] || "muted"} dot>{STATUS_LABEL[r.status] || r.status}</Badge>,
              },
              { key: "createdAt", label: "合作时间", render: (r) => formatDate(r.createdAt) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={rows}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建供应商" : `编辑供应商：${editing?.company}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div className="form-grid-2" style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              供应商名称 *
              <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="例如：ABC Manufacturing Co." />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              国家/地区
              <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} placeholder="例如：中国" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              主营产品
              <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="例如：越野车保险杠、行李架" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              联系人
              <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="例如：李经理" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              电话
              <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="例如：+86 13800000000" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              邮箱
              <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="例如：sales@supplier.com" />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              状态
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as FormState["status"] })}>
                <option value="active">合作中</option>
                <option value="evaluating">考察中</option>
                <option value="paused">已停用</option>
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注
              <textarea className="input" rows={3} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} placeholder="补充说明，例如付款方式、交期…" />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
