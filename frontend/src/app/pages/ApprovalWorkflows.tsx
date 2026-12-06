/**
 * 审批设置：审批流程规则列表 + 新建 + 校验 + 发布。
 * 数据来自 GET /api/v1/approval-workflows（routes/iam.ts）；
 * 新建 POST 同接口（节点按旧前端 platform-approvals.ts 的开始→审批→结束三节点）；
 * 校验 POST /:id/validate，发布 POST /:id/publish。
 * 业务类型白名单与后端 approvalWorkflowInputSchema 一致。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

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

export function ApprovalWorkflows() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newType, setNewType] = useState<BusinessType>("quote");
  const [busyId, setBusyId] = useState("");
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

  async function create() {
    const name = newName.trim();
    const code = newCode.trim();
    if (!name || !code) {
      setFormError("请填写流程名称和编码");
      return;
    }
    setFormError("");
    setFormMsg("");
    const startId = uid("start");
    const approvalId = uid("approval");
    const endId = uid("end");
    try {
      await apiClient("/api/v1/approval-workflows", {
        method: "POST",
        body: JSON.stringify({
          name,
          code,
          businessType: newType,
          allowParallel: false,
          priority: 100,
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
        }),
      });
      setNewName("");
      setNewCode("");
      setShowForm(false);
      setFormMsg("审批流程已创建");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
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
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "新建流程"}</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      {showForm && (
        <Card title="新建审批流程">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              流程名称
              <Input placeholder="如：大额报价审批" value={newName} onChange={(e) => setNewName(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              流程编码
              <Input placeholder="如：quote-approval" value={newCode} onChange={(e) => setNewCode(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              业务类型
              <Select value={newType} onChange={(e) => setNewType(e.target.value as BusinessType)} style={{ width: 240, marginTop: 4 }}>
                {(Object.keys(BUSINESS_LABEL) as BusinessType[]).map((t) => (
                  <option key={t} value={t}>
                    {BUSINESS_LABEL[t]}
                  </option>
                ))}
              </Select>
            </label>
            <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13, margin: 0 }}>
              新建流程默认含“开始 → 审批（申请人上级）→ 结束”三个节点，审批人策略为申请人上级；复杂节点请在旧版审批设计器中调整。
            </p>
            <div>
              <Button onClick={create} disabled={!newName.trim() || !newCode.trim()}>
                保存流程
              </Button>
            </div>
          </div>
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
                  <Badge tone={w.status === "published" ? "green" : "muted"}>{w.status || "草稿"}</Badge>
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
                    <Button variant="subtle" disabled={busyId === w.id} onClick={() => validate(w.id)}>
                      校验
                    </Button>
                    <Button disabled={busyId === w.id} onClick={() => publish(w.id)}>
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
    </div>
  );
}
