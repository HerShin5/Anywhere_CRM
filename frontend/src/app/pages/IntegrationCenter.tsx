/**
 * 集成中心：各外部集成的连接状态一览 + MCP / REST API 密钥管理。
 * 旧版：frontend/src/modules/navigation.ts（导航里的集成入口）
 * 后端：GET /api/mcp/keys、POST /api/mcp/keys、DELETE /api/mcp/keys/:id、
 *       GET /api/lead-ads/settings（表单线索接入）、
 *       GET /api/exchange/endpoints（对接中心）、
 *       GET /api/wecom-command/endpoints（企业微信指令回调）、
 *       GET /api/health（服务健康）。
 * 缺口：飞书与 n8n 没有对应的后端集成接口（飞书只在日报里做 webhook 推送，
 * n8n 走 REST API 密钥直接调接口），本页如实标为“未接入 / 走 API 密钥”。
 */
import { useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Spinner, Table, RefreshButton } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";
import { IntegrationDeep } from "./deep/IntegrationDeep";
import { AccordionSection } from "../components/Accordion";

interface McpKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string | null;
}

interface IntegrationRow {
  id: string;
  name: string;
  desc: string;
  status: "connected" | "partial" | "not_connected";
  statusText: string;
  link?: string;
  linkLabel?: string;
}

const SCOPE_LABEL: Record<string, string> = {
  "crm:read": "读数据",
  "crm:write": "写数据",
  "mail:send": "发邮件",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function IntegrationCenter() {
  const [showForm, setShowForm] = useState(false);
  const [keyName, setKeyName] = useState("");
  // 默认只读：写数据/发邮件必须手动勾，不能建完才发现给了写权限。
  const [scopes, setScopes] = useState<string[]>(["crm:read"]);
  const [newPlaintext, setNewPlaintext] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

  const mcpQ = useQuery("mcp-keys", () => apiClient<{ ok: boolean; keys: McpKey[] }>("/api/mcp/keys"));
  const leadAdsQ = useQuery("integration-lead-ads", () =>
    apiClient<{ settings: { enabled: boolean }; stats: { total: number } }>("/api/lead-ads/settings"),
  );
  const exchangeQ = useQuery("integration-exchange", () =>
    apiClient<{ endpoints: { id: string; enabled: boolean }[] }>("/api/exchange/endpoints"),
  );
  const wecomQ = useQuery("integration-wecom", () =>
    apiClient<{ endpoints: { id: string; status: string }[] }>("/api/wecom-command/endpoints"),
  );
  const healthQ = useQuery("integration-health", () =>
    apiClient<{ ok: boolean; store: string }>("/api/health"),
  );

  const keys = mcpQ.data?.keys ?? [];
  const activeKeys = keys.filter((k) => !k.revokedAt);
  const exchangeEndpoints = exchangeQ.data?.endpoints ?? [];
  const wecomEndpoints = wecomQ.data?.endpoints ?? [];
  const leadAdsEnabled = leadAdsQ.data?.settings.enabled;

  const rows: IntegrationRow[] = [
    {
      id: "mcp",
      name: "MCP / Claude Code / Codex",
      desc: "同一枚 gj_mcp_ 密钥：AI 编程助手通过 MCP 协议读写 CRM（搜客户、建线索、发邮件等 10 个工具）。",
      status: activeKeys.length > 0 ? "connected" : "not_connected",
      statusText: activeKeys.length > 0 ? `已连接（${activeKeys.length} 枚有效密钥）` : "无有效密钥",
    },
    {
      id: "rest",
      name: "REST API（n8n 等）",
      desc: "n8n 直接调 REST API 读写数据，用同一枚 gj_mcp_ 密钥做 Bearer 认证，读要 crm:read、写要 crm:write。",
      status: activeKeys.length > 0 ? "connected" : "not_connected",
      statusText: activeKeys.length > 0 ? "可用（用下方有效密钥）" : "无有效密钥",
      link: "#/settings",
      linkLabel: "去设置页看 n8n 示例",
    },
    {
      id: "lead-ads",
      name: "Facebook 表单线索",
      desc: "广告表单提交经 webhook 落库为线索，见「表单线索」页。",
      status: leadAdsEnabled === undefined ? "not_connected" : leadAdsEnabled ? "connected" : "partial",
      statusText:
        leadAdsQ.error ? "无权查看"
        : leadAdsEnabled === undefined ? "状态未知"
        : leadAdsEnabled ? `已启用（累计 ${leadAdsQ.data?.stats.total ?? 0} 条）` : "已停用",
      link: "#/lead-ads",
      linkLabel: "去表单线索",
    },
    {
      id: "exchange",
      name: "对接中心（Exchange）",
      desc: "与其他系统交换消息，入站报文可自动建线索。",
      status: exchangeEndpoints.length > 0 ? "connected" : "not_connected",
      statusText:
        exchangeEndpoints.length > 0
          ? `已连接（${exchangeEndpoints.length} 个对接方，${exchangeEndpoints.filter((e) => e.enabled).length} 个启用）`
          : "未建对接方",
      link: "#/exchange",
      linkLabel: "去对接中心",
    },
    {
      id: "wecom",
      name: "企业微信指令回调",
      desc: "企业微信里发指令操作 CRM 的回调通道，仅团队管理员可配置。",
      status: wecomEndpoints.length > 0 ? "connected" : "not_connected",
      statusText: wecomQ.error ? "无权查看" : wecomEndpoints.length > 0 ? `已配置 ${wecomEndpoints.length} 个回调` : "未配置",
    },
    {
      id: "whatsapp",
      name: "WhatsApp",
      desc: "WhatsApp 插件：扫码登录、收发消息、商业上线检查。",
      status: "partial",
      statusText: "见 WhatsApp 页（插件内嵌）",
      link: "#/whatsapp-plugin-embedded",
      linkLabel: "去 WhatsApp",
    },
    {
      id: "feishu",
      name: "飞书",
      desc: "日报自动汇总可推飞书 webhook；没有统一的飞书集成接口，按需在日报里配置。",
      status: "not_connected",
      statusText: "未接入（日报 webhook 另行配置）",
    },
    {
      id: "n8n",
      name: "n8n 工作流",
      desc: "没有专用 n8n 集成接口；n8n 用上方 REST API 密钥直接调 CRM 接口。",
      status: activeKeys.length > 0 ? "partial" : "not_connected",
      statusText: activeKeys.length > 0 ? "走 REST API 密钥" : "无有效密钥",
    },
  ];

  function toggleScope(s: string) {
    setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }

  async function createKey() {
    if (!keyName.trim()) {
      setFormError("请填写密钥名称");
      return;
    }
    if (!scopes.length) {
      setFormError("至少选一个权限范围");
      return;
    }
    setFormError("");
    setNotice("");
    try {
      const res = await apiClient<{ ok: boolean; key: McpKey; plaintext: string; warning: string }>(
        "/api/mcp/keys",
        {
          method: "POST",
          body: JSON.stringify({ name: keyName.trim(), scopes }),
        },
      );
      setNewPlaintext(res.plaintext);
      setKeyName("");
      setScopes(["crm:read"]); // 创建后重置回只读，下一枚不能沿用上一枚的写/发邮件勾选
      setShowForm(false);
      setNotice(res.warning || "密钥已创建，明文只显示一次，请立即保存。");
      invalidateQueries("mcp-keys");
      await mcpQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "创建失败");
    }
  }

  async function revoke(k: McpKey) {
    if (k.revokedAt) return;
    if (!await confirmDialog(`吊销密钥「${k.name}」（${k.keyPrefix}…）？正在用它的集成会立即断开，吊销后不能恢复。`, { danger: true, confirmLabel: "吊销密钥" })) return;
    const id = k.id;
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/mcp/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotice("密钥已吊销。");
      invalidateQueries("mcp-keys");
      await mcpQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "吊销失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>集成中心</h1>
          <p>
            各外部集成的连接状态一览
            {healthQ.data ? ` · 服务状态：${healthQ.data.ok ? "正常" : "异常"}（${healthQ.data.store}）` : ""}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await healthQ.refetch(); }} />
          <Button magnetic onClick={() => { setFormError(""); setScopes(["crm:read"]); setShowForm(true); }}>新建 API 密钥</Button>
        </div>
      </div>

      {newPlaintext && (
        <Card title="新密钥（只显示一次）">
          <p style={{ margin: "0 0 8px", color: "var(--muted)" }}>
            请立即复制保存，关闭后无法再次查看；丢失只能重新创建。
          </p>
          <code style={{ wordBreak: "break-all", fontSize: 13 }}>{newPlaintext}</code>
          <div style={{ marginTop: 12 }}>
            <Button variant="subtle" onClick={() => setNewPlaintext("")}>
              我已保存，关闭
            </Button>
          </div>
        </Card>
      )}

      {showForm && (
        <Modal title="新建 MCP / REST API 密钥" onClose={() => { setShowForm(false); setFormError(""); setScopes(["crm:read"]); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              密钥名称 *
              <Input
                placeholder="例如：n8n 获客流、Claude Code"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </label>
            <div style={{ fontSize: 13 }}>
              <div style={{ marginBottom: 6 }}>权限范围（默认只读，写数据/发邮件需手动勾选）</div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {Object.entries(SCOPE_LABEL).map(([s, label]) => (
                  <label key={s} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} />
                    {label}（{s}）
                  </label>
                ))}
              </div>
            </div>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
              同一枚密钥两种用法：MCP 协议供 Claude Code / Codex 调用；REST API 供 n8n 以 Bearer 认证调用。
              发邮件（mail:send）是独立权限，每天每密钥最多 50 封。
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={() => { setShowForm(false); setFormError(""); setScopes(["crm:read"]); }}>取消</Button>
              <Button magnetic onClick={() => void createKey()} disabled={!keyName.trim()}>
                创建密钥
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && !showForm && <ErrorState error={new Error(formError)} />}

      <PageRelationNotice links={[{ label: "对接中心", path: "/exchange" }, { label: "小工具", path: "/tools" }]}>
        本页看各外部集成连没连上、管接口密钥；和外部系统互发消息的对接方去「对接中心」
        （侧边栏只留本页入口）；翻译/汇率等日常小功能去「小工具」，不在这里配。
      </PageRelationNotice>
      <Card title="集成一览">
        <Table<IntegrationRow>
          columns={[
            {
              key: "name",
              label: "集成",
              render: (r) => (
                <span className="cell-primary">
                  {r.name}
                  <span style={{ display: "block", fontWeight: 400, color: "var(--muted)" }}>{r.desc}</span>
                </span>
              ),
            },
            {
              key: "status",
              label: "状态",
              render: (r) => (
                <Badge tone={r.status === "connected" ? "green" : r.status === "partial" ? "amber" : "muted"} dot>
                  {r.statusText}
                </Badge>
              ),
            },
            {
              key: "link",
              label: "操作",
              render: (r) =>
                r.link ? (
                  <a href={r.link} style={{ textDecoration: "none" }}>
                    {r.linkLabel || "前往"}
                  </a>
                ) : (
                  "—"
                ),
            },
          ]}
          rows={rows}
        />
      </Card>

      <Card title={`API 密钥（有效 ${activeKeys.length} 枚 · 共 ${keys.length} 枚）`}>
        {mcpQ.loading ? (
          <Spinner />
        ) : mcpQ.error ? (
          <ErrorState error={mcpQ.error} onRetry={() => mcpQ.refetch()} />
        ) : keys.length === 0 ? (
          <EmptyState title="没有 API 密钥" hint="点右上角“新建 API 密钥”，给 MCP 或 n8n 创建一枚。" />
        ) : (
          <Table<McpKey>
            columns={[
              { key: "name", label: "名称", render: (k) => <span className="cell-primary">{k.name}</span> },
              { key: "keyPrefix", label: "前缀", render: (k) => <code>{k.keyPrefix}…</code> },
              {
                key: "scopes",
                label: "权限",
                render: (k) => (
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {k.scopes.map((s) => (
                      <span key={s} className="chip">
                        {SCOPE_LABEL[s] || s}
                      </span>
                    ))}
                  </span>
                ),
              },
              { key: "createdAt", label: "创建时间", render: (k) => fmt(k.createdAt) },
              { key: "status", label: "状态", render: (k) => k.revokedAt ? <Badge tone="muted">已吊销 {fmt(k.revokedAt)}</Badge> : <Badge tone="green" dot>有效</Badge> },
              {
                key: "action",
                label: "操作",
                render: (k) => (
                  <Button variant="danger" disabled={busyId === k.id || !!k.revokedAt} onClick={() => void revoke(k)}>
                    {k.revokedAt ? "已吊销" : busyId === k.id ? "吊销中…" : "吊销"}
                  </Button>
                ),
              },
            ]}
            rows={keys}
          />
        )}
        <p style={{ margin: "12px 0 0", color: "var(--muted)" }}>
          密钥明文只在创建时返回一次，库里只存哈希；设置页另有 n8n 调用示例。
          <a href="#/settings" style={{ marginLeft: 8 }}>
            去设置页
          </a>
        </p>
      </Card>

      <AccordionSection title="连接器与外部账号（高级）" summary="授权、工具审批、Google/Microsoft、本地运行器" hideCardHead><IntegrationDeep /></AccordionSection>
    </div>
  );
}
