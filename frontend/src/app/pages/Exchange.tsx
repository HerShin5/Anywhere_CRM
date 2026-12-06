/**
 * 对接中心：与其他系统做消息交换的对接方 + 报文台账。
 * 旧版：frontend/src/modules/exchange.ts
 * 后端：GET/POST /api/exchange/endpoints、PATCH/DELETE /api/exchange/endpoints/:id、
 *       POST /api/exchange/endpoints/:id/send（推送一条测试报文）、
 *       GET /api/exchange/messages（报文台账）。
 * 安全：创建 / 更新时后端校验 URL，拦截内网地址与云元数据（P0-3 修复）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface Endpoint {
  id: string;
  name: string;
  direction: "outbound" | "inbound" | "both";
  baseUrl: string;
  authType: "none" | "bearer" | "header";
  authName?: string;
  onReceive: "log" | "create_lead";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ExchangeMessage {
  id: string;
  endpointId: string;
  endpointName: string;
  direction: "outbound" | "inbound";
  topic: string;
  method: string;
  url: string;
  status: "ok" | "failed" | "received";
  httpStatus: number | null;
  durationMs: number | null;
  errorMessage: string;
  leadId?: string;
  createdAt: string;
}

const DIRECTION_LABEL: Record<string, string> = {
  outbound: "出站",
  inbound: "入站",
  both: "双向",
};

const STATUS_TONE: Record<string, "muted" | "green" | "rose"> = {
  ok: "green",
  received: "green",
  failed: "rose",
};

const STATUS_LABEL: Record<string, string> = {
  ok: "成功",
  received: "已收到",
  failed: "失败",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function Exchange() {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [direction, setDirection] = useState("outbound");
  const [baseUrl, setBaseUrl] = useState("");
  const [authType, setAuthType] = useState("none");
  const [authName, setAuthName] = useState("");
  const [authSecret, setAuthSecret] = useState("");
  const [onReceive, setOnReceive] = useState("log");
  const [description, setDescription] = useState("");
  const [msgDirection, setMsgDirection] = useState("all");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

  const endpointsQ = useQuery("exchange-endpoints", () =>
    apiClient<{ endpoints: Endpoint[] }>("/api/exchange/endpoints"),
  );
  const messagesQ = useQuery("exchange-messages", () =>
    apiClient<{ messages: ExchangeMessage[] }>("/api/exchange/messages?limit=100"),
  );
  const endpoints = endpointsQ.data?.endpoints ?? [];
  const messages = useMemo(() => {
    const list = messagesQ.data?.messages ?? [];
    return list.filter((m) => {
      if (msgDirection !== "all" && m.direction !== msgDirection) return false;
      if (onlyFailed && m.status !== "failed") return false;
      return true;
    });
  }, [messagesQ.data, msgDirection, onlyFailed]);

  async function refresh() {
    invalidateQueries("exchange-endpoints");
    invalidateQueries("exchange-messages");
    await Promise.all([endpointsQ.refetch(), messagesQ.refetch()]);
  }

  async function create() {
    if (!name.trim()) {
      setFormError("请填写对接方名称");
      return;
    }
    if (direction !== "inbound" && !baseUrl.trim()) {
      setFormError("出站 / 双向对接方需要填写基础 URL");
      return;
    }
    setFormError("");
    try {
      await apiClient("/api/exchange/endpoints", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          direction,
          baseUrl: baseUrl.trim(),
          authType,
          authName: authName.trim(),
          authSecret: authSecret.trim(),
          description: description.trim(),
          onReceive,
          enabled: true,
        }),
      });
      setName("");
      setBaseUrl("");
      setAuthName("");
      setAuthSecret("");
      setDescription("");
      setShowForm(false);
      setNotice("对接方已创建。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    }
  }

  async function toggleEnabled(ep: Endpoint) {
    setBusyId(ep.id);
    setFormError("");
    try {
      await apiClient(`/api/exchange/endpoints/${encodeURIComponent(ep.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !ep.enabled }),
      });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(id: string) {
    if (!window.confirm("删除这个对接方？报文台账不受影响。")) return;
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/exchange/endpoints/${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotice("对接方已删除。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function sendTest(ep: Endpoint) {
    setBusyId(ep.id);
    setFormError("");
    setNotice("");
    try {
      const res = await apiClient<{ message: ExchangeMessage }>(
        `/api/exchange/endpoints/${encodeURIComponent(ep.id)}/send`,
        {
          method: "POST",
          body: JSON.stringify({ topic: "ping", method: "POST", payload: { ping: true, from: "service-crm" } }),
        },
      );
      setNotice(
        res.message.status === "ok"
          ? `测试报文已发出，HTTP ${res.message.httpStatus ?? "—"}，耗时 ${res.message.durationMs ?? "—"} ms。`
          : `测试报文发送失败：${res.message.errorMessage || `HTTP ${res.message.httpStatus ?? "—"}`}。`,
      );
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>对接中心</h1>
          <p>
            {endpointsQ.data ? `${endpoints.length} 个对接方` : "加载中"} · 与其他系统交换消息，入站可自动建线索
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => void refresh()}>
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)}>{showForm ? "收起" : "新建对接方"}</Button>
        </div>
      </div>

      {showForm && (
        <Card title="新建对接方">
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ flex: 1, minWidth: 180 }}>
                名称
                <Input
                  placeholder="例如：ERP 订单同步"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  style={{ width: "100%", marginTop: 4 }}
                />
              </label>
              <label style={{ width: 160 }}>
                方向
                <Select value={direction} onChange={(e) => setDirection(e.target.value)} style={{ width: "100%", marginTop: 4 }}>
                  <option value="outbound">出站（我方推送）</option>
                  <option value="inbound">入站（对方推送）</option>
                  <option value="both">双向</option>
                </Select>
              </label>
              <label style={{ width: 200 }}>
                收到报文后
                <Select value={onReceive} onChange={(e) => setOnReceive(e.target.value)} style={{ width: "100%", marginTop: 4 }}>
                  <option value="log">仅记录</option>
                  <option value="create_lead">解析公司名自动建线索</option>
                </Select>
              </label>
            </div>
            <label>
              基础 URL
              <Input
                placeholder="https://对方系统地址/回调路径"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ width: 180 }}>
                鉴权方式
                <Select value={authType} onChange={(e) => setAuthType(e.target.value)} style={{ width: "100%", marginTop: 4 }}>
                  <option value="none">无鉴权</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="header">自定义请求头</option>
                </Select>
              </label>
              {authType === "header" && (
                <label style={{ flex: 1, minWidth: 160 }}>
                  请求头名
                  <Input
                    placeholder="例如：X-Api-Key"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    style={{ width: "100%", marginTop: 4 }}
                  />
                </label>
              )}
              {authType !== "none" && (
                <label style={{ flex: 1, minWidth: 200 }}>
                  密钥（只保存在服务端，不回显）
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder="输入密钥"
                    value={authSecret}
                    onChange={(e) => setAuthSecret(e.target.value)}
                    style={{ width: "100%", marginTop: 4 }}
                  />
                </label>
              )}
            </div>
            <label>
              说明
              <Input
                placeholder="这个对接方是干什么的…"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                style={{ width: "100%", marginTop: 4 }}
              />
            </label>
            <p style={{ margin: 0, color: "var(--hatch-widget-muted)" }}>
              出于安全考虑，URL 只允许公网地址，内网地址与云元数据地址会被拒绝。
            </p>
            {formError && <ErrorState error={new Error(formError)} />}
            <div>
              <Button onClick={() => void create()} disabled={!name.trim()}>
                保存对接方
              </Button>
            </div>
          </div>
        </Card>
      )}

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && !showForm && <ErrorState error={new Error(formError)} />}

      <Card title="对接方">
        {endpointsQ.loading ? (
          <Spinner />
        ) : endpointsQ.error ? (
          <ErrorState error={endpointsQ.error} onRetry={() => endpointsQ.refetch()} />
        ) : endpoints.length === 0 ? (
          <EmptyState title="没有对接方" hint="点右上角“新建对接方”，把 CRM 和其他系统连起来。" />
        ) : (
          <Table<Endpoint>
            columns={[
              { key: "name", label: "名称", render: (e) => <span className="cell-primary">{e.name}</span> },
              { key: "direction", label: "方向", render: (e) => DIRECTION_LABEL[e.direction] || e.direction },
              { key: "baseUrl", label: "基础 URL", render: (e) => e.baseUrl || "—（仅入站）" },
              {
                key: "authType",
                label: "鉴权",
                render: (e) => (e.authType === "bearer" ? "Bearer" : e.authType === "header" ? `请求头${e.authName ? `（${e.authName}）` : ""}` : "无"),
              },
              {
                key: "onReceive",
                label: "收到后处理",
                render: (e) => (e.onReceive === "create_lead" ? "自动建线索" : "仅记录"),
              },
              {
                key: "enabled",
                label: "状态",
                render: (e) => <Badge tone={e.enabled ? "green" : "muted"}>{e.enabled ? "启用" : "停用"}</Badge>,
              },
              {
                key: "action",
                label: "操作",
                render: (e) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" disabled={busyId === e.id || !e.enabled} onClick={() => void sendTest(e)}>
                      发测试报文
                    </Button>
                    <Button variant="subtle" disabled={busyId === e.id} onClick={() => void toggleEnabled(e)}>
                      {e.enabled ? "停用" : "启用"}
                    </Button>
                    <Button variant="danger" disabled={busyId === e.id} onClick={() => void remove(e.id)}>
                      删除
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={endpoints}
          />
        )}
      </Card>

      <Card title={`报文台账（最近 ${messages.length} 条）`}>
        <div className="toolbar" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <Select value={msgDirection} onChange={(e) => setMsgDirection(e.target.value)} style={{ width: 140 }}>
            <option value="all">全部方向</option>
            <option value="outbound">出站</option>
            <option value="inbound">入站</option>
          </Select>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} />
            只看失败
          </label>
        </div>
        {messagesQ.loading ? (
          <Spinner />
        ) : messagesQ.error ? (
          <ErrorState error={messagesQ.error} onRetry={() => messagesQ.refetch()} />
        ) : messages.length === 0 ? (
          <EmptyState title="没有报文记录" hint="对接方收发报文后会在这里留痕。" />
        ) : (
          <Table<ExchangeMessage>
            columns={[
              { key: "endpointName", label: "对接方", render: (m) => <span className="cell-primary">{m.endpointName}</span> },
              { key: "direction", label: "方向", render: (m) => DIRECTION_LABEL[m.direction] || m.direction },
              { key: "topic", label: "主题", render: (m) => `${m.method} · ${m.topic}` },
              {
                key: "status",
                label: "结果",
                render: (m) => (
                  <Badge tone={STATUS_TONE[m.status] || "muted"}>
                    {STATUS_LABEL[m.status] || m.status}
                    {m.httpStatus ? `（${m.httpStatus}）` : ""}
                  </Badge>
                ),
              },
              { key: "durationMs", label: "耗时", render: (m) => (m.durationMs == null ? "—" : `${m.durationMs} ms`) },
              {
                key: "errorMessage",
                label: "错误 / 线索",
                render: (m) => m.errorMessage || (m.leadId ? `已建线索 ${m.leadId}` : "—"),
              },
              { key: "createdAt", label: "时间", render: (m) => fmt(m.createdAt) },
            ]}
            rows={messages}
          />
        )}
      </Card>
    </div>
  );
}
