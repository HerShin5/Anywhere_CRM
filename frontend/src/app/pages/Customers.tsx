/**
 * 客户：表格视图 + 详情抽屉 + 新建。范围切换（我的 / 团队 / 公共池）。
 */
import { useMemo, useState } from "react";
import { api } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { navigate, useRoute } from "../router";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";

const GRADE_TONE: Record<string, "green" | "amber" | "muted" | "rose" | "brand"> = { A: "green", B: "brand", C: "muted", D: "rose" };

export function Customers() {
  const route = useRoute();
  const [scope, setScope] = useState<"mine" | "team" | "public">("mine");
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ company: "", country: "", contact: "", whatsapp: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const q = useQuery(`customers-${scope}`, () => api.customers.list(scope));
  const selectedId = route.query.get("id") || null;
  const rows = useMemo(() => {
    const list = q.data?.customers ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) =>
      [c.company, c.companyFullName, c.contact, c.country, c.whatsapp].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);
  const selected = rows.find((c) => c.id === selectedId) || null;

  const create = async () => {
    setSaveError(null);
    if (!form.company.trim() || !form.country.trim() || !form.contact.trim()) {
      setSaveError("公司、国家、联系人必填。");
      return;
    }
    setSaving(true);
    try {
      await api.customers.create({ company: form.company.trim(), country: form.country.trim(), contact: form.contact.trim(), whatsapp: form.whatsapp.trim() });
      invalidateQueries("customers-");
      invalidateQueries("dashboard-");
      setShowCreate(false);
      setForm({ company: "", country: "", contact: "", whatsapp: "" });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "新建失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>客户</h1>
          <p>{q.data ? `${rows.length} 个客户` : "加载中"} · 范围决定你能看到谁的客户</p>
        </div>
        <Button onClick={() => setShowCreate(true)}>新建客户</Button>
      </div>

      <div className="toolbar">
        <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="范围">
          <option value="mine">我的客户</option>
          <option value="team">团队客户</option>
          <option value="public">公共池</option>
        </Select>
        <Input placeholder="搜索公司、联系人、国家…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有客户" hint="换个范围或关键词试试，也可以新建一个客户。" />
        ) : (
          <Table<Customer>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家" },
              { key: "contact", label: "联系人" },
              { key: "stage", label: "阶段", render: (r) => <Badge tone="muted">{r.stage}</Badge> },
              { key: "grade", label: "分级", render: (r) => <Badge tone={GRADE_TONE[r.grade] || "muted"}>{r.grade} 级</Badge> },
              { key: "amount", label: "金额", render: (r) => <span className="num">¥{r.amount.toLocaleString()}</span> },
              { key: "source", label: "来源" },
            ]}
            rows={rows}
            onRowClick={(r) => navigate(`/customers?id=${r.id}`)}
          />
        )}
      </Card>

      {selected && (
        <div className="drawer">
          <div className="drawer-head">
            <div>
              <h2 style={{ fontSize: 18, margin: 0 }}>{selected.company}</h2>
              <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--muted)" }}>
                {selected.companyFullName || selected.country} · {selected.source}
              </p>
            </div>
            <Button variant="ghost" onClick={() => navigate("/customers")}>
              ✕
            </Button>
          </div>
          <div className="drawer-body">
            <dl className="kv">
              <dt>联系人</dt>
              <dd>{selected.contact}</dd>
              <dt>国家</dt>
              <dd>{selected.country}</dd>
              <dt>WhatsApp</dt>
              <dd>{selected.whatsapp || "—"}</dd>
              <dt>微信</dt>
              <dd>{selected.wechat || "—"}</dd>
              <dt>阶段</dt>
              <dd>{selected.stage}</dd>
              <dt>分级</dt>
              <dd>{selected.grade} 级</dd>
              <dt>健康度</dt>
              <dd className="num">{selected.health} / 100</dd>
              <dt>金额</dt>
              <dd className="num">¥{selected.amount.toLocaleString()}</dd>
              <dt>状态</dt>
              <dd>{selected.lifecycleStatus === "won" ? "已成交" : "跟进中"}</dd>
            </dl>
            <div style={{ marginTop: 24, display: "flex", gap: 8 }}>
              <Button
                variant="subtle"
                onClick={async () => {
                  await api.customers.claim(selected.id);
                  invalidateQueries("customers-");
                }}
              >
                认领
              </Button>
            </div>
          </div>
        </div>
      )}

      {showCreate && (
        <Modal title="新建客户" onClose={() => setShowCreate(false)}>
          <div className="field">
            <label>公司 *</label>
            <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="公司名" />
          </div>
          <div className="field">
            <label>国家 *</label>
            <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} placeholder="如：阿联酋" />
          </div>
          <div className="field">
            <label>联系人 *</label>
            <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="联系人姓名" />
          </div>
          <div className="field">
            <label>WhatsApp</label>
            <Input value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} placeholder="+971…" />
          </div>
          {saveError && <p style={{ color: "var(--rose)", fontSize: 12 }}>{saveError}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button variant="subtle" onClick={() => setShowCreate(false)}>
              取消
            </Button>
            <Button onClick={create} disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
