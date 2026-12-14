/**
 * 搜客：按关键词 / 行业 / 地区搜索公开来源的潜在客户。
 * 旧版：frontend/src/modules/lead-finder.ts
 * 后端：POST /api/lead-finder/search（返回 opportunities）、
 *       GET /api/lead-finder/providers（各搜索源配置状态）、
 *       POST /api/prospects/:id/convert-to-lead（保存为线索，需 Idempotency-Key）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery, safeRandomUUID} from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { maskContactInfo } from "../components/SampleTag";
import { confirmDialog } from "../components/Confirm";
import { LeadFinderDeep } from "./deep/LeadFinderDeep";
import { NotEnabledNotice } from "../components/StatusNotice";
import { AccordionGroup, AccordionSection } from "../components/Accordion";

interface ProviderStatus {
  id: string;
  name: string;
  category?: string;
  accessMode?: string;
  requiresKey?: boolean;
  ready?: boolean;
  enabled?: boolean;
  hasApiKey?: boolean;
}

interface Opportunity {
  id: string;
  company: string;
  business?: string;
  country: string;
  website: string;
  contact?: string;
  contactInfo?: string;
  description?: string;
  status: string;
  sourceLabel?: string;
  confidence?: number;
  createdAt: string;
}

interface SourceStat {
  id: string;
  name: string;
  count: number;
  retainedCount?: number;
  status?: string;
  error?: string;
}

interface IncrementalStats {
  rawCount: number;
  returnedCount: number;
  deduplicatedCount: number;
  relevanceFilteredCount?: number;
  countryFilteredCount?: number;
  truncatedCount?: number;
  existingFilteredCount: number;
  newCount: number;
}

interface SearchResult {
  opportunities: Opportunity[];
  sourceStats?: SourceStat[];
  incrementalStats?: IncrementalStats;
  skipped?: string[];
  providersUsed?: string[];
  runId?: string;
}

const STATUS_LABEL: Record<string, string> = {
  preview: "待核验",
  contactable: "可联系",
  contacted: "已联系",
  synced: "已转线索",
  excluded: "已排除",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function LeadFinder() {
  const [goal, setGoal] = useState("");
  const [productKeywords, setProductKeywords] = useState("");
  const [countries, setCountries] = useState("");
  const [industry, setIndustry] = useState("");
  const [customerType, setCustomerType] = useState("");
  const [excludeKeywords, setExcludeKeywords] = useState("");
  const [limit, setLimit] = useState("12");
  const [results, setResults] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [configProvider, setConfigProvider] = useState<ProviderStatus | null>(null);
  const [configApiKey, setConfigApiKey] = useState("");
  const [configBaseUrl, setConfigBaseUrl] = useState("");
  const [configEnabled, setConfigEnabled] = useState(true);
  const [configBusy, setConfigBusy] = useState(false);
  const [configError, setConfigError] = useState("");
  // Scrapling 网页抓取（2026-12-07）：直接抓目标站页面，命中同步为线索。
  const [scrapeUrl, setScrapeUrl] = useState("");
  const [scrapeCountry, setScrapeCountry] = useState("");
  const [scrapeSelectors, setScrapeSelectors] = useState("company=.company-name\ncontact=.contact-name");
  const [scrapeStealth, setScrapeStealth] = useState(false);
  const [scrapeBusy, setScrapeBusy] = useState(false);
  const [scrapeError, setScrapeError] = useState("");
  const [scrapeResult, setScrapeResult] = useState<import("../api").ScraplingResult | null>(null);
  const [scrapeSynced, setScrapeSynced] = useState<{ created: number; duplicates: number } | null>(null);
  const [scrapeStatus, setScrapeStatus] = useState<{ available: boolean; message: string } | null>(null);

  const providersQ = useQuery("lead-finder-providers", () =>
    apiClient<{ providers: ProviderStatus[] }>("/api/lead-finder/providers"),
  );
  const providers = providersQ.data?.providers ?? [];
  const unready = useMemo(
    () => providers.filter((p) => p.requiresKey && !p.ready),
    [providers],
  );
  const rows = results?.opportunities ?? [];

  async function search() {
    if (!productKeywords.trim() && !goal.trim() && !industry.trim()) {
      setSearchError("请至少填写产品关键词、目标描述或行业中的一项");
      return;
    }
    setSearching(true);
    setSearchError("");
    setNotice("");
    try {
      const res = await apiClient<SearchResult>("/api/lead-finder/search", {
        method: "POST",
        body: JSON.stringify({
          goal: goal.trim(),
          productKeywords: productKeywords.trim(),
          countries: countries.trim(),
          industry: industry.trim(),
          customerType: customerType.trim(),
          excludeKeywords: excludeKeywords.trim(),
          sources: [],
          useAi: false,
          limit: Math.max(1, Math.min(30, Number(limit) || 12)),
        }),
      });
      setResults(res);
      if (!res.opportunities?.length) setNotice("本次搜索没有返回候选，可换关键词或检查搜索源配置。");
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setSearching(false);
    }
  }

  function openConfig(p: ProviderStatus) {
    setConfigProvider(p);
    setConfigApiKey("");
    setConfigBaseUrl("");
    setConfigEnabled(true);
    setConfigError("");
  }

  async function saveConfig() {
    if (!configProvider) return;
    // 密钥留空时后端保留已有密钥（只改启用状态）；未配过密钥又要启用时后端会 400 提示。
    setConfigBusy(true);
    setConfigError("");
    try {
      await apiClient("/api/lead-finder/source-config", {
        method: "POST",
        body: JSON.stringify({
          provider: configProvider.id,
          apiKey: configApiKey.trim(),
          baseUrl: configBaseUrl.trim(),
          enabled: configEnabled,
        }),
      });
      setNotice(`「${configProvider.name}」密钥已保存${configEnabled ? "并启用" : ""}。`);
      setConfigProvider(null);
      setConfigApiKey("");
      await providersQ.refetch();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setConfigBusy(false);
    }
  }

  async function testConfig(p: ProviderStatus) {
    setBusyId(p.id);
    setNotice("");
    try {
      const res = await apiClient<{ ok?: boolean; message?: string }>("/api/lead-finder/source-config/test", {
        method: "POST",
        body: JSON.stringify({ provider: p.id }),
      });
      setNotice(res.message || `「${p.name}」连接测试完成。`);
      await providersQ.refetch();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "测试失败");
    } finally {
      setBusyId("");
    }
  }

  async function removeConfig(p: ProviderStatus) {
    if (!await confirmDialog(`确定删除「${p.name}」的密钥配置吗？删除后该搜索源将不可用。`, { danger: true })) return;
    setBusyId(p.id);
    try {
      await apiClient(`/api/lead-finder/source-config/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      setNotice(`「${p.name}」密钥配置已删除。`);
      await providersQ.refetch();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function saveToLead(id: string) {
    setBusyId(id);
    setNotice("");
    try {
      await apiClient(`/api/prospects/${encodeURIComponent(id)}/convert-to-lead`, {
        method: "POST",
        headers: { "Idempotency-Key": safeRandomUUID() },
        body: JSON.stringify({}),
      });
      setNotice("已保存为线索，可在「线索」页查看。");
      setResults((prev) =>
        prev
          ? { ...prev, opportunities: prev.opportunities.map((o) => (o.id === id ? { ...o, status: "synced" } : o)) }
          : prev,
      );
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setBusyId("");
    }
  }

  /** 选择器文本框解析：每行 name=css，空行跳过。 */
  function parseSelectors() {
    return scrapeSelectors
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const eq = line.indexOf("=");
        if (eq <= 0) throw new Error(`选择器格式不对：${line}（应为 name=css，例如 company=.company-name）`);
        return { name: line.slice(0, eq).trim(), css: line.slice(eq + 1).trim() };
      });
  }

  async function checkScrapeStatus() {
    try {
      const s = await apiClient<{ available: boolean; message: string }>("/api/scrapling/status");
      setScrapeStatus({ available: s.available, message: s.message });
    } catch (err) {
      setScrapeStatus({ available: false, message: err instanceof Error ? err.message : "状态检查失败" });
    }
  }

  async function scrapePage(sync: boolean) {
    if (!scrapeUrl.trim()) {
      setScrapeError("请先填要抓取的网页地址");
      return;
    }
    let selectors: { name: string; css: string }[];
    try {
      selectors = parseSelectors();
    } catch (err) {
      setScrapeError(err instanceof Error ? err.message : "选择器格式错误");
      return;
    }
    setScrapeBusy(true);
    setScrapeError("");
    setScrapeSynced(null);
    try {
      const body = {
        url: scrapeUrl.trim(),
        selectors,
        country: scrapeCountry.trim(),
        useStealth: scrapeStealth,
      };
      if (sync) {
        const res = await apiClient<{ result: import("../api").ScraplingResult; created: number; duplicates: number; total: number }>(
          "/api/scrapling/scrape-and-sync",
          { method: "POST", body: JSON.stringify(body) },
        );
        setScrapeResult(res.result);
        setScrapeSynced({ created: res.created, duplicates: res.duplicates });
        setNotice(`抓取完成：新建线索 ${res.created} 条，重复 ${res.duplicates} 条（已去重）。`);
      } else {
        const res = await apiClient<{ result: import("../api").ScraplingResult }>("/api/scrapling/scrape", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setScrapeResult(res.result);
      }
    } catch (err) {
      setScrapeError(err instanceof Error ? err.message : "抓取失败");
    } finally {
      setScrapeBusy(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>搜客</h1>
          <p>按产品、行业、地区搜索公开来源的潜在客户，挑中的保存为线索</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton label="刷新搜索源" onRefresh={() => providersQ.refetch()} />
        </div>
      </div>


      {unready.length > 0 && (
        <NotEnabledNotice
          title={
            providers.length > 0 && unready.length >= providers.filter((p) => p.requiresKey).length && !providers.some((p) => p.ready)
              ? "搜客未开通（搜索源密钥都没配）。"
              : "部分搜索源未开通（没配密钥）。"
          }
          badge="未配置"
        >
          以下搜索源需要配置密钥后才能使用：{unready.map((p) => p.name).join("、")}。
          点下方搜索源列表里的「配置密钥」填写；未配置的源本次搜索会自动跳过，不会假装搜过。
          没有密钥就保持未开通，不要填假密钥。
        </NotEnabledNotice>
      )}

      <AccordionGroup label="搜客三个工具">
      <AccordionSection title="① 多源搜索" summary="填产品/行业/地区，一次查多个公开搜索源，挑中的保存为线索；未配密钥的源自动跳过" defaultOpen>
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            目标描述
            <Input
              placeholder="例如：找美国做越野车改装件的经销商…"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              style={{ width: "100%", marginTop: 4 }}
            />
          </label>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ flex: 1, minWidth: 180 }}>
              产品关键词
              <Input
                placeholder="例如：off-road accessories"
                value={productKeywords}
                onChange={(e) => setProductKeywords(e.target.value)}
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
            <label style={{ flex: 1, minWidth: 180 }}>
              国家 / 地区
              <Input
                placeholder="例如：美国、德国（逗号分隔）"
                value={countries}
                onChange={(e) => setCountries(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ flex: 1, minWidth: 180 }}>
              客户类型
              <Input
                placeholder="例如：经销商、改装店"
                value={customerType}
                onChange={(e) => setCustomerType(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <label style={{ flex: 1, minWidth: 180 }}>
              排除关键词
              <Input
                placeholder="不需要的词，逗号分隔"
                value={excludeKeywords}
                onChange={(e) => setExcludeKeywords(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <label style={{ width: 140 }}>
              数量上限
              <Select value={limit} onChange={(e) => setLimit(e.target.value)} style={{ width: "100%", marginTop: 4 }}>
                <option value="6">6 条</option>
                <option value="12">12 条</option>
                <option value="15">15 条</option>
              </Select>
            </label>
          </div>
          {searchError && <ErrorState error={new Error(searchError)} />}
          {notice && <p style={{ margin: 0 }}>{notice}</p>}
          <div>
            <Button magnetic onClick={search} disabled={searching}>
              {searching ? "搜索中…" : "开始搜索"}
            </Button>
          </div>
        </div>

      {results && results.sourceStats && results.sourceStats.length > 0 && (
        <Card title="各搜索源结果">
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {results.sourceStats.map((s) => (
              <Badge key={s.id} tone={s.error ? "rose" : (s.retainedCount ?? s.count) > 0 ? "green" : "muted"} dot>
                {s.name}：原始 {s.count} 条{typeof s.retainedCount === "number" ? ` · 入池 ${s.retainedCount} 条` : ""}{s.error ? `（${s.error}）` : ""}
              </Badge>
            ))}
          </div>
          {results.incrementalStats && (
            <p style={{ margin: "8px 0 0", color: "var(--muted)", fontSize: 13 }}>
              本次原始返回 {results.incrementalStats.rawCount} 条，入池 {results.incrementalStats.returnedCount} 条
              （新增 {results.incrementalStats.newCount} 条）；去重/无效 {results.incrementalStats.deduplicatedCount} 条、
              国家不符 {results.incrementalStats.countryFilteredCount ?? 0} 条、
              不相关/命中排除词 {results.incrementalStats.relevanceFilteredCount ?? 0} 条、
              已有客户/线索 {results.incrementalStats.existingFilteredCount} 条、
              超上限截断 {results.incrementalStats.truncatedCount ?? 0} 条。
            </p>
          )}
          {results.skipped && results.skipped.length > 0 && (
            <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 13 }}>
              被过滤示例：{results.skipped.slice(0, 5).join("；")}
            </p>
          )}
        </Card>
      )}

      <Card>
        {searching ? (
          <Spinner />
        ) : !results ? (
          <EmptyState compact title="还没有搜索结果" hint="填好搜索条件，点“开始搜索”。" />
        ) : rows.length === 0 ? (
          <EmptyState compact title="没有找到候选" hint="换个关键词或放宽条件再试一次。" />
        ) : (
          <Table<Opportunity>
            columns={[
              {
                key: "company",
                label: "公司",
                render: (o) => (
                  <span className="cell-primary">
                    {o.company}
                    {o.website ? (
                      <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>
                        {o.website}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              { key: "country", label: "国家", render: (o) => o.country || "—" },
              {
                key: "contact",
                label: "联系方式",
                render: (o) => maskContactInfo(o.contactInfo || o.contact),
              },
              {
                key: "sourceLabel",
                label: "来源",
                render: (o) => <Badge tone="muted">{o.sourceLabel || o.business || "公开来源"}</Badge>,
              },
              {
                key: "status",
                label: "状态",
                render: (o) => (
                  <Badge tone={o.status === "synced" ? "green" : o.status === "excluded" ? "rose" : "muted"} dot>
                    {STATUS_LABEL[o.status] || o.status || "—"}
                  </Badge>
                ),
              },
              { key: "createdAt", label: "发现时间", render: (o) => fmt(o.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (o) => (
                  <Button
                    variant="subtle"
                    disabled={busyId === o.id || o.status === "synced"}
                    onClick={() => saveToLead(o.id)}
                  >
                    {o.status === "synced" ? "已保存" : "保存为线索"}
                  </Button>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      </AccordionSection>

      <AccordionSection title="② 网页抓取（高级）" summary="已有目标网站时直接抓页面抽公司与联系方式，不走搜索源密钥">
        <div style={{ display: "grid", gap: 12 }}>
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
            直接抓目标网站的公开页面（公司名录、黄页、展会名录等），按 CSS 选择器抽出公司与联系方式，一键同步为线索（公司 + 国家自动去重）。
            {scrapeStatus ? (
              <span>状态：{scrapeStatus.message}</span>
            ) : (
              <Button variant="subtle" onClick={checkScrapeStatus}>检查网页抓取是否可用</Button>
            )}
          </p>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            网页地址 *
            <Input
              placeholder="https://…（只允许公网地址）"
              value={scrapeUrl}
              onChange={(e) => setScrapeUrl(e.target.value)}
              style={{ width: "100%" }}
            />
          </label>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <label style={{ flex: 1, minWidth: 140, display: "grid", gap: 4, fontSize: 13 }}>
              国家 / 地区（去重用）
              <Input placeholder="例如：美国" value={scrapeCountry} onChange={(e) => setScrapeCountry(e.target.value)} />
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={scrapeStealth} onChange={(e) => setScrapeStealth(e.target.checked)} />
              隐身模式（JS 渲染 / 反爬站点用）
            </label>
          </div>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            CSS 选择器（每行一个，格式 name=css）
            <textarea
              className="input"
              rows={2}
              value={scrapeSelectors}
              onChange={(e) => setScrapeSelectors(e.target.value)}
              placeholder={"company=.company-name\ncontact=.contact-name"}
            />
          </label>
          {scrapeError && <ErrorState error={new Error(scrapeError)} />}
          {scrapeSynced && (
            <p style={{ margin: 0, fontSize: 13 }}>
              同步完成：新建线索 {scrapeSynced.created} 条，重复 {scrapeSynced.duplicates} 条。
            </p>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <Button magnetic onClick={() => scrapePage(false)} disabled={scrapeBusy}>
              {scrapeBusy ? "抓取中…" : "只抓取预览"}
            </Button>
            <Button variant="subtle" onClick={() => scrapePage(true)} disabled={scrapeBusy}>
              {scrapeBusy ? "同步中…" : "抓取并同步为线索"}
            </Button>
          </div>
          {scrapeResult && (
            <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
              <p style={{ margin: 0 }}>
                <strong>{scrapeResult.title || scrapeResult.url}</strong>
                {scrapeResult.description ? <span style={{ color: "var(--muted)" }}> — {scrapeResult.description}</span> : null}
              </p>
              <p style={{ margin: 0, color: "var(--muted)" }}>
                邮箱：{scrapeResult.emails.join("、") || "—"} · 电话：{scrapeResult.phones.join("、") || "—"} · 用时 {(scrapeResult.durationMs / 1000).toFixed(1)} 秒
              </p>
              {Object.entries(scrapeResult.matches).map(([name, items]) => (
                <div key={name}>
                  <strong>{name}</strong>（{items.length} 条）
                  <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                    {items.slice(0, 5).map((item, i) => (
                      <li key={i}>
                        {item.text}
                        {item.emails[0] ? ` · ${item.emails[0]}` : ""}
                        {item.phones[0] ? ` · ${item.phones[0]}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      </AccordionSection>

      <AccordionSection title="③ 搜客任务（高级）" summary="正式任务后台跑、候选沉淀到搜客清单；超级搜索多轮深挖，数据源目录与日志也在里面">
      <LeadFinderDeep
        providers={providers}
        goal={goal}
        onParsed={(v) => {
          if (v.productKeywords) setProductKeywords(v.productKeywords);
          if (v.countries) setCountries(v.countries);
          if (v.industry) setIndustry(v.industry);
          if (v.customerType) setCustomerType(v.customerType);
          if (v.excludeKeywords) setExcludeKeywords(v.excludeKeywords);
        }}
      />
      </AccordionSection>
      </AccordionGroup>

      {providersQ.loading ? null : providers.length > 0 ? (
        <AccordionGroup label="搜索源按分类">
          <AccordionSection title={`搜索源（${providers.length} 个）`} summary={unready.length > 0 ? `${unready.length} 个未配密钥：${unready.map((p) => p.name).join("、")}` : "需要密钥的搜索源已配置"}>
          {[...new Set(providers.map((p) => p.category || "未分类"))].map((cat) => (
          <AccordionSection key={cat} title={cat} count={`${providers.filter((p) => (p.category || "未分类") === cat).length} 个`}>
          <div style={{ display: "grid", gap: 8 }}>
            {providers.filter((p) => (p.category || "未分类") === cat).map((p) => (
              <div
                key={p.id}
                style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}
              >
                <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <Badge tone={p.ready && p.enabled ? "green" : p.requiresKey ? "amber" : "muted"} dot>
                    {p.name}
                    {p.requiresKey ? (p.ready ? " · 已配置" : " · 未配密钥") : ""}
                  </Badge>
                  {p.category && <span style={{ color: "var(--muted)", fontSize: 12 }}>{p.category}</span>}
                </span>
                <span style={{ display: "flex", gap: 6 }}>
                  <Button variant="subtle" disabled={busyId === p.id} onClick={() => openConfig(p)}>
                    配置密钥
                  </Button>
                  {p.hasApiKey && (
                    <>
                      <Button variant="subtle" disabled={busyId === p.id} onClick={() => testConfig(p)}>
                        测试连接
                      </Button>
                      <Button variant="danger" disabled={busyId === p.id} onClick={() => removeConfig(p)}>
                        删除配置
                      </Button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
          </AccordionSection>
          ))}
          </AccordionSection>
        </AccordionGroup>
      ) : providersQ.error ? (
        <ErrorState error={providersQ.error} onRetry={() => providersQ.refetch()} />
      ) : null}

      {configProvider && (
        <Modal title={`配置搜索源密钥：${configProvider.name}`} onClose={() => setConfigProvider(null)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              搜索源密钥 *
              <Input
                type="password"
                placeholder={configProvider.hasApiKey ? "留空则保留已有密钥" : "粘贴该搜索源的密钥…"}
                value={configApiKey}
                autoComplete="new-password"
                onChange={(e) => setConfigApiKey(e.target.value)}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              自定义基础地址（选填，留空用官方地址）
              <Input
                placeholder="https://…"
                value={configBaseUrl}
                onChange={(e) => setConfigBaseUrl(e.target.value)}
              />
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={configEnabled} onChange={(e) => setConfigEnabled(e.target.checked)} />
              保存后启用该搜索源
            </label>
            {configError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{configError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="subtle" onClick={() => setConfigProvider(null)}>取消</Button>
              <Button onClick={saveConfig} disabled={configBusy}>{configBusy ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
