/**
 * 全球航线：Google Maps 商家搜索（按关键词 + 地区）+ 搜索结果列表与地区汇总。
 * 状态来自 GET /api/google-maps/status，搜索走 POST /api/google-maps/search
 *（routes/google-maps.ts；需 Docker 可用，每分钟最多 5 次）。
 * 说明：本页不接外部地图 CDN，只用表格 + 汇总呈现搜索结果。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table, RefreshButton } from "../components/ui";
import { NotEnabledNotice } from "../components/StatusNotice";

interface GmapsStatus {
  ok: boolean;
  dockerAvailable: boolean;
  message: string;
}

interface GmapsBusiness {
  id?: string;
  name?: string;
  title?: string;
  address?: string;
  phone?: string;
  website?: string;
  rating?: number;
  reviewCount?: number;
  reviewsCount?: number;
  latitude?: number;
  longitude?: number;
  [key: string]: unknown;
}

interface GmapsSearchResult {
  ok: boolean;
  businesses: GmapsBusiness[];
  total: number;
  query?: string;
  durationMs?: number;
  message?: string;
}

function businessName(b: GmapsBusiness): string {
  return b.name || b.title || "未命名商家";
}

function businessId(b: GmapsBusiness, i: number): string {
  return b.id || `${businessName(b)}-${b.address || i}`;
}

export function GlobalMap() {
  const [keyword, setKeyword] = useState("");
  const [region, setRegion] = useState("");
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [businesses, setBusinesses] = useState<GmapsBusiness[]>([]);
  const [total, setTotal] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [formError, setFormError] = useState("");
  const statusQ = useQuery("global-map-status", () => apiClient<GmapsStatus>("/api/google-maps/status"));

  const rated = useMemo(() => businesses.filter((b) => typeof b.rating === "number"), [businesses]);
  const avgRating = useMemo(
    () => (rated.length ? (rated.reduce((s, b) => s + (b.rating || 0), 0) / rated.length).toFixed(1) : "—"),
    [rated],
  );
  const withWebsite = useMemo(() => businesses.filter((b) => b.website).length, [businesses]);
  const withPhone = useMemo(() => businesses.filter((b) => b.phone).length, [businesses]);
  const rows = useMemo(
    () => businesses.map((b, i) => ({ ...b, id: businessId(b, i) })),
    [businesses],
  );

  async function search() {
    const q = keyword.trim();
    const r = region.trim();
    if (!q || !r) {
      setFormError("请填写关键词和地区");
      return;
    }
    setSearching(true);
    setFormError("");
    try {
      const data = await apiClient<GmapsSearchResult>("/api/google-maps/search", {
        method: "POST",
        body: JSON.stringify({ query: q, region: r, limit: 20, extractEmail: false, lang: "en" }),
      });
      setBusinesses(data.businesses || []);
      setTotal(data.total ?? (data.businesses || []).length);
      setDurationMs(data.durationMs || 0);
      setSearched(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>地图搜商家</h1>
          <p>在地图数据里按关键词与地区找海外商家（原「全球航线」，不是航线/物流功能）</p>
        </div>
        <RefreshButton label="刷新状态" onRefresh={() => statusQ.refetch()} />
      </div>

      <Card title="搜索服务状态">
        {statusQ.loading ? (
          <Spinner />
        ) : statusQ.error ? (
          <ErrorState error={statusQ.error} onRetry={() => statusQ.refetch()} />
        ) : (
          <p style={{ margin: 0, fontSize: 13 }}>
            <Badge tone={statusQ.data?.dockerAvailable ? "green" : "amber"} dot>
              {statusQ.data?.dockerAvailable ? "搜索服务可用" : "搜索服务未开通"}
            </Badge>{" "}
            <span style={{ color: "var(--muted)" }}>{statusQ.data?.message || ""}</span>
          </p>
        )}
      </Card>

      {formError && <ErrorState error={new Error(formError)} />}

      {((statusQ.data && !statusQ.data.dockerAvailable) || statusQ.error) && (
        <NotEnabledNotice title="地图搜商家未开通。">
          {statusQ.error && !statusQ.data
            ? "搜索服务状态没查到，先按未开通处理，下面的搜索已灰掉；点右上角「刷新状态」重试，服务开通后这里会自动恢复可用。"
            : "服务器上的地图搜索服务还没跑起来，下面的搜索已灰掉；服务开通后这里会自动恢复可用，不用改配置。"}
        </NotEnabledNotice>
      )}

      <Card title="搜索商家">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Input placeholder="关键词，如：auto parts distributor" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} disabled={statusQ.data?.dockerAvailable !== true} />
          <Input placeholder="地区，如：Los Angeles, CA" value={region} onChange={(e) => setRegion(e.target.value)} style={{ width: 240 }} disabled={statusQ.data?.dockerAvailable !== true} />
          <Button magnetic onClick={search} disabled={searching || !keyword.trim() || !region.trim() || statusQ.data?.dockerAvailable !== true}>
            {searching ? "搜索中…" : "搜索"}
          </Button>
        </div>
        <p style={{ color: "var(--muted)", fontSize: 13, marginBottom: 0 }}>
          每分钟最多 5 次搜索；结果不自动进 CRM，如需同步请用“搜索并同步”接口（自动搜客）。
        </p>
      </Card>

      {searched && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
            <Card title="商家总数">
              <p style={{ fontSize: 24, margin: "4px 0" }}>{total}</p>
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                用时 {durationMs ? `${(durationMs / 1000).toFixed(1)} 秒` : "—"}
              </p>
            </Card>
            <Card title="平均评分">
              <p style={{ fontSize: 24, margin: "4px 0" }}>{avgRating}</p>
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>{rated.length} 家有评分</p>
            </Card>
            <Card title="有官网">
              <p style={{ fontSize: 24, margin: "4px 0" }}>{withWebsite}</p>
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>共 {businesses.length} 家</p>
            </Card>
            <Card title="有电话">
              <p style={{ fontSize: 24, margin: "4px 0" }}>{withPhone}</p>
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>共 {businesses.length} 家</p>
            </Card>
          </div>

          <Card title="搜索结果">
            {businesses.length === 0 ? (
              <EmptyState title="没有搜到商家" hint="换个关键词或地区再试一次。" />
            ) : (
              <Table<GmapsBusiness & { id: string }>
                columns={[
                  { key: "name", label: "商家", render: (b) => <span className="cell-primary">{businessName(b)}</span> },
                  { key: "address", label: "地址", render: (b) => b.address || "—" },
                  { key: "phone", label: "电话", render: (b) => b.phone || "—" },
                  { key: "website", label: "网站", render: (b) => b.website || "—" },
                  {
                    key: "rating",
                    label: "评分",
                    render: (b) =>
                      typeof b.rating === "number"
                        ? `${b.rating}（${b.reviewCount ?? b.reviewsCount ?? 0} 条评价）`
                        : "—",
                  },
                ]}
                rows={rows}
              />
            )}
          </Card>
        </>
      )}
    </div>
  );
}
