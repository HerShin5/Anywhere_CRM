/**
 * 自动流获客：定时自动搜客规则（触发间隔 / 搜索源 / 自动同步进 CRM）。
 * 旧版：frontend/src/modules/auto-flow.ts（获客→背调→写信→发送→回信监控的
 * 流水线，状态存在浏览器 localStorage，本页只移植其中后端有接口的部分：
 * 自动搜客规则 + 手动触发；背调 / 写信 / 发送仍在旧版）。
 * 后端：GET/POST /api/auto-search/configs、POST /api/auto-search/configs/:id/run、
 *       DELETE /api/auto-search/configs/:id、GET /api/auto-search/stats。
 * 缺口：后端没有启用 / 停用接口（PATCH 只接受创建时的字段，status 不在其中，
 * 且列表只返回 active 的配置），停用即删除配置；intervalHours 定时调度
 * 尚未实现，当前为手动触发（见 backend/src/routes/auto-search.ts 注释）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface AutoSearchConfig {
  id: string;
  name: string;
  industry: string;
  regions: string[];
  keywords: string[];
  companySize?: "small" | "medium" | "large";
  sources: string[];
  limitPerRun: number;
  intervalHours: number;
  autoSyncToCrm: boolean;
  status: string;
  createdAt: string;
}

interface AutoSearchStats {
  totalRuns?: number;
  totalCandidates?: number;
  totalSynced?: number;
  [key: string]: unknown;
}

const SOURCE_LABEL: Record<string, string> = {
  google_maps: "Google 地图",
  linkedin: "LinkedIn",
  industry_sites: "行业网站",
  ai_web_search: "AI 网页搜索",
};

const SIZE_LABEL: Record<string, string> = {
  small: "小",
  medium: "中",
  large: "大",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function AutoFlow() {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("");
  const [regions, setRegions] = useState("");
  const [keywords, setKeywords] = useState("");
  const [companySize, setCompanySize] = useState("");
  const [sources, setSources] = useState<string[]>(["google_maps"]);
  const [limitPerRun, setLimitPerRun] = useState("20");
  const [intervalHours, setIntervalHours] = useState("24");
  const [autoSync, setAutoSync] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

  const q = useQuery("auto-search-configs", () =>
    apiClient<{ ok: boolean; configs: AutoSearchConfig[] }>("/api/auto-search/configs"),
  );
  const statsQ = useQuery("auto-search-stats", () =>
    apiClient<{ ok: boolean; stats: AutoSearchStats }>("/api/auto-search/stats"),
  );
  const configs = q.data?.configs ?? [];
  const stats = statsQ.data?.stats;

  const statsText = useMemo(() => {
    if (!stats) return "";
    const parts: string[] = [];
    if (typeof stats.totalRuns === "number") parts.push(`累计运行 ${stats.totalRuns} 次`);
    if (typeof stats.totalCandidates === "number") parts.push(`累计候选 ${stats.totalCandidates} 条`);
    if (typeof stats.totalSynced === "number") parts.push(`已同步线索 ${stats.totalSynced} 条`);
    return parts.join(" · ");
  }, [stats]);

  async function refresh() {
    invalidateQueries("auto-search-configs");
    await q.refetch();
  }

  function toggleSource(id: string) {
    setSources((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]));
  }

  async function create() {
    const regionList = regions.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    const keywordList = keywords.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    if (!name.trim() || !industry.trim() || !regionList.length || !keywordList.length || !sources.length) {
      setFormError("请填写名称、行业、地区、关键词，并至少选一个搜索源");
      return;
    }
    setFormError("");
    try {
      await apiClient("/api/auto-search/configs", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          industry: industry.trim(),
          regions: regionList,
          keywords: keywordList,
          companySize: companySize || undefined,
          sources,
          limitPerRun: Math.max(1, Math.min(100, Number(limitPerRun) || 20)),
          intervalHours: Math.max(1, Math.min(168, Number(intervalHours) || 24)),
          autoSyncToCrm: autoSync,
        }),
      });
      setName("");
      setIndustry("");
      setRegions("");
      setKeywords("");
      setSources(["google_maps"]);
      setShowForm(false);
      setNotice("规则已创建。定时调度尚未实现，请手动点“立即运行”。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    }
  }

  async function runNow(id: string) {
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      const res = await apiClient<{ ok: boolean; message?: string }>(`/api/auto-search/configs/${encodeURIComponent(id)}/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice(res.message || "搜索任务已启动，后台执行中，可在候选里查看结果。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "启动失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(id: string) {
    if (!window.confirm("停用并删除这条自动搜客规则？已跑出的候选不受影响。")) return;
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/auto-search/configs/${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotice("规则已删除。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>自动流获客</h1>
          <p>
            {q.data ? `${configs.length} 条自动搜客规则` : "加载中"}
            {statsText ? ` · ${statsText}` : ""} · 规则按间隔自动搜索，候选自动同步为线索
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "新建规则"}</Button>
        </div>
      </div>

      <Card title="说明">
        <p style={{ margin: 0, color: "var(--hatch-widget-muted)" }}>
          触发方式为每 N 小时跑一次，但后端定时调度尚未实现，当前需手动点“立即运行”。
          后端也没有启用 / 停用接口，停用即删除规则；删除不影响已跑出的候选和线索。
        </p>
      </Card>

      {showForm && (
        <Card title="新建自动搜客规则">
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ flex: 1, minWidth: 180 }}>
                规则名称
                <Input
                  placeholder="例如：美国越野配件经销商"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ flex: 1, minWidth: 180 }}>
                行业
                <Input
                  placeholder="例如：汽车配件"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ width: 140 }}>
                企业规模
                <Select value={companySize} onChange={(e) => setCompanySize(e.target.value)} style={{ width: "100%", marginTop: 4 }}>
                  <option value="">不限</option>
                  <option value="small">小</option>
                  <option value="medium">中</option>
                  <option value="large">大</option>
                </Select>
              </label>
            </div>
            <label>
              地区（逗号分隔）
              <Input
                placeholder="例如：美国、德国"
                value={regions}
                onChange={(e) => setRegions(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <label>
              关键词（逗号分隔）
              <Input
                placeholder="例如：off-road accessories, 4x4 parts"
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <div>
              <div style={{ marginBottom: 6 }}>搜索源</div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {Object.entries(SOURCE_LABEL).map(([id, label]) => (
                  <label key={id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="checkbox" checked={sources.includes(id)} onChange={() => toggleSource(id)} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ width: 160 }}>
                每次最多条数
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={limitPerRun}
                  onChange={(e) => setLimitPerRun(e.target.value)}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ width: 160 }}>
                间隔（小时）
                <Input
                  type="number"
                  min={1}
                  max={168}
                  value={intervalHours}
                  onChange={(e) => setIntervalHours(e.target.value)}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 22 }}>
                <input type="checkbox" checked={autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
                自动同步为线索
              </label>
            </div>
            {formError && <ErrorState error={new Error(formError)} />}
            <div>
              <Button onClick={create} disabled={!name.trim()}>
                保存规则
              </Button>
            </div>
          </div>
        </Card>
      )}

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && !showForm && <ErrorState error={new Error(formError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : configs.length === 0 ? (
          <EmptyState title="没有自动搜客规则" hint="点右上角“新建规则”，让系统按条件自动搜客。" />
        ) : (
          <Table<AutoSearchConfig>
            columns={[
              {
                key: "name",
                label: "规则",
                render: (c) => (
                  <span className="cell-primary">
                    {c.name}
                    <span style={{ display: "block", fontWeight: 400, color: "var(--hatch-widget-muted)" }}>
                      {c.industry}
                      {c.companySize ? ` · ${SIZE_LABEL[c.companySize] || c.companySize}企业` : ""} · 每 {c.intervalHours} 小时
                    </span>
                  </span>
                ),
              },
              { key: "regions", label: "地区", render: (c) => c.regions.join("、") || "—" },
              { key: "keywords", label: "关键词", render: (c) => c.keywords.join("、") || "—" },
              {
                key: "sources",
                label: "搜索源",
                render: (c) => (
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {c.sources.map((s) => (
                      <Badge key={s} tone="muted">
                        {SOURCE_LABEL[s] || s}
                      </Badge>
                    ))}
                  </span>
                ),
              },
              {
                key: "autoSyncToCrm",
                label: "同步目标",
                render: (c) => <Badge tone={c.autoSyncToCrm ? "green" : "muted"}>{c.autoSyncToCrm ? "自动同步为线索" : "仅留候选"}</Badge>,
              },
              {
                key: "status",
                label: "状态",
                render: (c) => <Badge tone={c.status === "active" ? "green" : "muted"}>{c.status === "active" ? "启用中" : c.status}</Badge>,
              },
              { key: "createdAt", label: "创建时间", render: (c) => fmt(c.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (c) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" disabled={busyId === c.id} onClick={() => runNow(c.id)}>
                      立即运行
                    </Button>
                    <Button variant="danger" disabled={busyId === c.id} onClick={() => remove(c.id)}>
                      停用
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={configs}
          />
        )}
      </Card>
    </div>
  );
}
