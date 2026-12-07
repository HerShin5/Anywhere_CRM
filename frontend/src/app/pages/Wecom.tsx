/**
 * 企业微信：企微会话摘要列表（归档同步）+ 指令回调端点配置。
 * 摘要来自 GET /api/wecom/messages，归档走 POST /api/wecom/messages/:id/archive；
 * 指令回调端点来自 GET /api/wecom-command/endpoints（routes/communication.ts），
 * 新建走 POST /api/wecom-command/endpoints（同一 connectionId 重复提交即更新凭证并重新启用），
 * 停用走 POST /api/wecom-command/endpoints/:id/disable；后端没有端点的编辑 / 删除 / 重新启用接口。
 * 说明：接口未提供授权状态 / 绑定客户统计，本页不编造这两项。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface WecomMessage {
  id: string;
  summary: string;
  status: string;
}

interface WecomEndpoint {
  id: string;
  name?: string;
  callbackUrl?: string;
  url?: string;
  enabled?: boolean;
  disabled?: boolean;
  createdAt?: string;
}

export function Wecom() {
  const [showCreate, setShowCreate] = useState(false);
  const [connectionId, setConnectionId] = useState("");
  const [corpId, setCorpId] = useState("");
  const [callbackToken, setCallbackToken] = useState("");
  const [encodingAesKey, setEncodingAesKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const messagesQ = useQuery("wecom-messages", () =>
    apiClient<{ messages: WecomMessage[] }>("/api/wecom/messages"),
  );
  const endpointsQ = useQuery("wecom-endpoints", () =>
    apiClient<{ endpoints: WecomEndpoint[] }>("/api/wecom-command/endpoints"),
  );
  const messages = messagesQ.data?.messages ?? [];
  const endpoints = endpointsQ.data?.endpoints ?? [];
  const archived = useMemo(() => messages.filter((m) => m.status === "archived").length, [messages]);
  const pending = messages.length - archived;

  async function archive(id: string) {
    try {
      await apiClient(`/api/wecom/messages/${encodeURIComponent(id)}/archive`, {
        method: "POST",
        body: "{}",
      });
      invalidateQueries("wecom-messages");
      await messagesQ.refetch();
    } catch {
      // 归档失败时错误由下次刷新时的 ErrorState 呈现；不阻塞列表
      await messagesQ.refetch();
    }
  }

  async function archiveAll() {
    for (const m of messages.filter((x) => x.status !== "archived")) {
      try {
        await apiClient(`/api/wecom/messages/${encodeURIComponent(m.id)}/archive`, {
          method: "POST",
          body: "{}",
        });
      } catch {
        // 单条失败不中断其余归档
      }
    }
    invalidateQueries("wecom-messages");
    await messagesQ.refetch();
  }

  function openCreate() {
    setConnectionId("");
    setCorpId("");
    setCallbackToken("");
    setEncodingAesKey("");
    setFormError("");
    setFormMsg("");
    setShowCreate(true);
  }

  async function createEndpoint() {
    if (!connectionId.trim() || !corpId.trim() || !callbackToken.trim() || !encodingAesKey.trim()) {
      setFormError("请填写连接 ID、企业 ID、回调 Token 和 EncodingAESKey");
      return;
    }
    if (!/^[A-Za-z0-9]{43}$/.test(encodingAesKey.trim())) {
      setFormError("EncodingAESKey 必须是 43 位字母或数字（企业微信后台生成）");
      return;
    }
    setFormError("");
    setFormMsg("");
    setSaving(true);
    try {
      await apiClient("/api/wecom-command/endpoints", {
        method: "POST",
        body: JSON.stringify({
          connectionId: connectionId.trim(),
          corpId: corpId.trim(),
          callbackToken: callbackToken.trim(),
          encodingAesKey: encodingAesKey.trim(),
        }),
      });
      setFormMsg("指令回调端点已保存");
      setShowCreate(false);
      invalidateQueries("wecom-endpoints");
      await endpointsQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function disableEndpoint(e: WecomEndpoint) {
    if (!await confirmDialog(`确定停用指令回调端点「${e.name || e.id}」吗？停用后企业微信的指令回调将不再响应；重新启用请用同一连接 ID 重新提交配置。`)) return;
    setBusyId(e.id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/wecom-command/endpoints/${encodeURIComponent(e.id)}/disable`, {
        method: "POST",
        body: "{}",
      });
      setFormMsg("指令回调端点已停用");
      invalidateQueries("wecom-endpoints");
      await endpointsQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "停用失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>企业微信</h1>
          <p>{messagesQ.data ? `${messages.length} 条会话摘要（${pending} 条待归档）` : "加载中"} · 企微消息摘要与指令回调</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              messagesQ.refetch();
              endpointsQ.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={archiveAll} disabled={pending === 0}>
            全部归档
          </Button>
          <Button magnetic onClick={openCreate}>新建回调端点</Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        <Card title="待归档摘要">
          <p style={{ fontSize: 24, margin: "4px 0" }}>{pending}</p>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>未归档的企微会话摘要</p>
        </Card>
        <Card title="已归档">
          <p style={{ fontSize: 24, margin: "4px 0" }}>{archived}</p>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>已归档摘要</p>
        </Card>
        <Card title="授权状态">
          <p style={{ fontSize: 24, margin: "4px 0" }}>—</p>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
            当前接口未提供授权状态
          </p>
        </Card>
      </div>

      <Card title="会话摘要">
        {messagesQ.loading ? (
          <Spinner />
        ) : messagesQ.error ? (
          <ErrorState error={messagesQ.error} onRetry={() => messagesQ.refetch()} />
        ) : messages.length === 0 ? (
          <EmptyState title="暂无可见企微会话摘要" hint="企业微信消息同步后会出现在这里。" />
        ) : (
          <Table<WecomMessage>
            columns={[
              { key: "summary", label: "摘要", render: (m) => <span className="cell-primary">{m.summary}</span> },
              {
                key: "status",
                label: "状态",
                render: (m) => (
                  <Badge tone={m.status === "archived" ? "green" : "amber"} dot>
                    {m.status === "archived" ? "已归档" : "待归档"}
                  </Badge>
                ),
              },
              {
                key: "action",
                label: "操作",
                render: (m) =>
                  m.status === "archived" ? (
                    "—"
                  ) : (
                    <Button variant="subtle" onClick={() => archive(m.id)}>
                      归档
                    </Button>
                  ),
              },
            ]}
            rows={messages}
          />
        )}
      </Card>

      <Card title="指令回调端点">
        {endpointsQ.loading ? (
          <Spinner />
        ) : endpointsQ.error ? (
          <ErrorState error={endpointsQ.error} onRetry={() => endpointsQ.refetch()} />
        ) : endpoints.length === 0 ? (
          <EmptyState
            title="没有指令回调端点"
            hint="点右上角“新建回调端点”配置第一个回调；没有权限时会返回 403。"
          />
        ) : (
          <Table<WecomEndpoint>
            columns={[
              { key: "name", label: "端点", render: (e) => <span className="cell-primary">{e.name || e.id}</span> },
              { key: "callbackUrl", label: "回调地址", render: (e) => e.callbackUrl || e.url || "—" },
              {
                key: "enabled",
                label: "状态",
                render: (e) => {
                  const off = e.disabled === true || e.enabled === false;
                  return <Badge tone={off ? "muted" : "green"} dot>{off ? "已停用" : "启用中"}</Badge>;
                },
              },
              {
                key: "action",
                label: "操作",
                render: (e) => {
                  const off = e.disabled === true || e.enabled === false;
                  return off ? (
                    "—"
                  ) : (
                    <Button variant="danger" disabled={busyId === e.id} onClick={() => disableEndpoint(e)}>
                      停用
                    </Button>
                  );
                },
              },
            ]}
            rows={endpoints}
          />
        )}
      </Card>

      {showCreate && (
        <Modal title="新建指令回调端点" onClose={() => setShowCreate(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              连接 ID *
              <Input placeholder="企业微信连接的 ID" value={connectionId} onChange={(e) => setConnectionId(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              企业 ID（CorpId）*
              <Input placeholder="企业微信后台的企业 ID" value={corpId} onChange={(e) => setCorpId(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              回调 Token *
              <Input type="password" autoComplete="new-password" placeholder="企业微信后台配置的 Token" value={callbackToken} onChange={(e) => setCallbackToken(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              EncodingAESKey（43 位）*
              <Input type="password" autoComplete="new-password" placeholder="企业微信后台生成的 43 位密钥" value={encodingAesKey} onChange={(e) => setEncodingAesKey(e.target.value)} />
            </label>
            <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
              同一连接 ID 重复提交会更新凭证并重新启用该端点；Token 与密钥只保存在服务端加密存储，本页不回显。
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => setShowCreate(false)}>取消</Button>
              <Button magnetic onClick={createEndpoint} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
