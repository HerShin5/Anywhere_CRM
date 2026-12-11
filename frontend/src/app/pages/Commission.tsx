/**
 * 提成对账：按月查看每位业务员的提成计算单。
 * 数据来自 GET /api/commission/calculations（后端 commission.ts）。
 * 提成比例 = 最终提成 ÷ 成交额（后端不直接返回比例，页面现算）。
 * 操作：重新计算 POST /api/commission/calculations/recalculate；
 * 三方审批 POST /:id/review（财务/主管/老板各投一票，集齐才已复核）、
 * 驳回 POST /:id/reject、锁定 POST /:id/lock、解锁 POST /:id/unlock、
 * 手动调整 POST /:id/manual-item（仅管理员/超级管理员，后端 canReviewCommission 校验）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { CommissionDeep } from "./deep/CommissionDeep";
import { canCastTripleVote, tripleRoleLabel, TripleApprovalProgress, type TripleApprovalVote } from "../components/TripleApproval";

type CalculationStatus = "pending" | "calculated" | "rejected" | "reviewed" | "locked";

interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  salesAmount: number;
  autoCommission: number;
  manualAdjustment: number;
  finalCommission: number;
  status: CalculationStatus;
  approvalVotes?: TripleApprovalVote[];
}

interface CommissionOwner {
  id: string;
  name: string;
  email: string;
  role: string;
  teamId: string;
}

interface CalculationsResponse {
  calculations: CommissionCalculation[];
  owners: CommissionOwner[];
  canReview: boolean;
  canManage?: boolean;
  canSelectOwner: boolean;
  selectedOwnerId: string;
}

const STATUS_LABEL: Record<CalculationStatus, string> = {
  pending: "待计算",
  calculated: "待三方审批",
  rejected: "已驳回",
  reviewed: "已复核",
  locked: "已锁定",
};

const STATUS_TONE: Record<CalculationStatus, "muted" | "amber" | "green" | "rose"> = {
  pending: "muted",
  calculated: "amber",
  rejected: "rose",
  reviewed: "green",
  locked: "green",
};

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function money(value: number): string {
  return `¥${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function Commission() {
  const [month, setMonth] = useState(currentMonth());
  const [keyword, setKeyword] = useState("");
  const [recalculating, setRecalculating] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const [adjusting, setAdjusting] = useState<CommissionCalculation | null>(null);
  const [adjustType, setAdjustType] = useState<"bonus" | "deduction" | "subsidy" | "refund" | "special" | "other">("bonus");
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustRemark, setAdjustRemark] = useState("");
  const [adjustSaving, setAdjustSaving] = useState(false);
  const { user } = useAuth();
  const [rejecting, setRejecting] = useState<CommissionCalculation | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [unlocking, setUnlocking] = useState<CommissionCalculation | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const q = useQuery(`commission-${month}`, () =>
    apiClient<CalculationsResponse>(`/api/commission/calculations?month=${encodeURIComponent(month)}`),
  );

  const ownerName = useMemo(() => {
    const map = new Map<string, string>();
    (q.data?.owners ?? []).forEach((o) => map.set(o.id, o.name));
    return map;
  }, [q.data]);

  const rows = useMemo(() => {
    const list = q.data?.calculations ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) => (ownerName.get(c.ownerId) || c.ownerId).toLowerCase().includes(kw));
  }, [q.data, keyword, ownerName]);

  const totals = useMemo(() => {
    const list = q.data?.calculations ?? [];
    return {
      sales: list.reduce((s, c) => s + Number(c.salesAmount || 0), 0),
      commission: list.reduce((s, c) => s + Number(c.finalCommission || 0), 0),
    };
  }, [q.data]);

  async function recalculate() {
    setRecalculating(true);
    setActionError("");
    try {
      await apiClient("/api/commission/calculations/recalculate", {
        method: "POST",
        body: JSON.stringify({ month }),
      });
      invalidateQueries("commission");
      await q.refetch();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "重新计算失败");
    } finally {
      setRecalculating(false);
    }
  }

  async function refresh() {
    invalidateQueries("commission");
    await q.refetch();
  }

  // 复核 / 锁定 / 解锁：后端按状态机校验（已计算→复核→锁定），非法流转会 400 报错并显示原因。
  async function transition(c: CommissionCalculation, action: "review" | "lock" | "unlock") {
    const label = action === "review" ? "投票批准" : action === "lock" ? "锁定" : "解锁";
    if (action === "lock" && !await confirmDialog(`确定锁定 ${ownerName.get(c.ownerId) || ""} ${c.month} 的提成单吗？锁定后不能再调整。`)) return;
    // 解锁后端要求填写原因（至少 4 个字）：先弹原因框，之前发空 body 会被后端拒绝。
    if (action === "unlock") { setUnlocking(c); setUnlockReason(""); return; }
    setBusyId(c.id);
    setActionError("");
    try {
      await apiClient(`/api/commission/calculations/${c.id}/${action}`, { method: "POST", body: "{}" });
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : `${label}失败`);
    } finally {
      setBusyId("");
    }
  }

  function openAdjust(c: CommissionCalculation) {
    setAdjusting(c);
    setAdjustType("bonus");
    setAdjustAmount("");
    setAdjustRemark("");
    setActionError("");
  }

  async function saveAdjust() {
    if (!adjusting) return;
    const amount = Number(adjustAmount);
    if (!Number.isFinite(amount) || amount === 0) {
      setActionError("请填写非零的调整金额（元）。");
      return;
    }
    if (adjustRemark.trim().length < 2) {
      setActionError("请填写调整原因（至少 2 个字）。");
      return;
    }
    setAdjustSaving(true);
    setActionError("");
    try {
      await apiClient(`/api/commission/calculations/${adjusting.id}/manual-item`, {
        method: "POST",
        body: JSON.stringify({
          itemType: adjustType,
          manualAmount: amount,
          remark: adjustRemark.trim(),
        }),
      });
      setAdjusting(null);
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "手动调整失败");
    } finally {
      setAdjustSaving(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>提成对账</h1>
          <p>
            {q.data
              ? `${month} · ${rows.length} 张提成单 · 成交额 ${money(totals.sales)} · 提成合计 ${money(totals.commission)}`
              : "加载中"}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={recalculate} disabled={recalculating}>
            {recalculating ? "计算中…" : "重新计算"}
          </Button>
        </div>
      </div>

      <div className="toolbar">
        <Input
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value || currentMonth())}
          style={{ width: 160 }}
        />
        <Input placeholder="搜索业务员…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 220 }} />
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="本月暂无提成单" hint="成交商机同步为销售记录并确认后，点“重新计算”生成提成单。" />
        ) : (
          <Table<CommissionCalculation>
            columns={[
              { key: "ownerId", label: "业务员", render: (r) => <span className="cell-primary">{ownerName.get(r.ownerId) || r.ownerId}</span> },
              { key: "month", label: "周期" },
              { key: "salesAmount", label: "成交额", render: (r) => <span className="num">{money(r.salesAmount)}</span> },
              {
                key: "rate",
                label: "提成比例",
                render: (r) =>
                  r.salesAmount > 0 ? (
                    <span className="num">{((Number(r.finalCommission || 0) / Number(r.salesAmount)) * 100).toFixed(2)}%</span>
                  ) : (
                    "—"
                  ),
              },
              { key: "finalCommission", label: "提成金额", render: (r) => <span className="num">{money(r.finalCommission)}</span> },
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
              {
                key: "actions",
                label: "操作",
                render: (r) => {
                  const busy = busyId === r.id;
                  const canVote = r.status === "calculated" && canCastTripleVote(user, r.approvalVotes, [r.ownerId]);
                  if (!canVote && !q.data?.canManage) return "—";
                  return (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      {canVote && (
                        <>
                          <button className="btn btn-ghost" disabled={busy} onClick={() => transition(r, "review")}>
                            批准（{tripleRoleLabel(user?.role || "")}票）
                          </button>
                          <button className="btn btn-ghost" disabled={busy} onClick={() => { setRejecting(r); setRejectNote(""); setActionError(""); }}>
                            驳回
                          </button>
                        </>
                      )}
                      {q.data?.canManage && r.status === "reviewed" && (
                        <button className="btn btn-ghost" disabled={busy} onClick={() => transition(r, "lock")}>
                          锁定
                        </button>
                      )}
                      {q.data?.canManage && r.status === "locked" && (
                        <button className="btn btn-ghost" disabled={busy} onClick={() => transition(r, "unlock")}>
                          解锁
                        </button>
                      )}
                      {q.data?.canManage && r.status !== "locked" && r.status !== "reviewed" && (
                        <button className="btn btn-ghost" disabled={busy} onClick={() => openAdjust(r)}>
                          手动调整
                        </button>
                      )}
                    </span>
                  );
                },
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {adjusting && (
        <Modal title={`手动调整：${ownerName.get(adjusting.ownerId) || adjusting.ownerId} · ${adjusting.month}`} onClose={() => setAdjusting(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              调整类型 *
              <Select value={adjustType} onChange={(e) => setAdjustType(e.target.value as typeof adjustType)}>
                <option value="bonus">奖金（+）</option>
                <option value="subsidy">补贴（+）</option>
                <option value="deduction">扣款（−）</option>
                <option value="refund">退款扣减（−）</option>
                <option value="special">特殊调整</option>
                <option value="other">其他</option>
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              调整金额（元）*
              <Input
                type="number"
                step="0.01"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                placeholder="例如：500（扣款类型填正数，后端自动记负）"
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              调整原因 *
              <Input value={adjustRemark} onChange={(e) => setAdjustRemark(e.target.value)} placeholder="至少 2 个字，例如：季度达标奖金" />
            </label>
            {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setAdjusting(null)}>取消</Button>
              <Button onClick={saveAdjust} disabled={adjustSaving}>
                {adjustSaving ? "保存中…" : "保存调整"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {rejecting && (
        <Modal title={`驳回提成单：${ownerName.get(rejecting.ownerId) || rejecting.ownerId} · ${rejecting.month}`} onClose={() => setRejecting(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              任一票驳回，整张提成单即被驳回；修正后重新计算会清票，重新走三方审批。
            </p>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              驳回原因 *（至少 2 个字）
              <Input value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} placeholder="例如：金额与回款对不上" />
            </label>
            {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setRejecting(null)}>取消</Button>
              <Button
                disabled={busyId === rejecting.id}
                onClick={async () => {
                  if (rejectNote.trim().length < 2) { setActionError("驳回原因至少填 2 个字。"); return; }
                  setBusyId(rejecting.id); setActionError("");
                  try {
                    await apiClient(`/api/commission/calculations/${rejecting.id}/reject`, {
                      method: "POST", body: JSON.stringify({ note: rejectNote.trim() }),
                    });
                    setRejecting(null);
                    await refresh();
                  } catch (e) {
                    setActionError(e instanceof Error ? e.message : "驳回失败");
                  } finally { setBusyId(""); }
                }}
              >
                确认驳回
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {unlocking && (
        <Modal title={`解锁提成单：${ownerName.get(unlocking.ownerId) || unlocking.ownerId} · ${unlocking.month}`} onClose={() => setUnlocking(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              解锁后原锁定单保留为历史版本，生成一张新的可调整计算单；已锁定销售记录回到已确认状态。
            </p>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              解锁原因 *（至少 4 个字，留审计）
              <Input value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} placeholder="例如：财务复核发现汇率有误" />
            </label>
            {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setUnlocking(null)}>取消</Button>
              <Button
                disabled={busyId === unlocking.id}
                onClick={async () => {
                  if (unlockReason.trim().length < 4) { setActionError("解锁原因至少填 4 个字。"); return; }
                  setBusyId(unlocking.id); setActionError("");
                  try {
                    await apiClient(`/api/commission/calculations/${unlocking.id}/unlock`, {
                      method: "POST", body: JSON.stringify({ reason: unlockReason.trim() }),
                    });
                    setUnlocking(null);
                    await refresh();
                  } catch (e) {
                    setActionError(e instanceof Error ? e.message : "解锁失败");
                  } finally { setBusyId(""); }
                }}
              >
                确认解锁
              </Button>
            </div>
          </div>
        </Modal>
      )}

      <CommissionDeep />
    </div>
  );
}
