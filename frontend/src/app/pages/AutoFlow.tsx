/**
 * 自动流获客：自动搜客规则（搜索源 / 网页抓取爬虫源 / 定时或手动触发 /
 * 自动同步进 CRM）。2026-12-24 大哥批准把网页抓取爬虫关联进来：
 * 规则可选「网页抓取爬虫」源（目标网址、国家/地区、CSS 选择器、隐身模式），
 * 定时（勾选后按间隔）/手动触发抓取，候选入池、公司+国家去重，
 * 勾自动同步时同步为线索。流水线五步条计数来自后端真实统计
 * （已进线索=候选里真同步数，不是候选新增数）。
 * 后端：GET/POST/PATCH /api/auto-search/configs、POST /api/auto-search/configs/:id/run、
 *       DELETE /api/auto-search/configs/:id、GET /api/auto-search/stats。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton , useEditDirty } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { statusLabel } from "../labels";
import { SourceFilterStatsList, type SourceFilterStat } from "../components/SourceFilterStats";

interface AutoSearchConfig {
  id: string;
  name: string;
  industry: string;
  regions: string[];
  keywords: string[];
  companySize?: "small" | "medium" | "large";
  sources: string[];
  scraper?: { url: string; country: string; selectors: { name: string; css: string }[]; useStealth: boolean; engine?: string };
  verifyEmails?: boolean;
  limitPerRun: number;
  intervalHours: number;
  scheduleEnabled?: boolean;
  nextRunAt?: string;
  autoSyncToCrm: boolean;
  status: string;
  createdAt: string;
  lastRunAt?: string;
  lastRunStatus?: string;
  lastFound?: number;
  lastRunNewAdded?: number;
  lastRunError?: string;
  lastRunSourceStats?: Record<string, SourceFilterStat & { found?: number; added?: number }>;
  totalFound?: number;
  candidateCount?: number;
}

interface AutoSearchRun {
  id: string;
  status: string;
  totalFound: number;
  newAdded: number;
  duplicatesSkipped: number;
  errorMessage?: string;
  startedAt: string;
  finishedAt?: string;
}

interface AutoSearchCandidate {
  id: string;
  companyName: string;
  country?: string;
  contactEmail?: string;
  source: string;
  dedupeStatus: string;
  syncedToCrm: boolean;
  emailStatus?: string;
  discoveredAt: string;
}

interface AutoSearchStats {
  totalRuns?: number;
  totalCandidates?: number;
  totalSynced?: number;
  totalFound?: number;
  totalAdded?: number;
  totalDuplicates?: number;
  activeConfigs?: number;
  [key: string]: unknown;
}

const SOURCE_LABEL: Record<string, string> = {
  google_maps: "Google 地图",
  linkedin: "LinkedIn",
  industry_sites: "行业网站",
  ai_web_search: "AI 网页搜索",
  web_scraper: "网页抓取爬虫",
  exa: "Exa 找客户",
};

const SOURCE_DESC: Record<string, string> = {
  google_maps: "按地区找地图上的商家",
  linkedin: "找公司与联系人（需开通）",
  industry_sites: "行业网站名录",
  ai_web_search: "AI 联网搜索（需配模型）",
  web_scraper: "直接抓目标网址的名录页抽公司（可选 Crawl4AI JS 渲染）",
  exa: "语义找公司（需在 AI 配置页填 Exa Key，未配未开通）",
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

const emptyForm = {
  name: "",
  industry: "",
  regions: "",
  keywords: "",
  companySize: "",
  sources: ["google_maps"] as string[],
  scraperUrl: "",
  scraperCountry: "",
  scraperSelectors: "company=.company-name",
  scraperStealth: false,
  scraperEngine: "scrapling",
  verifyEmails: false,
  limitPerRun: "20",
  intervalHours: "24",
  scheduleEnabled: false,
  autoSync: false,
};

export function AutoFlow() {
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<AutoSearchConfig | null>(null);
  const [form, setForm] = useState(emptyForm);
  const formDirty = useEditDirty(editing?.id ?? null, form);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  // 查看候选/运行记录展开面板（自动流候选不在搜客清单里，别把人指错地方）
  const [detailId, setDetailId] = useState("");
  const [detailRuns, setDetailRuns] = useState<AutoSearchRun[]>([]);
  const [detailCandidates, setDetailCandidates] = useState<AutoSearchCandidate[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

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
    // 先失效再重取：只 refetch 时若在途请求/浏览器缓存回了旧列表，
    // 新建规则会出现「已创建但列表没刷新」（2026-12-24 实测）。
    invalidateQueries("auto-search");
    await Promise.all([q.refetch(), statsQ.refetch()]);
  }

  async function toggleDetail(c: AutoSearchConfig, force = false) {
    if (detailId === c.id && !force) {
      setDetailId("");
      return;
    }
    setDetailId(c.id);
    setDetailLoading(true);
    setDetailRuns([]);
    setDetailCandidates([]);
    try {
      const [runsRes, candRes] = await Promise.all([
        apiClient<{ ok: boolean; runs: AutoSearchRun[] }>(`/api/auto-search/configs/${encodeURIComponent(c.id)}/runs?limit=10`),
        apiClient<{ ok: boolean; candidates: AutoSearchCandidate[] }>(`/api/auto-search/configs/${encodeURIComponent(c.id)}/candidates?limit=50`),
      ]);
      setDetailRuns(runsRes.runs || []);
      setDetailCandidates(candRes.candidates || []);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "候选加载失败");
    } finally {
      setDetailLoading(false);
    }
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(c: AutoSearchConfig) {
    setEditing(c);
    setForm({
      name: c.name,
      industry: c.industry,
      regions: (c.regions || []).join("、"),
      keywords: (c.keywords || []).join("、"),
      companySize: c.companySize || "",
      sources: c.sources || ["google_maps"],
      scraperUrl: c.scraper?.url || "",
      scraperCountry: c.scraper?.country || "",
      scraperSelectors: (c.scraper?.selectors || []).map((x) => `${x.name}=${x.css}`).join("\n") || "company=.company-name",
      scraperStealth: c.scraper?.useStealth || false,
      scraperEngine: c.scraper?.engine || "scrapling",
      verifyEmails: c.verifyEmails || false,
      limitPerRun: String(c.limitPerRun ?? 20),
      intervalHours: String(c.intervalHours ?? 24),
      scheduleEnabled: c.scheduleEnabled || false,
      autoSync: c.autoSyncToCrm,
    });
    setFormError("");
    setShowCreate(false);
  }

  function toggleSource(id: string) {
    setForm((f) => {
      const adding = !f.sources.includes(id);
      return {
        ...f,
        sources: adding ? [...f.sources, id] : f.sources.filter((s) => s !== id),
        // 选爬虫默认勾上自动同步为线索（抓完直接进线索），不需要可再取消。
        autoSync: id === "web_scraper" && adding ? true : f.autoSync,
      };
    });
  }

  /** 选择器文本框解析：每行 name=css，空行跳过（与搜客页抓取同一格式）。 */
  function parseScraperSelectors() {
    return form.scraperSelectors
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const eq = line.indexOf("=");
        if (eq <= 0) throw new Error(`选择器格式不对：${line}（应为 name=css，例如 company=.company-name）`);
        return { name: line.slice(0, eq).trim(), css: line.slice(eq + 1).trim() };
      });
  }

  async function save() {
    const regionList = form.regions.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    const keywordList = form.keywords.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
    const hasSearchSource = form.sources.some((x) => x !== "web_scraper");
    const hasScraper = form.sources.includes("web_scraper");
    const missing = [
      !form.name.trim() && "规则名称",
      hasSearchSource && !form.industry.trim() && "行业",
      hasSearchSource && !regionList.length && "地区",
      hasSearchSource && !keywordList.length && "关键词",
      !form.sources.length && "来源（至少选一个）",
      hasScraper && !form.scraperUrl.trim() && "爬虫目标网址",
      hasScraper && !form.scraperCountry.trim() && "爬虫国家/地区",
    ].filter(Boolean);
    if (missing.length) {
      setFormError(`还缺：${missing.join("、")}，填好再保存`);
      return;
    }
    let scraperSelectors: { name: string; css: string }[] = [];
    if (hasScraper) {
      try {
        scraperSelectors = parseScraperSelectors();
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "选择器格式错误");
        return;
      }
    }
    setFormError("");
    setSaving(true);
    const payload = {
      name: form.name.trim(),
      industry: form.industry.trim(),
      regions: regionList,
      keywords: keywordList,
      companySize: form.companySize || undefined,
      sources: form.sources,
      scraper: hasScraper
        ? {
            url: form.scraperUrl.trim(),
            country: form.scraperCountry.trim(),
            selectors: scraperSelectors,
            useStealth: form.scraperStealth,
            engine: form.scraperEngine,
          }
        : null,
      limitPerRun: Math.max(1, Math.min(100, Number(form.limitPerRun) || 20)),
      intervalHours: Math.max(1, Math.min(168, Number(form.intervalHours) || 24)),
      scheduleEnabled: form.scheduleEnabled,
      autoSyncToCrm: form.autoSync,
      verifyEmails: form.verifyEmails,
    };
    try {
      if (editing) {
        await apiClient(`/api/auto-search/configs/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice("规则已更新。");
      } else {
        await apiClient("/api/auto-search/configs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setNotice(form.scheduleEnabled ? "规则已创建，会按间隔定时自动运行；也可手动点「立即运行」。" : "规则已创建。没勾定时，请手动点「立即运行」。");
      }
      closeModal();
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function runNow(c: AutoSearchConfig) {
    const who = c.sources.some((x) => x !== "web_scraper")
      ? `搜谁：${c.industry} · ${c.regions.join("、")} · 关键词 ${c.keywords.join("、")}\n`
      : "";
    const scrape = c.sources.includes("web_scraper") && c.scraper
      ? `抓哪页：${c.scraper.url}（${c.scraper.country}${c.scraper.useStealth ? " · 隐身模式" : ""}）\n`
      : "";
    const ok = await confirmDialog(
      `立即运行「${c.name}」？\n${who}${scrape}来源：${c.sources.map((x) => SOURCE_LABEL[x] || x).join("、")}，每次最多 ${c.limitPerRun} 条\n结果：${c.autoSyncToCrm ? "找到的会自动同步为线索（公司+国家去重）" : "只留候选，不自动进线索"}`,
    );
    if (!ok) return;
    const id = c.id;
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      const res = await apiClient<{ ok: boolean; message?: string; run?: AutoSearchRun }>(`/api/auto-search/configs/${encodeURIComponent(id)}/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setNotice("已启动，正在抓取…跑完这里会报结果。");
      // 轮询本次运行直到跑完，把结果/失败原因直接报出来。
      // 旧版只报「已启动」就刷新，失败（如网址被拦）候选 0 也看不出为什么。
      let finished: AutoSearchRun | undefined;
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const runsRes = await apiClient<{ ok: boolean; runs: AutoSearchRun[] }>(
          `/api/auto-search/configs/${encodeURIComponent(id)}/runs?limit=5`,
        ).catch(() => null);
        const mine = runsRes?.runs?.find((r) => r.id === res.run?.id) || runsRes?.runs?.[0];
        if (mine && mine.status !== "running") {
          finished = mine;
          break;
        }
      }
      if (finished?.status === "failed") {
        setNotice("");
        setFormError(`运行失败：${finished.errorMessage || "没抓到结果，检查目标网址和选择器"}`);
      } else if (finished) {
        setNotice(`运行完成：找到 ${finished.totalFound} 条，新增候选 ${finished.newAdded} 条，去重跳过 ${finished.duplicatesSkipped} 条。点「查看候选」看明细。`);
      } else {
        setNotice(res.message || "还在后台跑，稍后点刷新看上次运行结果。");
      }
      await refresh();
      if (detailId === id) await toggleDetail(c, true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "启动失败");
    } finally {
      setBusyId("");
    }
  }

  async function togglePause(c: AutoSearchConfig) {
    const next = c.status === "paused" ? "active" : "paused";
    setBusyId(c.id);
    try {
      await apiClient(`/api/auto-search/configs/${encodeURIComponent(c.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      setNotice(next === "paused" ? "规则已停用（没删，随时可启用）。" : "规则已启用。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(c: AutoSearchConfig) {
    if (!await confirmDialog(`删除规则「${c.name}」？删了找不回；已跑出的候选和线索不受影响。只想暂停请用「停用」。`, { danger: true })) return;
    setBusyId(c.id);
    setFormError("");
    try {
      await apiClient(`/api/auto-search/configs/${encodeURIComponent(c.id)}`, { method: "DELETE" });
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
            {statsText ? ` · ${statsText}` : ""} · 勾了定时的规则会按间隔自动跑，也可手动立即运行
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await refresh(); return !q.error; }} />
          <Button magnetic onClick={openCreate}>新建规则</Button>
        </div>
      </div>

      <Card title="获客流水线" sub="搜索 → 候选 → 进线索，每步真实计数">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "stretch" }}>
          {[
            ["自动搜客规则", `${configs.length} 条`, "定好行业地区关键词"],
            ["累计运行", `${stats?.totalRuns ?? 0} 次`, "手动+定时触发"],
            ["找到候选", `${stats?.totalFound ?? 0} 条`, "搜到/抓到的公司"],
            ["已进线索", `${stats?.totalSynced ?? 0} 条`, "真同步进 CRM 跟进"],
            ["去重跳过", `${stats?.totalDuplicates ?? 0} 条`, "重复的不重复建"],
          ].map(([label, value, hint], i, arr) => (
            <div key={label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: "12px 16px", minWidth: 120 }}>
                <div style={{ fontSize: 13, color: "var(--muted)" }}>{label}</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{value}</div>
                <div style={{ fontSize: 13, color: "var(--muted)" }}>{hint}</div>
              </div>
              {i < arr.length - 1 && <span aria-hidden style={{ color: "var(--muted)", fontSize: 18 }}>→</span>}
            </div>
          ))}
        </div>
      </Card>

      <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
        定时自动运行：建/编辑规则时勾「按间隔定时自动运行」才会定时跑（老规则没勾不会被自动跑）；
        停用是真暂停（不删规则，随时启用），删除才删规则。
      </p>

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : configs.length === 0 ? (
          <EmptyState title="没有自动搜客规则" hint="点右上角“新建规则”：选搜索源按行业地区搜，或选网页抓取爬虫抓目标网址；勾定时会按间隔自动跑，也可手动立即运行。" />
        ) : (
          <Table<AutoSearchConfig>
            columns={[
              {
                key: "name",
                label: "规则",
                render: (c) => (
                  <span className="cell-primary">
                    {c.name}
                    <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>
                      {c.industry || (c.sources.includes("web_scraper") ? "网页抓取" : "—")}
                      {c.companySize ? ` · ${SIZE_LABEL[c.companySize] || "不限规模"}企业` : ""}
                    </span>
                    {c.sources.includes("web_scraper") && c.scraper ? (
                      <span style={{ display: "block", fontWeight: 400, color: "var(--muted)", wordBreak: "break-all" }}>
                        抓 {c.scraper.url}（{c.scraper.country}{c.scraper.useStealth ? " · 隐身" : ""}）
                      </span>
                    ) : null}
                  </span>
                ),
              },
              { key: "regions", label: "地区", render: (c) => c.regions.join("、") || c.scraper?.country || "—" },
              { key: "keywords", label: "关键词", render: (c) => c.keywords.join("、") || "—" },
              {
                key: "sources",
                label: "搜索源",
                render: (c) => (
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {c.sources.map((s) => (
                      <span key={s} className="chip">
                        {SOURCE_LABEL[s] || s}
                      </span>
                    ))}
                  </span>
                ),
              },
              {
                key: "autoSyncToCrm",
                label: "同步目标",
                render: (c) => <Badge tone={c.autoSyncToCrm ? "green" : "muted"} dot>{c.autoSyncToCrm ? "自动同步为线索" : "仅留候选"}</Badge>,
              },
              {
                key: "status",
                label: "状态",
                render: (c) => c.status === "paused"
                  ? <Badge tone="muted" dot>已停用</Badge>
                  : c.scheduleEnabled
                  ? <Badge tone="green" dot>定时运行 · 每 {c.intervalHours} 小时</Badge>
                  : <Badge tone="green" dot>手动运行</Badge>,
              },
              {
                key: "lastRun",
                label: "上次运行 / 找到",
                render: (c) => c.lastRunAt
                  ? (
                    <span>
                      {fmt(c.lastRunAt)}
                      <span style={{ display: "block", color: "var(--muted)" }}>
                        {c.lastRunStatus === "running" ? "运行中…" : c.lastRunStatus === "failed" ? "运行失败" : "运行完成"}
                        {" · "}找到 {c.lastFound ?? 0} 条 · 新增 {c.lastRunNewAdded ?? 0} 条 · 累计 {c.totalFound ?? 0} 条
                      </span>
                      {c.lastRunStatus === "failed" && c.lastRunError ? (
                        <span style={{ display: "block", color: "var(--rose)" }}>{c.lastRunError}</span>
                      ) : null}
                      {c.scheduleEnabled && c.nextRunAt ? (
                        <span style={{ display: "block", color: "var(--muted)" }}>下次定时 {fmt(c.nextRunAt)}</span>
                      ) : null}
                      {c.lastRunSourceStats ? (
                        <SourceFilterStatsList
                          stats={Object.entries(c.lastRunSourceStats)
                            .filter(([, stat]) => (stat.found ?? stat.count ?? 0) > 0)
                            .map(([id, stat]) => ({
                              ...stat,
                              id,
                              name: SOURCE_LABEL[id] || id,
                              count: stat.found ?? stat.count ?? 0,
                              retainedCount: stat.added ?? stat.retainedCount ?? 0,
                            }))}
                        />
                      ) : null}
                    </span>
                  )
                  : (
                    <span>
                      还没跑过
                      {c.scheduleEnabled && c.nextRunAt ? (
                        <span style={{ display: "block", color: "var(--muted)" }}>下次定时 {fmt(c.nextRunAt)}</span>
                      ) : null}
                    </span>
                  ),
              },
              {
                key: "results",
                label: "结果",
                render: (c) => (
                  <Button variant="subtle" onClick={() => toggleDetail(c)}>
                    {detailId === c.id ? "收起" : `查看候选${c.candidateCount ? `（${c.candidateCount}）` : ""}`}
                  </Button>
                ),
              },
              { key: "createdAt", label: "创建时间", render: (c) => fmt(c.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (c) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button
                      variant="subtle"
                      disabled={busyId === c.id || c.status === "paused"}
                      title={c.status === "paused" ? "规则已停用，先点「启用」再运行" : undefined}
                      onClick={() => runNow(c)}
                    >
                      {busyId === c.id ? "抓取中…" : "立即运行"}
                    </Button>
                    <Button variant="subtle" disabled={busyId === c.id} onClick={() => openEdit(c)}>
                      编辑
                    </Button>
                    <Button variant="subtle" disabled={busyId === c.id} onClick={() => togglePause(c)}>
                      {c.status === "paused" ? "启用" : "停用"}
                    </Button>
                    <Button variant="danger" disabled={busyId === c.id} onClick={() => remove(c)}>
                      删除规则
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={configs}
          />
        )}
      </Card>

      {detailId && (
        <Card title={`候选与运行记录：${configs.find((c) => c.id === detailId)?.name || ""}`} sub="自动流跑出的候选在这里看，不在搜客清单">
          {detailLoading ? (
            <Spinner />
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>运行记录（最近 {detailRuns.length} 次）</div>
                {detailRuns.length === 0 ? (
                  <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>还没跑过，点规则的「立即运行」。</p>
                ) : detailRuns.map((r) => (
                  <div key={r.id} style={{ fontSize: 13, padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
                    {fmt(r.finishedAt || r.startedAt)} · {r.status === "running" ? "运行中" : r.status === "failed" ? "失败" : "完成"}
                    {" · "}找到 {r.totalFound} · 新增 {r.newAdded} · 去重 {r.duplicatesSkipped}
                    {r.errorMessage ? <span style={{ display: "block", color: "var(--rose)" }}>{r.errorMessage}</span> : null}
                  </div>
                ))}
              </div>
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>候选（{detailCandidates.length} 条）</div>
                {detailCandidates.length === 0 ? (
                  <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>暂无候选。跑完没候选时看上面运行记录的失败原因，或检查目标网址与 CSS 选择器。</p>
                ) : detailCandidates.map((x) => (
                  <div key={x.id} style={{ fontSize: 13, padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
                    {x.companyName}{x.country ? ` · ${x.country}` : ""}{x.contactEmail ? ` · ${x.contactEmail}` : ""}
                    {" · "}{SOURCE_LABEL[x.source] || x.source}
                    {x.emailStatus ? ` · 邮箱${{ safe: "可达", risky: "有风险", invalid: "无效", unknown: "未验出" }[x.emailStatus] || x.emailStatus}` : ""}
                    {" · "}{x.syncedToCrm ? "已进线索" : x.dedupeStatus === "duplicate" ? "重复跳过" : "候选"}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建自动搜客规则" : `编辑规则：${editing?.name}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{fontWeight:700,fontSize:14,marginTop:6}}>① 搜谁<span style={{display:"block",fontWeight:400,fontSize:13,color:"var(--muted)",marginTop:2}}>想找什么样的客户（只用网页抓取爬虫时行业/地区/关键词可不填）</span></div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                规则名称 *
                <Input
                  placeholder="例如：美国越野配件经销商"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  style={{ width: "100%" }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                行业{form.sources.some((x) => x !== "web_scraper") ? " *" : ""}
                <Input
                  placeholder="例如：汽车配件"
                  value={form.industry}
                  onChange={(e) => setForm({ ...form, industry: e.target.value })}
                  style={{ width: "100%" }}
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                企业规模
                <Select value={form.companySize} onChange={(e) => setForm({ ...form, companySize: e.target.value })} style={{ width: 140 }}>
                  <option value="">不限</option>
                  <option value="small">小</option>
                  <option value="medium">中</option>
                  <option value="large">大</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              地区{form.sources.some((x) => x !== "web_scraper") ? " *" : ""}（多个用逗号、顿号或换行分开）
              <Input
                placeholder="例如：美国、德国"
                value={form.regions}
                onChange={(e) => setForm({ ...form, regions: e.target.value })}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              关键词{form.sources.some((x) => x !== "web_scraper") ? " *" : ""}（多个用逗号、顿号或换行分开）
              <Input
                placeholder="例如：off-road accessories, 4x4 parts"
                value={form.keywords}
                onChange={(e) => setForm({ ...form, keywords: e.target.value })}
              />
            </label>
            <div style={{ fontSize: 13 }}>
              <div style={{fontWeight:700,fontSize:14,marginTop:6}}>② 去哪找<span style={{display:"block",fontWeight:400,fontSize:13,color:"var(--muted)",marginTop:2}}>至少选一个；没开通的源跑不出结果</span></div><div style={{ marginBottom: 6 }}>来源 *</div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {Object.entries(SOURCE_LABEL).map(([id, label]) => (
                  <label key={id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="checkbox" checked={form.sources.includes(id)} onChange={() => toggleSource(id)} />
                    <span>{label}<span style={{ display: "block", fontSize: 13, color: "var(--muted)" }}>{SOURCE_DESC[id]}</span></span>
                  </label>
                ))}
              </div>
            </div>
            {form.sources.includes("web_scraper") && (
              <div style={{ display: "grid", gap: 12, border: "1px solid var(--border)", borderRadius: 12, padding: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>
                  网页抓取爬虫
                  <span style={{ display: "block", fontWeight: 400, fontSize: 13, color: "var(--muted)", marginTop: 2 }}>
                    直接抓目标网站的公开页面（公司名录、黄页、展会名录等），按 CSS 选择器抽公司与联系方式，公司 + 国家自动去重。
                  </span>
                </div>
                <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                  目标网址 *
                  <Input
                    placeholder="https://…（只允许公网地址）"
                    value={form.scraperUrl}
                    onChange={(e) => setForm({ ...form, scraperUrl: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </label>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                  <label style={{ flex: 1, minWidth: 140, display: "grid", gap: 4, fontSize: 13 }}>
                    国家 / 地区 *（去重用）
                    <Input placeholder="例如：德国" value={form.scraperCountry} onChange={(e) => setForm({ ...form, scraperCountry: e.target.value })} />
                  </label>
                  <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                    <input type="checkbox" checked={form.scraperStealth} onChange={(e) => setForm({ ...form, scraperStealth: e.target.checked })} />
                    隐身模式（JS 渲染 / 反爬站点用）
                  </label>
                  <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                    抓取引擎
                    <Select value={form.scraperEngine} onChange={(e) => setForm({ ...form, scraperEngine: e.target.value })} style={{ width: 220 }}>
                      <option value="scrapling">普通抓取（CSS 选择器抽公司）</option>
                      <option value="crawl4ai">Crawl4AI（JS 页面渲染后抽公司）</option>
                    </Select>
                  </label>
                </div>
                <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                  CSS 选择器（每行一个，格式 name=css）
                  <textarea
                    className="input"
                    rows={2}
                    value={form.scraperSelectors}
                    onChange={(e) => setForm({ ...form, scraperSelectors: e.target.value })}
                    placeholder={"company=.company-name\ncontact=.contact-name"}
                  />
                </label>
              </div>
            )}
            <div style={{fontWeight:700,fontSize:14,marginTop:6}}>③ 结果怎么处理<span style={{display:"block",fontWeight:400,fontSize:13,color:"var(--muted)",marginTop:2}}>找到以后怎么办</span></div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                每次最多条数
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={form.limitPerRun}
                  onChange={(e) => setForm({ ...form, limitPerRun: e.target.value })}
                  style={{ width: 160 }}
                />
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 22, fontSize: 13 }}>
                <input type="checkbox" checked={form.scheduleEnabled} onChange={(e) => setForm({ ...form, scheduleEnabled: e.target.checked })} />
                <span>按间隔定时自动运行<span style={{ display: "block", fontSize: 13, color: "var(--muted)", fontWeight: 400 }}>不勾：只手动点「立即运行」；勾上：每隔右边小时数自动跑一次。</span></span>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                间隔（小时）
                <Input
                  type="number"
                  min={1}
                  max={168}
                  value={form.intervalHours}
                  disabled={!form.scheduleEnabled}
                  title={form.scheduleEnabled ? undefined : "先勾「按间隔定时自动运行」"}
                  onChange={(e) => setForm({ ...form, intervalHours: e.target.value })}
                  style={{ width: 160 }}
                />
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 22, fontSize: 13 }}>
                <input type="checkbox" checked={form.verifyEmails} onChange={(e) => setForm({ ...form, verifyEmails: e.target.checked })} />
                <span>进线索前验证邮箱<span style={{ display: "block", fontSize: 13, color: "var(--muted)", fontWeight: 400 }}>勾上：候选邮箱先验真假，无效的不进线索，护发信域名。</span></span>
              </label>
              <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 22, fontSize: 13 }}>
                <input type="checkbox" checked={form.autoSync} onChange={(e) => setForm({ ...form, autoSync: e.target.checked })} />
                <span>自动同步为线索<span style={{ display: "block", fontSize: 13, color: "var(--muted)", fontWeight: 400 }}>不勾（推荐）：只进候选清单，你看过再转线索；勾上：找到的直接进线索，可能带进不准的。</span></span>
              </label>
            </div>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving || !formDirty}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
