/**
 * 表单线索：Facebook Lead Ads 表单提交后经 webhook 落库的线索。
 * 旧版：frontend/src/modules/lead-ads.ts
 * 后端：GET /api/lead-ads/leads（表单线索列表）、GET/POST /api/lead-ads/settings
 *       （接入开关、归属账号、更换入站口令）、POST /api/leads/:id/convert（转为客户）、
 *       PATCH /api/leads/:id（标为无效）、DELETE /api/leads/:id（移入垃圾箱）。
 * 注意：webhook 入站口令只显示后四位，更换后新口令只显示一次。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ListEmptyState, ErrorState, Input, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { NotEnabledNotice } from "../components/StatusNotice";
import { maskTokenTail, statusLabel } from "../labels";
import { AccordionSection } from "../components/Accordion";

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
  owners?: { id: string; name: string; email: string }[];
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
  const [newToken, setNewToken] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);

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
  const canManageSettings = settings?.settings.canReveal ?? false;

  async function refreshSettings() {
    invalidateQueries("lead-ads-settings");
    await settingsQ.refetch();
  }

  async function saveSettings(patch: { enabled?: boolean; ownerId?: string; rotateToken?: boolean }) {
    if (!settings) return;
    setSavingSettings(true);
    setNotice("");
    setFormError("");
    try {
      const res = await apiClient<{ settings: { enabled: boolean; ownerId: string; token: string } }>(
        "/api/lead-ads/settings",
        {
          method: "POST",
          body: JSON.stringify({
            enabled: patch.enabled ?? settings.settings.enabled,
            ownerId: patch.ownerId ?? settings.settings.ownerId,
            rotateToken: patch.rotateToken ?? false,
          }),
        },
      );
      if (patch.rotateToken) {
        setNewToken(res.settings.token);
        setNotice("入站口令已更换，旧口令立即失效，请同步更新广告表单 / Make 那边的配置。");
      } else {
        setNotice("表单接入配置已保存。");
      }
      await refreshSettings();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存配置失败");
    } finally {
      setSavingSettings(false);
    }
  }

  async function rotateToken() {
    if (!await confirmDialog("更换入站口令？旧口令会立即失效，需要同步更新广告表单 / Make 那边的配置，否则新提交收不到。")) return;
    await saveSettings({ rotateToken: true });
  }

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

  async function markInvalid(l: FormLead) {
    if (!await confirmDialog(`把「${l.company || l.contact || l.id}」标为无效吗？之后仍可在客户/线索里找回处理。`)) return;
    setBusyId(l.id);
    setNotice("");
    setFormError("");
    try {
      await apiClient(`/api/leads/${encodeURIComponent(l.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "invalid" }),
      });
      setNotice("已标为无效。");
      invalidateQueries("lead-ads-leads");
      await q.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "标记失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(l: FormLead) {
    if (!await confirmDialog(`确定删除表单线索「${l.company || l.contact || l.id}」吗？将移入垃圾箱，30 天后彻底清除。`, { danger: true })) return;
    setBusyId(l.id);
    setNotice("");
    setFormError("");
    try {
      await apiClient(`/api/leads/${encodeURIComponent(l.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ reason: "表单线索无效" }),
      });
      setNotice("已移入垃圾箱。");
      invalidateQueries("lead-ads-leads");
      await q.refetch();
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
          <h1>表单线索</h1>
          <p>
            {q.data ? `${rows.length} 条表单线索` : "加载中"}
            {settings ? ` · 今日新增 ${settings.stats.today} 条 · 累计 ${settings.stats.total} 条` : ""} · 来自广告表单的询盘
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await q.refetch(); }} />
        </div>
      </div>

      {settings && !settings.settings.enabled && (
        <NotEnabledNotice title="表单线索接入未开通（已停用）。">
          广告表单的新询盘现在不会进 CRM；确认广告那边配置好回调地址和口令后，再在下面启用接入。
        </NotEnabledNotice>
      )}

      {settings && (
        <AccordionSection title="表单接入" summary="入站口令与接入设置，列表优先" hideCardHead><Card title="表单接入">
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge tone={settings.settings.enabled ? "green" : "rose"} dot>
              {settings.settings.enabled ? "接入已启用" : "接入已停用"}
            </Badge>
            <span style={{ color: "var(--muted)" }}>
              Webhook：{settings.webhook.publicUrl || settings.webhook.path}
            </span>
            <span style={{ color: "var(--muted)" }}>
              最近收到：{fmt(settings.stats.lastReceivedAt)}
            </span>
            <span style={{ color: "var(--muted)" }}>
              入站口令：{maskTokenTail(settings.settings.tokenMasked)}
            </span>
          </div>
          {canManageSettings && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 12 }}>
              <Button
                variant="subtle"
                disabled={savingSettings}
                onClick={() => saveSettings({ enabled: !settings.settings.enabled })}
              >
                {settings.settings.enabled ? "停用接入" : "启用接入"}
              </Button>
              <Button variant="subtle" disabled={savingSettings} onClick={rotateToken}>
                更换入站口令
              </Button>
              {settings.owners && settings.owners.length > 0 && (
                <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                  归属账号
                  <Select
                    value={settings.settings.ownerId}
                    disabled={savingSettings}
                    onChange={(e) => saveSettings({ ownerId: e.target.value })}
                    style={{ width: 200 }}
                  >
                    <option value="">未指定</option>
                    {settings.owners.map((o) => (
                      <option key={o.id} value={o.id}>{o.name}</option>
                    ))}
                  </Select>
                </label>
              )}
            </div>
          )}
          <p style={{ margin: "8px 0 0", color: "var(--muted)" }}>
            接入开关与口令更换在本页操作；口令尾号也不显示，更换后新口令只显示一次。
          </p>
        </Card></AccordionSection>
      )}
      {newToken && (
        <Card title="新入站口令（只显示一次）">
          <p style={{ margin: "0 0 8px", color: "var(--muted)" }}>
            请立即复制并同步更新广告表单 / Make 那边的配置，关闭后无法再次查看。
          </p>
          <code style={{ wordBreak: "break-all", fontSize: 13 }}>{newToken}</code>
          <div style={{ marginTop: 12 }}>
            <Button variant="subtle" onClick={() => setNewToken("")}>
              我已保存，关闭
            </Button>
          </div>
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
          style={{ width: "min(520px, 100%)", flex: "1 1 360px" }}
        />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <ListEmptyState noun="表单线索" keyword={keyword} onClear={() => setKeyword("")} title="暂无表单线索" hint="表单接入开通后，广告表单有新提交会自动出现在这里；接入方式在本页「表单接入」区。" />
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
                      <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>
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
                    {l.phone ? <span style={{ display: "block", color: "var(--muted)" }}>{l.phone}</span> : null}
                  </span>
                ),
              },
              { key: "country", label: "国家", render: (l) => l.country || "—" },
              { key: "sourceCampaign", label: "广告系列", render: (l) => l.sourceCampaign || "—" },
              {
                key: "status",
                label: "状态",
                render: (l) => (
                  <Badge tone={l.status === "converted" ? "green" : l.status === "invalid" ? "rose" : "muted"} dot>
                    {STATUS_LABEL[l.status || ""] || statusLabel(l.status || l.stage, "新线索")}
                  </Badge>
                ),
              },
              { key: "createdAt", label: "提交时间", render: (l) => fmt(l.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (l) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button magnetic
                      disabled={busyId === l.id || l.status === "converted"}
                      onClick={() => convert(l.id)}
                    >
                      {l.status === "converted" ? "已转化" : "转为客户"}
                    </Button>
                    {l.status !== "converted" && l.status !== "invalid" && (
                      <Button variant="subtle" disabled={busyId === l.id} onClick={() => markInvalid(l)}>
                        标为无效
                      </Button>
                    )}
                    <Button variant="danger" disabled={busyId === l.id} onClick={() => remove(l)}>
                      删除
                    </Button>
                  </span>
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
