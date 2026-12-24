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
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, RefreshButton } from "../components/ui";
import { NotEnabledNotice } from "../components/StatusNotice";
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
  const { user } = useAuth();
  const isSuper = user?.role === "super_admin";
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
    isSuper ? apiClient<{ endpoints: WecomEndpoint[] }>("/api/wecom-command/endpoints") : Promise.resolve({ endpoints: [] as WecomEndpoint[] }),
  );
  const messages = messagesQ.data?.messages ?? [];
  const endpoints = endpointsQ.data?.endpoints ?? [];
  const archived = useMemo(() => messages.filter((m) => m.status === "archived").length, [messages]);
  const pending = messages.length - archived;

  async function archive(id: string) {
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/wecom/messages/${encodeURIComponent(id)}/archive`, {
        method: "POST",
        body: "{}",
      });
      setFormMsg("已归档。");
      invalidateQueries("wecom-messages");
      await messagesQ.refetch();
    } catch (err) {
      // 归档失败必须当场说清，不能静默刷新装作没事（全站验证发现）。
      setFormError(`归档没成功：${err instanceof Error ? err.message : "请检查网络后重试"}`);
      await messagesQ.refetch();
    } finally {
      setBusyId("");
    }
  }

  async function archiveAll() {
    const targets = messages.filter((x) => x.status !== "archived");
    let ok = 0;
    const failed: string[] = [];
    setBusyId("__all__");
    setFormError("");
    setFormMsg("");
    try {
      for (const m of targets) {
        try {
          await apiClient(`/api/wecom/messages/${encodeURIComponent(m.id)}/archive`, {
            method: "POST",
            body: "{}",
          });
          ok += 1;
        } catch (err) {
          // 单条失败不中断其余归档，但最后必须汇总报出来，不能静默吞掉。
          failed.push(err instanceof Error ? err.message : "未知错误");
        }
      }
      invalidateQueries("wecom-messages");
      await messagesQ.refetch();
      if (failed.length > 0) {
        setFormError(`全部归档完成 ${ok}/${targets.length} 条，${failed.length} 条没成功：${failed[0]}${failed.length > 1 ? " 等" : ""}。没成功的还留在待归档里，可重试。`);
      } else if (targets.length > 0) {
        setFormMsg(`已全部归档（${ok} 条）。`);
      }
    } finally {
      setBusyId("");
    }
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
    if (!await confirmDialog(`确定停用指令回调端点「${e.name || e.id}」吗？停用后企业微信的指令回调将不再响应；重新启用请用同一连接 ID 重新提交配置。`, { danger: true })) return;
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
          <RefreshButton onRefresh={async () => { return (await Promise.all([messagesQ.refetch(), endpointsQ.refetch()])).every((v) => v !== false); }} />
          <Button magnetic onClick={archiveAll} disabled={pending === 0 || busyId === "__all__"}>
            {busyId === "__all__" ? "归档中…" : "全部归档"}
          </Button>
          {isSuper && <Button magnetic onClick={openCreate}>新建回调端点</Button>}
        </div>
      </div>

      {isSuper && endpointsQ.data && !endpoints.some((e) => !(e.disabled === true || e.enabled === false)) && (
        <NotEnabledNotice title="企业微信未开通（未配置回调）。" badge="未配置">
          {endpoints.length === 0 ? "还没有指令回调端点" : "指令回调端点已全部停用"}，企微消息不会同步进来、也不能在企微里发指令操作 CRM。
          需要企业微信后台的企业 ID、回调口令和 43 位密钥，点右上角「新建回调端点」配置后开通；
          没有这些凭证就先保持未开通，不要填假的。
        </NotEnabledNotice>
      )}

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
        {isSuper && <Card title="开通状态">
          <p style={{ fontSize: 24, margin: "4px 0" }}>
            {endpointsQ.data ? (endpoints.some((e) => !(e.disabled === true || e.enabled === false)) ? "已开通" : "未开通") : "加载中"}
          </p>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
            按指令回调端点是否启用判断
          </p>
        </Card>}
      </div>

      <Card title="会话摘要">
        {messagesQ.loading ? (
          <div className="skeleton-wrap" role="status" aria-label="加载中"><div className="skeleton skeleton-row" style={{width:"70%"}} /><div className="skeleton skeleton-row" style={{width:"90%"}} /><div className="skeleton skeleton-row" style={{width:"55%"}} /></div>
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
                    <Button variant="subtle" disabled={busyId === m.id || busyId === "__all__"} onClick={() => archive(m.id)}>
                      {busyId === m.id ? "归档中…" : "归档"}
                    </Button>
                  ),
              },
            ]}
            rows={messages}
          />
        )}
      </Card>

      {isSuper && <Card title="指令回调端点">
        {endpointsQ.loading ? (
          <div className="skeleton-wrap" role="status" aria-label="加载中"><div className="skeleton skeleton-row" style={{width:"70%"}} /><div className="skeleton skeleton-row" style={{width:"90%"}} /><div className="skeleton skeleton-row" style={{width:"55%"}} /></div>
        ) : endpointsQ.error ? (
          <ErrorState error={endpointsQ.error} onRetry={() => endpointsQ.refetch()} />
        ) : endpoints.length === 0 ? (
          <EmptyState
            title="没有指令回调端点"
            hint="点右上角“新建回调端点”配置第一个回调。"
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
      </Card>}

      {showCreate && isSuper && (
        <Modal title="新建指令回调端点" onClose={() => setShowCreate(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              连接（更新已有或新建）*
              {endpoints.length > 0 ? (
                <Select
                  value={endpoints.some((e) => e.id === connectionId) ? connectionId : "__new__"}
                  onChange={(e) => setConnectionId(e.target.value === "__new__" ? "" : e.target.value)}
                >
                  <option value="__new__">新建连接（在下面填新编号）</option>
                  {endpoints.map((e) => (
                    <option key={e.id} value={e.id}>
                      更新已有：{e.name || e.id}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Input placeholder="连接编号（自己起名，如 wecom-main；更新已有时选上面即可）" value={connectionId} onChange={(e) => setConnectionId(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              企业 ID（CorpId）*
              <Input placeholder="企业微信后台的企业 ID" value={corpId} onChange={(e) => setCorpId(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              回调口令 *
              <Input type="password" autoComplete="new-password" placeholder="企业微信后台配置的回调口令" value={callbackToken} onChange={(e) => setCallbackToken(e.target.value)} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              消息加密密钥（43 位）*
              <Input type="password" autoComplete="new-password" placeholder="企业微信后台生成的 43 位密钥" value={encodingAesKey} onChange={(e) => setEncodingAesKey(e.target.value)} />
            </label>
            <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
              选已有连接重复提交会更新凭证并重新启用该端点；口令与密钥只保存在服务端加密存储，本页不回显。
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div className="modal-actions">
              <Button onClick={() => setShowCreate(false)}>取消</Button>
              <Button onClick={createEndpoint} disabled={saving || !connectionId.trim() || !corpId.trim() || !callbackToken.trim() || !/^[A-Za-z0-9]{43}$/.test(encodingAesKey.trim())}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
