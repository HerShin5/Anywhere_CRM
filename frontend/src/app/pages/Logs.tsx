/**
 * 系统日志：操作日志列表，支持级别 / 分类筛选与关键词搜索。
 * 数据来自 GET /api/tools/logs（routes/tools.ts），筛选参数走服务端。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

type LogLevel = "info" | "success" | "warning" | "error";
type LogCategory = "auth" | "product" | "shipment" | "system";

interface LogEntry {
  id: string;
  level: LogLevel;
  category: LogCategory;
  action: string;
  message: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  ownerId: string;
  teamId: string;
}

const LEVEL_LABEL: Record<LogLevel, string> = { info: "信息", success: "成功", warning: "警告", error: "错误" };
const LEVEL_TONE: Record<LogLevel, "muted" | "green" | "amber" | "rose"> = {
  info: "muted",
  success: "green",
  warning: "amber",
  error: "rose",
};
const CATEGORY_LABEL: Record<LogCategory, string> = { auth: "认证", product: "产品", shipment: "发货", system: "系统" };

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function Logs() {
  const [level, setLevel] = useState("");
  const [category, setCategory] = useState("");
  const [keyword, setKeyword] = useState("");
  const [appliedKeyword, setAppliedKeyword] = useState("");
  const params = useMemo(() => {
    const sp = new URLSearchParams();
    if (level) sp.set("level", level);
    if (category) sp.set("category", category);
    if (appliedKeyword.trim()) sp.set("keyword", appliedKeyword.trim());
    sp.set("limit", "200");
    return sp.toString();
  }, [level, category, appliedKeyword]);
  const q = useQuery(`logs-${params}`, () => apiClient<{ logs: LogEntry[] }>(`/api/tools/logs?${params}`));
  const rows = q.data?.logs ?? [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>系统日志</h1>
          <p>{q.data ? `${rows.length} 条日志` : "加载中"} · 按级别、分类筛选操作记录</p>
        </div>
        <Button variant="subtle" onClick={() => q.refetch()}>
          刷新
        </Button>
      </div>

      <div className="toolbar" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Select value={level} onChange={(e) => setLevel(e.target.value)} style={{ width: 140 }}>
          <option value="">全部级别</option>
          {(Object.keys(LEVEL_LABEL) as LogLevel[]).map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}
            </option>
          ))}
        </Select>
        <Select value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: 140 }}>
          <option value="">全部分类</option>
          {(Object.keys(CATEGORY_LABEL) as LogCategory[]).map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </Select>
        <Input
          placeholder="搜索日志内容、操作人、动作…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") setAppliedKeyword(keyword);
          }}
          style={{ width: 280 }}
        />
        <Button variant="subtle" onClick={() => setAppliedKeyword(keyword)}>
          搜索
        </Button>
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有符合条件的日志" hint="换个筛选条件试试，或稍后再来查看。" />
        ) : (
          <Table<LogEntry>
            columns={[
              { key: "level", label: "级别", render: (l) => <Badge tone={LEVEL_TONE[l.level]} dot>{LEVEL_LABEL[l.level] || l.level}</Badge> },
              { key: "category", label: "分类", render: (l) => CATEGORY_LABEL[l.category] || l.category },
              { key: "action", label: "动作", render: (l) => l.action || "—" },
              {
                key: "message",
                label: "内容",
                render: (l) => {
                  const t = (l.message || "").trim();
                  return t.length > 80 ? `${t.slice(0, 80)}…` : t || "—";
                },
              },
              { key: "actorName", label: "操作人", render: (l) => l.actorName || "—" },
              { key: "createdAt", label: "时间", render: (l) => fmt(l.createdAt) },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}
