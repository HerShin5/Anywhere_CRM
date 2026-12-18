/**
 * 搜客分源账展示：每个数据源原始多少、入池多少、因国家/相关性/去重/
 * 已有/截断/无效剔了多少，并列被剔示例原因。让用户看懂哪源漏了
 * 多少、为什么剔，而不是只看到一个总数对不上。
 */
import { Badge } from "./ui";

export interface SourceFilterStat {
  id?: string;
  name?: string;
  count?: number;
  retainedCount?: number;
  deduplicatedCount?: number;
  countryFilteredCount?: number;
  relevanceFilteredCount?: number;
  existingFilteredCount?: number;
  truncatedCount?: number;
  invalidCount?: number;
  skippedReasons?: Array<{ company?: string; reason?: string; category?: string }>;
  status?: string;
  error?: string;
}

const CATEGORY_LABEL: Record<string, string> = {
  country: "国家不符",
  relevance: "不相关",
  excluded: "命中排除词",
  deduplicated: "去重",
  existing: "已有客户/线索",
  truncated: "超上限截断",
  invalid: "无效",
  no_contact: "无合格联系方式",
};

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function sourceStatBreakdownText(stat: SourceFilterStat): string {
  const parts = [
    `原始 ${num(stat.count)} 条`,
    `入池 ${num(stat.retainedCount)} 条`,
  ];
  const filtered: Array<[string, number | undefined]> = [
    ["国家不符", stat.countryFilteredCount],
    ["不相关/排除词", stat.relevanceFilteredCount],
    ["去重", stat.deduplicatedCount],
    ["已有客户/线索", stat.existingFilteredCount],
    ["截断", stat.truncatedCount],
    ["无效/无联系方式", stat.invalidCount],
  ];
  for (const [label, value] of filtered) {
    if (num(value) > 0) parts.push(`${label}剔除 ${num(value)} 条`);
  }
  return parts.join(" · ");
}

export function SourceFilterStatsList({ stats }: { stats: SourceFilterStat[] }) {
  if (!stats.length) return null;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {stats.map((stat, index) => (
        <div key={stat.id || index} style={{ display: "grid", gap: 4 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge
              tone={stat.error ? "rose" : num(stat.retainedCount) > 0 ? "green" : "muted"}
              dot
            >
              {stat.name || stat.id || "数据源"}
            </Badge>
            <span style={{ fontSize: 13 }}>
              {sourceStatBreakdownText(stat)}
              {stat.error ? `（${stat.error}）` : ""}
            </span>
          </div>
          {stat.skippedReasons && stat.skippedReasons.length > 0 && (
            <div style={{ fontSize: 13, color: "var(--muted)", paddingLeft: 8 }}>
              被剔示例：
              {stat.skippedReasons.slice(0, 5).map((item, i) => (
                <span key={i}>
                  {i > 0 ? "；" : ""}
                  {item.company || "未命名候选"}
                  （{CATEGORY_LABEL[item.category || ""] || item.category || "剔除"}
                  {item.reason ? `：${item.reason}` : ""}）
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
