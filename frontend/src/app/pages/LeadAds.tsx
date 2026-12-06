/**
 * 表单线索：Facebook Lead Ads 表单提交后经 webhook 落库的线索。
 * 旧版：frontend/src/modules/lead-ads.ts
 * 后端：GET /api/lead-ads/leads（表单线索列表）、GET /api/lead-ads/settings
 *       （接入开关、webhook 地址、统计）、POST /api/leads/:id/convert（转为客户）。
 * 注意：webhook 入站口令只在设置页由管理员查看 / 更换，本页不展示明文。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";

interface FormLead {
  id: string;
  company: string;
  contact?: string;
  email?: string;
  phone?: string;
  country: string;
  stage?: string;
  status?: string;
  sourceCampaign?: string;
  externalId?: string;
  inquiryContent?: string;
  createdAt: string;
}

interface LeadAdsSettings {
  settings: { enabled: boolean; ownerId: string; tokenMasked: string; canReveal: boolean };
  webhook: { path: string; publicUrl: string; localUrl: string };
  stats: { today: number; total: number; lastReceivedAt: string };
}

const STATUS_LABEL: Record<string, string> = {
  new: "新线索",
  following: "跟进中",
  converted: "已转化",
  invalid: "无效",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function LeadAds() {
  const [keyword, setKeyword] = useState("");
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");

  const q = useQuery("lead-ads-leads", () =>
    apiClient<{ leads: FormLead[] }>("/api/lead-ads/leads"),
  );
  const settingsQ = useQuery("lead-ads-settings", () =>
    apiClient<LeadAdsSettings>("/api/lead-ads/settings"),
  );

  const rows = useMemo(() => {
    const list = q.data?.leads ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((l) =>
      [l.company, l.contact, l.email, l.phone, l.country, l.sourceCampaign, l.inquiryContent]
        .some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  const settings = settingsQ.data;

  async function convert(id: string) {
    setBusyId(id);
    setNotice("");
    setFormError("");
    try {
      await apiClient(`/api/leads/${encodeURIComponent(id)}/convert`, {
        method: "POST",
        body: JSON.stringify({ customerMode: "create", createDeal: false }),
      });
      setNotice("已转为客户，可在「客户」页查看。");
      invalidateQueries("lead-ads-leads");
      await q.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "转化失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>表单线索</h1>
          <p>
            {q.data ? `${rows.length} 条表单线索` : "加载中"}
            {settings ? ` · 今日新增 ${settings.stats.today} 条 · 累计 ${settings.stats.total} 条` : ""} · 来自广告表单的询盘
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => q.refetch()}>
            刷新
          </Button>
        </div>
      </div>

      {settings && (
        <Card title="表单接入">
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge tone={settings.settings.enabled ? "green" : "rose"}>
              {settings.settings.enabled ? "接入已启用" : "接入已停用"}
            </Badge>
            <span style={{ color: "var(--hatch-widget-muted)" }}>
              Webhook：{settings.webhook.publicUrl || settings.webhook.path}
            </span>
            <span style={{ color: "var(--hatch-widget-muted)" }}>
              最近收到：{fmt(settings.stats.lastReceivedAt)}
            </span>
            <span style={{ color: "var(--hatch-widget-muted)" }}>
              入站口令：{settings.settings.tokenMasked || "未设置"}
            </span>
          </div>
          <p style={{ margin: "8px 0 0", color: "var(--hatch-widget-muted)" }}>
            接入开关与口令更换在旧版表单线索设置中操作；本页只读展示，口令只显示后四位。
          </p>
        </Card>
      )}
      {settingsQ.error && <ErrorState error={settingsQ.error} onRetry={() => settingsQ.refetch()} />}

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <div className="toolbar">
        <Input
          placeholder="搜索公司、联系人、邮箱、电话、广告系列…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 320 }}
        />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有表单线索" hint="广告表单有新提交后会自动出现在这里。" />
        ) : (
          <Table<FormLead>
            columns={[
              {
                key: "company",
                label: "公司",
                render: (l) => (
                  <span className="cell-primary">
                    {l.company}
                    {l.inquiryContent ? (
                      <span style={{ display: "block", fontWeight: 400, color: "var(--hatch-widget-muted)" }}>
                        {l.inquiryContent.length > 60 ? `${l.inquiryContent.slice(0, 60)}…` : l.inquiryContent}
                      </span>
                    ) : null}
                  </span>
                ),
              },
              { key: "contact", label: "联系人", render: (l) => l.contact || "—" },
              {
                key: "email",
                label: "邮箱 / 电话",
                render: (l) => (
                  <span>
                    {l.email || "—"}
                    {l.phone ? <span style={{ display: "block", color: "var(--hatch-widget-muted)" }}>{l.phone}</span> : null}
                  </span>
                ),
              },
              { key: "country", label: "国家", render: (l) => l.country || "—" },
              { key: "sourceCampaign", label: "广告系列", render: (l) => l.sourceCampaign || "—" },
              {
                key: "status",
                label: "状态",
                render: (l) => (
                  <Badge tone={l.status === "converted" ? "green" : l.status === "invalid" ? "rose" : "muted"}>
                    {STATUS_LABEL[l.status || ""] || l.status || l.stage || "新线索"}
                  </Badge>
                ),
              },
              { key: "createdAt", label: "提交时间", render: (l) => fmt(l.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (l) => (
                  <Button
                    disabled={busyId === l.id || l.status === "converted"}
                    onClick={() => convert(l.id)}
                  >
                    {l.status === "converted" ? "已转化" : "转为客户"}
                  </Button>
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
