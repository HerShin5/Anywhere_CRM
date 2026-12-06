/**
 * 文件中心：分类统计 + 最近动态。文件本身的上传/下载走旧版界面，本页先做总览。
 */
import { api } from "../api";
import { useQuery } from "../store";
import { Card, EmptyState, ErrorState, Spinner, StatCard } from "../components/ui";

export function Files() {
  const q = useQuery("file-center-stats", () => api.fileCenter.stats());
  const stats = q.data ?? {};
  const byCategory = (stats.byCategory ?? []) as { category: string; count: number }[];
  const totalFiles = typeof stats.totalFiles === "number" ? stats.totalFiles : byCategory.reduce((s, c) => s + c.count, 0);
  const totalSizeMB =
    typeof stats.totalSize === "number" ? (stats.totalSize / 1024 / 1024).toFixed(1) : "—";

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>文件中心</h1>
          <p>合同、报价单、产品资料都沉淀在这里</p>
        </div>
      </div>

      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <div className="stats-row" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            <StatCard label="文件总数" value={String(totalFiles)} sub="全团队" />
            <StatCard label="占用空间" value={`${totalSizeMB} MB`} sub="全部文件合计" />
            <StatCard label="分类数" value={String(byCategory.length)} sub="合同 / 报价单 / 产品资料…" />
          </div>

          <Card title="按分类统计">
            {byCategory.length === 0 ? (
              <EmptyState title="暂无文件" hint="上传合同、报价单或产品资料后，这里会按分类统计。" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {byCategory.map((c) => (
                  <div
                    key={c.category}
                    style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line-soft)" }}
                  >
                    <span style={{ color: "var(--ink)" }}>{c.category}</span>
                    <span className="num" style={{ color: "var(--muted)", fontSize: 12 }}>
                      {c.count} 个
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
