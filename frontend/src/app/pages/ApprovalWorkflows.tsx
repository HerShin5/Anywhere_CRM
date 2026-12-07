/**
 * 审批设置：审批流程规则列表 + 新建 + 编辑 + 校验 + 发布。
 * 数据来自 GET /api/v1/approval-workflows（routes/iam.ts）；
 * 新建 POST 同接口（节点按旧前端 platform-approvals.ts 的开始→审批→结束三节点）；
 * 编辑 PUT /api/v1/approval-workflows/:id（须传完整流程体：先 GET 单条取回节点与边，
 * 只改名称 / 编码 / 业务类型 / 优先级后原样回传）；
 * 校验 POST /:id/validate，发布 POST /:id/publish。
 * 业务类型白名单与后端 approvalWorkflowInputSchema 一致。
 * 注意：后端没有删除审批流程的接口（routes/iam.ts 只有 GET/POST/PUT/validate/publish），
 * 因此本页不提供删除操作；如需删除流程，需后端补 DELETE /api/v1/approval-workflows/:id。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";

type BusinessType = "quote" | "discount" | "customer_transfer" | "export" | "commission" | "custom";

interface ApprovalWorkflow {
  id: string;
  name: string;
  code: string;
  businessType: string;
  status?: string;
  isDefault?: boolean;
  priority?: number;
  allowParallel?: boolean;
  triggerConfig?: { enabled?: boolean; conditions?: unknown[] };
  updatedAt?: string;
}

const BUSINESS_LABEL: Record<BusinessType, string> = {
  quote: "报价",
  discount: "折扣",
  customer_transfer: "客户转移",
  export: "出口单证",
  commission: "提成",
  custom: "自定义",
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface FormState {
  name: string;
  code: string;
  businessType: BusinessType;
  priority: number;
}

const EMPTY_FORM: FormState = { name: "", code: "", businessType: "quote", priority: 100 };

export function ApprovalWorkflows() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<ApprovalWorkflow | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busyId, setBusyId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const q = useQuery("approval-workflows", () =>
    apiClient<{ workflows: ApprovalWorkflow[] }>("/api/v1/approval-workflows"),
  );
  const rows = useMemo(() => {
    const list = q.data?.workflows ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((w) =>
      [w.name, w.code, w.businessType].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("approval-workflows");
    await q.refetch();
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setFormError("");
    setFormMsg("");
    setShowCreate(true);
  }

  // 编辑：先 GET 单条取回完整流程体（含 nodes / edges），只改表单里的字段后 PUT 回传。
  async function openEdit(w: ApprovalWorkflow) {
    setFormError("");
    setFormMsg("");
    setBusyId(w.id);
    try {
      const data = await apiClient<{ workflow?: Record<string, unknown> } & Record<string, unknown>>(
        `/api/v1/approval-workflows/${encodeURIComponent(w.id)}`,
      );
      const full = (data.workflow ?? data) as Record<string, unknown>;
      setForm({
        name: String(full.name ?? w.name),
        code: String(full.code ?? w.code),
        businessType: (full.businessType as BusinessType) || (w.businessType as BusinessType) || "quote",
        priority: Number(full.priority ?? w.priority ?? 100),
      });
      setEditing({ ...w, ...(full as unknown as ApprovalWorkflow) });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "读取流程详情失败");
    } finally {
      setBusyId("");
    }
  }

  function buildCreateBody() {
    const startId = uid("start");
    const approvalId = uid("approval");
    const endId = uid("end");
    return {
      name: form.name.trim(),
      code: form.code.trim(),
      businessType: form.businessType,
      allowParallel: false,
      priority: form.priority,
      isDefault: false,
      triggerConfig: { enabled: true, conditions: [] },
      formSchema: {},
      nodes: [
        { id: startId, type: "start", name: "开始", position: { x: 80, y: 250 } },
        {
          id: approvalId,
          type: "approval",
          name: "审批",
          position: { x: 340, y: 250 },
          approverStrategy: "requester_manager",
          approvalMode: "single",
        },
        { id: endId, type: "end", name: "结束", position: { x: 600, y: 250 } },
      ],
      edges: [
        { id: uid("edge"), source: startId, target: approvalId, label: "", priority: 10 },
        { id: uid("edge"), source: approvalId, target: endId, label: "", priority: 20 },
      ],
    };
  }

  async function save() {
    const name = form.name.trim();
    const code = form.code.trim();
    if (!name || !code) {
      setFormError("请填写流程名称和编码");
      return;
    }
    setFormError("");
    setFormMsg("");
    setSaving(true);
    try {
      if (showCreate) {
        await apiClient("/api/v1/approval-workflows", {
          method: "POST",
          body: JSON.stringify(buildCreateBody()),
        });
        setFormMsg("审批流程已创建");
      } else if (editing) {
        // PUT 的 schema 是 strict 的，只传它声明的字段；节点与边沿用取回的原值。
        const current = editing as unknown as Record<string, unknown>;
        await apiClient(`/api/v1/approval-workflows/${encodeURIComponent(editing.id)}`, {
          method: "PUT",
          body: JSON.stringify({
            name,
            code,
            businessType: form.businessType,
            allowParallel: Boolean(current.allowParallel ?? false),
            triggerConfig: (current.triggerConfig as Record<string, unknown>) ?? {},
            formSchema: (current.formSchema as Record<string, unknown>) ?? {},
            priority: form.priority,
            isDefault: Boolean(current.isDefault ?? false),
            nodes: current.nodes ?? [],
            edges: current.edges ?? [],
          }),
        });
        setFormMsg("审批流程已更新");
      }
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function validate(id: string) {
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      const result = await apiClient<{ valid: boolean; issues: string[] }>(
        `/api/v1/approval-workflows/${encodeURIComponent(id)}/validate`,
        { method: "POST", body: "{}" },
      );
      setFormMsg(
        result.valid ? "流程校验通过" : `流程校验未通过：${(result.issues || []).join("；") || "存在问题"}`,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "校验失败");
    } finally {
      setBusyId("");
    }
  }

  async function publish(id: string) {
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/v1/approval-workflows/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        body: "{}",
      });
      setFormMsg("审批流程已发布");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>审批设置</h1>
          <p>{q.data ? `${rows.length} 条审批流程` : "加载中"} · 触发条件、审批人与节点规则</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建流程</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索流程名称、编码…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有审批流程" hint="点右上角“新建流程”，创建第一条审批规则。" />
        ) : (
          <Table<ApprovalWorkflow>
            columns={[
              { key: "name", label: "流程", render: (w) => <span className="cell-primary">{w.name}</span> },
              { key: "code", label: "编码", render: (w) => w.code },
              {
                key: "businessType",
                label: "业务类型",
                render: (w) => BUSINESS_LABEL[w.businessType as BusinessType] || w.businessType,
              },
              {
                key: "status",
                label: "状态",
                render: (w) => (
                  <Badge tone={w.status === "published" ? "green" : "muted"} dot>{w.status || "草稿"}</Badge>
                ),
              },
              {
                key: "trigger",
                label: "触发",
                render: (w) => (w.triggerConfig?.enabled === false ? "未启用" : "已启用"),
              },
              { key: "priority", label: "优先级", render: (w) => String(w.priority ?? 100) },
              {
                key: "action",
                label: "操作",
                render: (w) => (
                  <span style={{ display: "flex", gap: 8 }}>
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => openEdit(w)}>
                      编辑
                    </Button>
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => validate(w.id)}>
                      校验
                    </Button>
                    <Button magnetic disabled={busyId === w.id} onClick={() => publish(w.id)}>
                      发布
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建审批流程" : `编辑审批流程：${editing?.name}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              流程名称 *
              <Input placeholder="如：大额报价审批" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              流程编码 *
              <Input placeholder="如：quote-approval" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              业务类型 *
              <Select value={form.businessType} onChange={(e) => setForm({ ...form, businessType: e.target.value as BusinessType })}>
                {(Object.keys(BUSINESS_LABEL) as BusinessType[]).map((t) => (
                  <option key={t} value={t}>
                    {BUSINESS_LABEL[t]}
                  </option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优先级
              <Input
                type="number"
                value={String(form.priority)}
                onChange={(e) => setForm({ ...form, priority: Number(e.target.value) || 100 })}
              />
            </label>
            {showCreate && (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                新建流程默认含“开始 → 审批（申请人上级）→ 结束”三个节点，审批人策略为申请人上级。
              </p>
            )}
            {editing && (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                编辑只改名称、编码、业务类型与优先级；节点与边保持原样。
              </p>
            )}
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button magnetic onClick={save} disabled={saving || !form.name.trim() || !form.code.trim()}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
