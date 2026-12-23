/**
 * 客户公池：同团队无人认领的客户都在这里，点「领取」归到自己名下。
 * 后端：GET /api/customers?scope=public，POST /api/customers/:id/claim。
 * 编辑走 PATCH /api/customers/:id；删除走 POST /api/customers/bulk-delete。
 * 注意：bulk-delete 会跳过公池客户（poolStatus=public 的不删），所以公池里的客户点「删除」
 * 后端会报 404「未找到可删除的客户」——这是后端现状，页内会原样显示报错；想删公池客户
 * 须先领取到自己名下再删，或等后端补公池删除接口。
 */
import { useEffect, useState } from "react";
import { api, apiClient, CONTACT_METHODS } from "../api";
import type { Customer, CustomerContactMethod } from "../api";
import { invalidateQueries, invalidateRelated, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, useDebouncedValue, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface FormState {
  company: string;
  country: string;
  contact: string;
  contactMethod: CustomerContactMethod;
  contactValue: string;
  source: string;
}

const EMPTY_FORM: FormState = {
  company: "",
  country: "",
  contact: "",
  contactMethod: "whatsapp",
  contactValue: "",
  source: "",
};

function contactValueOf(c: Customer): string {
  const method = c.contactMethod || "whatsapp";
  return method === "telegram" ? c.telegram || ""
    : method === "wecom" ? c.wechat || ""
    : method === "phone" ? c.phone || ""
    : method === "email" ? c.email || ""
    : c.whatsapp || "";
}

export function CustomerPool() {
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimError, setClaimError] = useState("");
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [debouncedKeyword]);
  const q = useQuery(`pool-${debouncedKeyword}-${page}`, () =>
    apiClient<{ customers: Customer[]; publicCount: number; total: number }>(
      `/api/customers?scope=public&page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const rows = q.data?.customers ?? [];
  const total = q.data?.total ?? 0;

  async function claim(id: string) {
    const target = q.data?.customers.find((c) => c.id === id);
    setClaimingId(id);
    setClaimError("");
    try {
      await apiClient(`/api/customers/${encodeURIComponent(id)}/claim`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      invalidateRelated("pool");
      invalidateQueries("customers-");
      await q.refetch();
      toast.success(`「${target?.company || "客户"}」已认领到你名下。`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "领取失败";
      setClaimError(message);
      toast.error(message);
    } finally {
      setClaimingId(null);
    }
  }

  const openEdit = (c: Customer) => {
    setForm({
      company: c.company,
      country: c.country,
      contact: c.contact,
      contactMethod: c.contactMethod || "whatsapp",
      contactValue: contactValueOf(c),
      source: c.source || "",
    });
    setSaveError(null);
    setEditing(c);
  };

  const saveEdit = async () => {
    if (!editing) return;
    if (!form.company.trim() || !form.country.trim() || !form.contact.trim()) {
      setSaveError("公司、国家、联系人必填。");
      return;
    }
    const contactValue = form.contactValue.trim();
    const contactFields: Partial<Customer> =
      form.contactMethod === "whatsapp" ? { whatsapp: contactValue }
      : form.contactMethod === "telegram" ? { telegram: contactValue }
      : form.contactMethod === "wecom" ? { wechat: contactValue }
      : form.contactMethod === "phone" ? { phone: contactValue }
      : { email: contactValue };
    setSaving(true);
    setSaveError(null);
    try {
      await api.customers.update(editing.id, {
        company: form.company.trim(),
        country: form.country.trim(),
        contact: form.contact.trim(),
        contactMethod: form.contactMethod,
        source: form.source.trim(),
        ...contactFields,
      });
      invalidateRelated("pool");
      await q.refetch();
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (c: Customer) => {
    if (!await confirmDialog(`确定删除公池客户「${c.company}」吗？删除后会连同它的商机、跟进一起删掉。`, { danger: true })) return;
    setClaimError("");
    try {
      await apiClient("/api/customers/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: [c.id] }),
      });
      invalidateRelated("pool");
      await q.refetch();
    } catch (err) {
      // 后端 bulk-delete 跳过公池客户，这里会原样显示后端报错（见文件头注释）。
      setClaimError(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>客户公池</h1>
          <p>{q.data ? `${total} 位待领取客户` : "加载中"} · 同团队可领取，领取后归到自己名下</p>
        </div>
        <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
      </div>

      <div className="toolbar">
        <Input placeholder="搜索公司、联系人、国家…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        {claimError && <span style={{ color: "var(--rose)", fontSize: 13 }}>{claimError}</span>}
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="公池客户" keyword={keyword} onClear={() => setKeyword("")} title="公池是空的" hint="客户被释放、转入公池或长期未跟进后会出现在这里，可领取后继续跟进。" />
        ) : (
          <Table<Customer>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家/地区" },
              { key: "contact", label: "联系人" },
              { key: "source", label: "来源", render: (r) => (r.source?.trim() ? <Badge tone="muted">{r.source}</Badge> : "—") },
              {
                key: "claim",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <Button variant="subtle" disabled={claimingId === r.id} onClick={() => claim(r.id)}>
                      {claimingId === r.id ? "领取中…" : "领取"}
                    </Button>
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

      {editing && (
        <Modal title={`编辑公池客户：${editing.company}`} onClose={() => setEditing(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              公司 *
              <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              国家 *
              <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              联系人 *
              <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              联系方式
              <Select value={form.contactMethod} onChange={(e) => setForm({ ...form, contactMethod: e.target.value as CustomerContactMethod })}>
                {CONTACT_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              {CONTACT_METHODS.find((m) => m.value === form.contactMethod)?.label} 账号
              <Input
                value={form.contactValue}
                onChange={(e) => setForm({ ...form, contactValue: e.target.value })}
                placeholder={CONTACT_METHODS.find((m) => m.value === form.contactMethod)?.placeholder}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              来源
              <Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
            </label>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setEditing(null)}>取消</Button>
              <Button onClick={saveEdit} disabled={saving || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
