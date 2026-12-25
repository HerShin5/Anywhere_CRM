/**
 * 经营报表：本月经营快照（KPI + 商机漏斗 + 风险商机）。
 * 数据来自 GET /api/reports/executive（后端 reports.ts），
 * 客户总数来自 GET /api/customers?scope=team&page=1&pageSize=1 的 total（不全量拉客户）。
 * 金额按原币分列，不跨币种合计（与后端口径一致）。
 * 本页是只读 KPI 报表，没有可增删改的业务记录；唯一可配置项是
 * 「经营备注」：GET 返回 reportNote，编辑走 PATCH /api/reports/executive/note。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { apiClient } from "../api";
import type { Customer } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Spinner, StatCard, Table, RefreshButton } from "../components/ui";
import { formatMoney } from "../currency";

interface MoneyRow {
  currency: string;
  amount: number;
}

interface FunnelRow {
  stage: string;
  count: number;
  amounts: MoneyRow[];
  riskCount: number;
  weight: number;
  width?: number;
}

interface RiskRow {
  id: string;
  customer: string;
  owner: string;
  stage: string;
  amount: number;
  currency: string;
  riskReasons: string[];
  nextAction: string;
  expectedCloseAt: string;
}

interface ExecutiveReport {
  title: string;
  period: { label: string };
  headline: string;
  dataStatus: string;
  note: string;
  reportNote: string;
  metrics: {
    activeDealCount: number;
    activePipeline: MoneyRow[];
    weightedForecast: MoneyRow[];
    expectedThisMonth: MoneyRow[];
    wonThisMonth: MoneyRow[];
    riskAmounts: MoneyRow[];
    riskDealCount: number;
    winRate: number | null;
    closedCount: number;
  };
  funnel: FunnelRow[];
  riskRows: RiskRow[];
}

function moneyRows(rows: MoneyRow[]): string {
  if (!rows || rows.length === 0) return "—";
  return rows.map((r) => formatMoney(r.currency, Math.round(r.amount))).join("、");
}

export function Reports() {
  const { user } = useAuth();
  const [month, setMonth] = useState(() => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }).slice(0, 7));
  const report = useQuery(`reports-executive-${month}`, () => apiClient<ExecutiveReport>(`/api/reports/executive?month=${month}`));
  const customers = useQuery("reports-customers", () => apiClient<{ customers: Customer[]; total: number }>("/api/customers?scope=team&page=1&pageSize=1"));
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState("");

  // 客户总数只是辅助数字：它失败不挡整张报表，显示「—」并可刷新重试。
  const loading = report.loading && !report.data;
  const error = report.error;
  const funnelRows = useMemo(
    () =>
      (report.data?.funnel ?? []).map((row) => ({
        id: row.stage,
        stage: row.stage,
        count: row.count,
        amounts: row.amounts,
        riskCount: row.riskCount,
      })),
    [report.data],
  );

  async function refresh() {
    // 不先失效删数据：旧数留着后台换新，客户总数不会先变「—」。
    const results = await Promise.all([report.refetch(), customers.refetch()]);
    return results.every(Boolean);
  }
  // 首次进报表自动后台刷新一次：缓存里可能是成交前的旧快照，
  // 不能等用户手点刷新才对齐；旧数据先显示，新数据回来自动替换。
  const autoRefreshed = useRef(false);
  useEffect(() => {
    if (autoRefreshed.current) return;
    autoRefreshed.current = true;
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openNoteModal() {
    setNoteDraft(report.data?.reportNote ?? "");
    setNoteError("");
    setShowNoteModal(true);
  }

  async function saveNote() {
    setNoteSaving(true);
    setNoteError("");
    try {
      const saved = await apiClient<{ note: string }>("/api/reports/executive/note", {
        method: "PATCH",
        body: JSON.stringify({ note: noteDraft }),
      });
      setShowNoteModal(false);
      // 清空也立即回写缓存，避免旧备注在刷新回来前继续显示。
      report.setData((prev) => prev ? { ...prev, reportNote: saved.note } : prev);
      invalidateQueries("reports-executive");
      await report.refetch();
    } catch (e) {
      setNoteError(e instanceof Error ? e.message : "保存备注失败");
    } finally {
      setNoteSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>经营报表</h1>
            <p>加载中</p>
          </div>
        </div>
        <Spinner />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>经营报表</h1>
            <p>报表加载失败</p>
          </div>
        </div>
        <ErrorState error={new Error(`报表加载失败：${error.message || "请稍后重试"}。如果一直失败，请联系管理员查看系统日志。`)} onRetry={refresh} />
      </div>
    );
  }

  const m = report.data?.metrics;
  const winRate = m?.winRate === null || m?.winRate === undefined ? "—" : `${m.winRate}%`;

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>经营报表</h1>
          <p>
            {report.data ? `${report.data.period.label} · ${report.data.dataStatus}` : "暂无报表数据"}
            {report.data?.headline ? ` · ${report.data.headline}` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ fontSize: 13 }}>月份 <input className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
          {["manager", "admin", "super_admin"].includes(user?.role || "") && <Button variant="subtle" onClick={() => { window.location.href = `/api/reports/executive/export?month=${month}`; }}>导出 Excel</Button>}
          <RefreshButton onRefresh={refresh} />
        </div>
      </div>

      <div className="stats-row">
        <StatCard label="客户总数" value={customers.data ? String(customers.data.total ?? customers.data.customers.length) : customers.error ? "—" : "…"} sub={customers.error ? "客户数加载失败，点刷新重试" : customers.data ? (user?.role === "sales" ? "本人范围" : "团队范围") : "加载中"} />
        <StatCard label="活跃商机" value={String(m?.activeDealCount ?? 0)} sub="未成交、未丢单" />
        <StatCard label="本月成交金额" value={moneyRows(m?.wonThisMonth ?? [])} sub={`${m?.closedCount ?? 0} 个本月已关闭商机`} />
        <StatCard label="本月赢单率" value={winRate} sub={`风险商机 ${m?.riskDealCount ?? 0} 个`} />
      </div>

      <Card title="商机漏斗" sub={`截至 ${month} 月末各阶段商机（切月份漏斗跟着变）`}>
        {funnelRows.length === 0 ? (
          <EmptyState title="暂无漏斗数据" hint="新增或同步商机后，系统将自动生成漏斗快照。" />
        ) : (
          <>
          <div style={{ display: "grid", gap: 6, marginBottom: 12 }} aria-label="商机漏斗条形图">
            {funnelRows.map((r) => {
              const max = Math.max(1, ...funnelRows.map((x) => x.count));
              return (
                <div key={r.id} style={{ display: "grid", gridTemplateColumns: "72px 1fr 48px", gap: 8, alignItems: "center", fontSize: 13 }}>
                  <span>{r.stage}</span>
                  <span style={{ height: 14, borderRadius: 4, background: "var(--surface-2, rgba(127,127,127,.15))", overflow: "hidden" }}>
                    <span style={{ display: "block", height: "100%", width: `${Math.round((r.count / max) * 100)}%`, background: "var(--accent, #0071e3)", borderRadius: 4 }} />
                  </span>
                  <span className="num">{r.count}</span>
                </div>
              );
            })}
          </div>
          <Table
            columns={[
              { key: "stage", label: "阶段", render: (r) => <span className="cell-primary">{r.stage}</span> },
              { key: "count", label: "商机数", render: (r) => <span className="num">{r.count}</span> },
              { key: "amounts", label: "金额（原币）", render: (r) => moneyRows(r.amounts) },
              {
                key: "riskCount",
                label: "风险数",
                render: (r) =>
                  r.riskCount > 0 ? <Badge tone="amber">{r.riskCount} 个风险</Badge> : <span style={{ color: "var(--muted)" }}>无</span>,
              },
            ]}
            rows={funnelRows}
          />
          </>
        )}
      </Card>

      <Card title="加权预测">
        <p style={{ fontSize: 13, color: "var(--muted)", margin: 0 }}>
          阶段加权预测（询盘 5%、已联系 10%、已报价 30%、样品 50%、谈判 70%）：{moneyRows(m?.weightedForecast ?? [])}
          <br />
          本月预计成交：{moneyRows(m?.expectedThisMonth ?? [])} · 活跃管道：{moneyRows(m?.activePipeline ?? [])}
          <br />
          金额未应用汇率，所有金额按原币分别展示。
        </p>
      </Card>

      <Card title="经营备注">
        <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 12px" }}>
          {report.data?.reportNote ? report.data.reportNote.replace(/^[\uFFFD\s]+/, "") : user?.role === "finance" ? "还没有经营备注。" : "还没有经营备注，点下面按钮写一条本月经营要点。"}
        </p>
        {user?.role !== "finance" && (
          <Button variant="subtle" onClick={openNoteModal}>
            {report.data?.reportNote ? "编辑备注" : "写备注"}
          </Button>
        )}
      </Card>

      {showNoteModal && user?.role !== "finance" && (
        <Modal title="经营备注" onClose={() => setShowNoteModal(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              备注（最多 1000 字，随报表一起展示）
              <textarea
                className="input"
                rows={4}
                placeholder="例如：本月重点跟进 A 客户的大单，预计下周出结果…"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                style={{ width: "100%" }}
              />
            </label>
            {noteError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{noteError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setShowNoteModal(false)}>取消</Button>
              <Button onClick={saveNote} disabled={noteSaving || noteDraft === (report.data?.reportNote ?? "")}>
                {noteSaving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
