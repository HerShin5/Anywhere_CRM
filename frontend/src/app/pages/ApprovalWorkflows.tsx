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
import { statusLabel } from "../labels";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { AccordionGroup, AccordionSection } from "../components/Accordion";
import { confirmDialog } from "../components/Confirm";

type BusinessType = "quote" | "discount" | "customer_transfer" | "export" | "custom";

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
  custom: "自定义",
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

interface FormState {
  name: string;
  code: string;
  businessType: BusinessType;
  // 优先级存字符串：输入中允许清空/改一半，保存时再校验 1–999 整数，
  // 不用 Number(...)||100 把用户输入擅自弹回 100。
  priority: string;
}

const EMPTY_FORM: FormState = { name: "", code: "", businessType: "quote", priority: "100" };

export function ApprovalWorkflows() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<ApprovalWorkflow | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const formDirty = useEditDirty(editing?.id ?? null, form);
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
      [w.name, w.code, w.businessType, BUSINESS_LABEL[w.businessType as BusinessType],
        statusLabel(w.status, "草稿"), w.status,
        String(w.priority ?? 100), `优先级 ${w.priority ?? 100}`,
        w.status !== "active" && w.status !== "published" ? "未发布" : w.triggerConfig?.enabled === false ? "未启用" : "已启用",
        w.isDefault ? "默认" : ""]
        .some((v) => (v || "").toLowerCase().includes(kw)),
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
        priority: String(full.priority ?? w.priority ?? 100),
      });
      setEditing({ ...w, ...(full as unknown as ApprovalWorkflow) });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "读取流程详情失败");
    } finally {
      setBusyId("");
    }
  }

  function buildCreateBody(priority: number) {
    const startId = uid("start");
    const approvalId = uid("approval");
    const endId = uid("end");
    return {
      name: form.name.trim(),
      code: form.code.trim(),
      businessType: form.businessType,
      allowParallel: false,
      priority,
      isDefault: false,
      triggerConfig: { enabled: false, conditions: [] },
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
    const priorityText = form.priority.trim();
    if (!/^\d+$/.test(priorityText) || Number(priorityText) < 1 || Number(priorityText) > 999) {
      setFormError("优先级必须是 1–999 之间的整数。");
      return;
    }
    const priority = Number(priorityText);
    setFormError("");
    setFormMsg("");
    setSaving(true);
    try {
      if (showCreate) {
        await apiClient("/api/v1/approval-workflows", {
          method: "POST",
          body: JSON.stringify(buildCreateBody(priority)),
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
            priority,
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
      // 校验未通过是拦截结果，必须走红色错误横幅，不能混进成功提示里。
      if (result.valid) setFormMsg("流程校验通过");
      else setFormError(`流程校验未通过：${(result.issues || []).join("；") || "存在问题"}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "校验失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(w: ApprovalWorkflow) {
    if (!await confirmDialog(`删除审批流程「${w.name}」？草稿和未发布版本会一起删掉，不能恢复；已发布的流程不能删。`, { danger: true, confirmLabel: "删除流程" })) return;
    setBusyId(w.id); setFormError(""); setFormMsg("");
    try {
      await apiClient(`/api/v1/approval-workflows/${encodeURIComponent(w.id)}`, { method: "DELETE" });
      setFormMsg(`审批流程「${w.name}」已删除`);
      await refresh();
    } catch (err) { setFormError(err instanceof Error ? err.message : "删除失败"); }
    finally { setBusyId(""); }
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
          <p>{q.data ? (keyword.trim() ? `筛选后 ${rows.length} 条 · 共 ${(q.data.workflows ?? []).length} 条审批流程` : `${rows.length} 条审批流程`) : "加载中"} · 触发条件、审批人与节点规则</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); }} />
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
          <ListEmptyState noun="审批流程" keyword={keyword} onClear={() => setKeyword("")} title="暂无审批流程" hint="创建第一条审批规则，单据和报价按规则走审批。" action={<Button variant="subtle" onClick={openCreate}>新建流程</Button>} />
        ) : (
          <AccordionGroup label="审批流程列表">
            {rows.map((w) => (
              <AccordionSection
                key={w.id}
                title={w.name}
                summary={`${BUSINESS_LABEL[w.businessType as BusinessType] || w.businessType} · ${statusLabel(w.status, "草稿")} · 触发${w.status !== "active" && w.status !== "published" ? "未发布" : w.triggerConfig?.enabled === false ? "未启用" : "已启用"} · 优先级 ${w.priority ?? 100}`}
                forceOpen={keyword.trim() ? true : undefined}
              >
                <div style={{ display: "grid", gap: 10, padding: "4px 2px" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: "var(--muted)" }}>
                    <span>编码 {w.code}</span>
                    <Badge tone={w.status === "published" ? "green" : "muted"} dot>{statusLabel(w.status, "草稿")}</Badge>
                    <span>触发{w.status !== "active" && w.status !== "published" ? "未发布" : w.triggerConfig?.enabled === false ? "未启用" : "已启用"}</span>
                    <span>优先级 {String(w.priority ?? 100)}</span>
                  </div>
                  <span style={{ display: "flex", gap: 8 }}>
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => openEdit(w)}>编辑</Button>
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => validate(w.id)}>校验</Button>
                    <Button magnetic disabled={busyId === w.id} onClick={() => publish(w.id)}>发布</Button>
                    <Button variant="danger" disabled={busyId === w.id} onClick={() => void remove(w)}>删除</Button>
                  </span>
                </div>
              </AccordionSection>
            ))}
          </AccordionGroup>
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
              优先级（1–999 的整数，数字越小越先匹配）
              <Input
                type="number"
                min={1}
                max={999}
                step={1}
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
              />
            </label>
            {showCreate && (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                新建流程是草稿，默认含“开始 → 审批（申请人上级）→ 结束”三个节点，触发未启用；校验通过并发布后才会生效。
              </p>
            )}
            {editing && (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                编辑只改名称、编码、业务类型与优先级；节点与边保持原样。
              </p>
            )}
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving || !form.name.trim() || !form.code.trim() || !formDirty}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
