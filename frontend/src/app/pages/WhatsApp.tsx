/**
 * WhatsApp：客户对话列表 + 消息查看 / 手动发送。
 * 旧版：frontend/src/modules/whatsapp.ts
 * 后端：GET /api/whatsapp/threads（会话列表）、
 *       GET /api/whatsapp/customers/:customerId/messages（对话记录 + 绑定信息）、
 *       POST /api/whatsapp/customers/:customerId/binding（绑定/换绑号码，手动记录模式）、
 *       POST /api/whatsapp/customers/:customerId/messages（手动录入一条收/发消息；
 *       手动绑定只记账不真发，web-scan / Twilio 绑定才会真发）、
 *       POST /api/whatsapp/customers/:customerId/read（标已读）、
 *       DELETE /api/whatsapp/messages/:id（删除一条消息）。
 * 注意：扫码登录（web-scan）与 Twilio 绑定是另外的连接流程，本页只做手动绑定；
 * 扫码绑定需在插件侧完成。
 */
import { useMemo, useRef, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, RefreshButton, isPlainEnter } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { formatShanghaiDateTime } from "../local-date";

interface Thread {
  customerId: string;
  company: string;
  country: string;
  contact: string;
  phoneNumber: string;
  waProfileName: string;
  unreadCount: number;
  lastMessage: string;
  lastMessageAt: string;
  messageCount: number;
  bindingMode: string;
  connectionStatus: string;
  canManage: boolean;
}

interface WhatsAppMessage {
  id: string;
  customerId: string;
  direction: "inbound" | "outbound";
  content: string;
  contentTranslated?: string;
  mediaUrl?: string;
  status: string;
  createdAt: string;
}

interface Binding {
  phoneNumber?: string;
  waProfileName?: string;
  bindingMode?: string;
  connectionStatus?: string;
  unreadCount?: number;
  lastMessageAt?: string;
}

interface ThreadDetail {
  binding: Binding | null;
  messages: WhatsAppMessage[];
  canManage: boolean;
  customer: { id: string; company: string; country: string; contact: string };
}

const MODE_LABEL: Record<string, string> = {
  manual: "手动记录",
  plugin: "扫码账号（插件）",
  "web-scan": "扫码登录（WhatsApp 网页版）",
  "twilio-api": "Twilio 官方接口",
  meta: "官方接口",
  baileys: "扫码登录（WhatsApp 网页版）",
};

const MESSAGE_STATUS_LABEL: Record<string, string> = {
  sent: "已发送",
  delivered: "已送达",
  read: "已读",
  received: "已收到",
  pending: "待发送",
  queued: "排队中",
  failed: "发送失败",
  recorded: "已记录",
};

const STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose"> = {
  connected: "green",
  disconnected: "muted",
  connecting: "amber",
};

function fmt(iso: string): string {
  return formatShanghaiDateTime(iso);
}

export function WhatsApp() {
  const [selectedId, setSelectedId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [showBind, setShowBind] = useState(false);
  const [bindPhone, setBindPhone] = useState("");
  const [bindName, setBindName] = useState("");
  const [bindError, setBindError] = useState("");
  const [bindSaving, setBindSaving] = useState(false);
  const [deletingId, setDeletingId] = useState("");
  // 当前选中会话的镜像：标已读是后台请求，失败提示只给还停在这个会话的人看，
  // 免得切走后在别的会话上冒出一条对不上的报错。
  const selectedIdRef = useRef("");

  const q = useQuery("whatsapp-threads", () =>
    apiClient<{ threads: Thread[] }>("/api/whatsapp/threads"),
  );
  const detailQ = useQuery(
    selectedId ? `whatsapp-thread-${selectedId}` : "whatsapp-thread-none",
    () =>
      selectedId
        ? apiClient<ThreadDetail>(`/api/whatsapp/customers/${encodeURIComponent(selectedId)}/messages`)
        : Promise.resolve({ binding: null, messages: [], canManage: false, customer: { id: "", company: "", country: "", contact: "" } }),
  );

  const threads = useMemo(() => {
    const list = q.data?.threads ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((t) =>
      [t.company, t.contact, t.phoneNumber, t.country, t.lastMessage].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  const selected = threads.find((t) => t.customerId === selectedId) || null;
  const messages = useMemo(
    () => [...(detailQ.data?.messages ?? [])].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
    [detailQ.data],
  );
  const binding = detailQ.data?.binding ?? null;
  const canManage = detailQ.data?.canManage ?? selected?.canManage ?? false;

  function selectThread(t: Thread) {
    selectedIdRef.current = t.customerId;
    setSelectedId(t.customerId);
    setFormError("");
    setNotice("");
    setDraft("");
    void apiClient(`/api/whatsapp/customers/${encodeURIComponent(t.customerId)}/read`, {
      method: "POST",
      body: JSON.stringify({}),
    })
      .then(() => {
        invalidateQueries("whatsapp-threads");
      })
      .catch((err) => {
        // 标已读失败不能静默：未读角标还在，用户得知道是没标上而不是自己看错。
        if (selectedIdRef.current === t.customerId) {
          setFormError(`标已读没成功，未读数可能还在：${err instanceof Error ? err.message : "请检查网络后重新点开这个会话"}`);
        }
        invalidateQueries("whatsapp-threads");
      });
  }

  function openBind() {
    setBindPhone(binding?.phoneNumber || selected?.phoneNumber || "");
    setBindName(binding?.waProfileName || "");
    setBindError("");
    setShowBind(true);
  }

  async function saveBind() {
    if (!selectedId) return;
    if (!/^\+[1-9]\d{6,14}$/.test(bindPhone.trim())) {
      setBindError("请输入包含国家码的号码，例如 +971501234567");
      return;
    }
    setBindError("");
    setBindSaving(true);
    try {
      await apiClient(`/api/whatsapp/customers/${encodeURIComponent(selectedId)}/binding`, {
        method: "POST",
        body: JSON.stringify({ phoneNumber: bindPhone.trim(), waProfileName: bindName.trim() }),
      });
      setShowBind(false);
      setNotice("号码已绑定（手动记录模式）：消息只记账，不会真发到对方手机；扫码登录或官方接口绑定后才会真发。");
      invalidateQueries(`whatsapp-thread-${selectedId}`);
      invalidateQueries("whatsapp-threads");
      await detailQ.refetch();
      await q.refetch();
    } catch (err) {
      setBindError(err instanceof Error ? err.message : "绑定失败");
    } finally {
      setBindSaving(false);
    }
  }

  async function deleteMessage(m: WhatsAppMessage) {
    if (!await confirmDialog("确定删除这条消息吗？删除后无法恢复。", { danger: true })) return;
    setDeletingId(m.id);
    setFormError("");
    try {
      await apiClient(`/api/whatsapp/messages/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      invalidateQueries(`whatsapp-thread-${selectedId}`);
      await detailQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingId("");
    }
  }

  async function send() {
    const content = draft.trim();
    if (!content || !selectedId || sending) return;
    setSending(true);
    setFormError("");
    setNotice("");
    try {
      const res = await apiClient<{ message: WhatsAppMessage; delivery: { mode: string; delivered: boolean } }>(
        `/api/whatsapp/customers/${encodeURIComponent(selectedId)}/messages`,
        { method: "POST", body: JSON.stringify({ direction: "outbound", content }) },
      );
      setDraft("");
      setNotice(
        res.delivery?.delivered
          ? `已发送（${MODE_LABEL[res.delivery.mode] || res.delivery.mode}）。`
          : "已记录为待发消息：当前为手动绑定，不会真发到对方手机；扫码登录或官方接口绑定后才会真发。",
      );
      invalidateQueries(`whatsapp-thread-${selectedId}`);
      await detailQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>WhatsApp</h1>
          <p>{q.data ? `${threads.length} 个会话` : "加载中"} · 客户 WhatsApp 对话，手动记录与发送</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { return await q.refetch(); }} />
        </div>
      </div>

      <div className="toolbar">
        <Input
          placeholder="搜索公司、联系人、手机号、消息内容…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 320 }}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(280px, 360px) 1fr", gap: 16, alignItems: "start" }}>
        <Card title="会话列表">
          {q.loading && !q.data ? (
            <p style={{ color: "var(--muted)", margin: 0 }}>正在加载会话列表…</p>
          ) : q.error ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : threads.length === 0 ? (
            <EmptyState title="没有会话" hint="有 WhatsApp 绑定或消息的客户会出现在这里。还没接账号？点右上角「打开 WhatsApp 插件（扫码登录）」，用手机扫码登录后会话才会进来。" />
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {threads.map((t) => (
                <button
                  key={t.customerId}
                  type="button"
                  onClick={() => selectThread(t)}
                  style={{
                    textAlign: "left",
                    padding: 10,
                    borderRadius: 6,
                    border: `1px solid ${t.customerId === selectedId ? "var(--brand)" : "var(--line)"}`,
                    background: t.customerId === selectedId ? "var(--surface-2)" : "transparent",
                    cursor: "pointer",
                    color: "var(--text)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>{t.company}</strong>
                    {t.unreadCount > 0 && <Badge tone="rose">{t.unreadCount} 条未读</Badge>}
                  </div>
                  <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>
                    {t.contact || t.phoneNumber || "—"} · {t.country || ""}
                  </div>
                  <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>
                    {t.lastMessage ? (t.lastMessage.length > 40 ? `${t.lastMessage.slice(0, 40)}…` : t.lastMessage) : "暂无消息"}
                  </div>
                  <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Badge tone={STATUS_TONE[t.connectionStatus] || "muted"} dot>
                      {t.connectionStatus === "connected" ? "已连接" : t.connectionStatus === "connecting" ? "连接中" : "未连接"}
                    </Badge>
                    <Badge tone="muted">{MODE_LABEL[t.bindingMode] || t.bindingMode || "未绑定"}</Badge>
                    <Badge tone="muted">{t.messageCount} 条消息</Badge>
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>

        <Card title={selected ? `与 ${selected.company} 的对话` : "对话"}>
          {!selected ? (
            <EmptyState title="请选择一个会话" hint="点左侧会话查看消息记录。" />
          ) : detailQ.loading && !detailQ.data ? (
            <p style={{ color: "var(--muted)", margin: 0 }}>正在加载与 {selected.company} 的对话…</p>
          ) : detailQ.error ? (
            <ErrorState error={detailQ.error} onRetry={() => detailQ.refetch()} />
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <Badge tone={STATUS_TONE[binding?.connectionStatus || ""] || "muted"} dot>
                  {binding?.connectionStatus === "connected"
                    ? "已连接"
                    : binding?.connectionStatus === "connecting"
                      ? "连接中"
                      : "未连接"}
                </Badge>
                <Badge tone="muted">{MODE_LABEL[binding?.bindingMode || ""] || binding?.bindingMode || "未绑定"}</Badge>
                <span style={{ color: "var(--muted)" }}>
                  {binding?.phoneNumber || selected.phoneNumber || "未绑定号码"}
                  {binding?.waProfileName ? ` · ${binding.waProfileName}` : ""}
                </span>
                {canManage && (
                  <Button variant="subtle" onClick={openBind}>
                    {binding?.phoneNumber ? "换绑号码" : "绑定号码"}
                  </Button>
                )}
              </div>

              {messages.length === 0 ? (
                <EmptyState title="暂无消息" hint="下方输入框可以手动记录一条消息。" />
              ) : (
                <div style={{ display: "grid", gap: 8, maxHeight: 480, overflowY: "auto" }}>
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      style={{
                        maxWidth: "80%",
                        justifySelf: m.direction === "outbound" ? "end" : "start",
                        padding: "8px 12px",
                        borderRadius: 6,
                        border: "1px solid var(--line)",
                        background: m.direction === "outbound" ? "var(--surface-2)" : "transparent",
                      }}
                    >
                      <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.content}</div>
                      {m.contentTranslated && m.contentTranslated !== m.content && (
                        <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>
                          译：{m.contentTranslated}
                        </div>
                      )}
                      <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>
                        {m.direction === "outbound" ? "我" : "对方"} · {fmt(m.createdAt)}（上海） · {MESSAGE_STATUS_LABEL[m.status] || m.status}
                        {canManage && (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ marginLeft: 8, padding: "0 6px", fontSize: 12 }}
                            disabled={deletingId === m.id}
                            onClick={() => deleteMessage(m)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {notice && <p style={{ margin: 0 }}>{notice}</p>}
              {formError && <ErrorState error={new Error(formError)} />}
              <div style={{ display: "flex", gap: 8 }}>
                <Input
                  placeholder={canManage ? "输入消息…" : "当前账号只能查看，不能发送"}
                  value={draft}
                  disabled={!canManage}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isPlainEnter(e)) void send();
                  }}
                  style={{ flex: 1 }}
                />
                <Button magnetic onClick={() => void send()} disabled={sending || !draft.trim() || !canManage}>
                  发送
                </Button>
              </div>
              {!canManage && (
                <p style={{ margin: 0, color: "var(--muted)" }}>你可以查看这个会话；绑定号码和发送消息需要客户负责人、销售主管或管理员来操作。</p>
              )}
            </div>
          )}
        </Card>
      </div>

      {showBind && selected && (
        <Modal title={`绑定 WhatsApp 号码：${selected.company}`} onClose={() => setShowBind(false)}>
          <div style={{ display: "grid", gap: 12 }}>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
              手动绑定只记录号码与消息，不会真发到对方手机；扫码登录或官方接口绑定后才会真发。
            </p>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              WhatsApp 号码（含国家码）*
              <Input
                placeholder="+971501234567"
                value={bindPhone}
                onChange={(e) => setBindPhone(e.target.value)}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              WhatsApp 昵称（选填）
              <Input
                placeholder="对方 WhatsApp 上显示的名字"
                value={bindName}
                onChange={(e) => setBindName(e.target.value)}
              />
            </label>
            {bindError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{bindError}</p>}
            <div className="modal-actions">
              <Button variant="subtle" onClick={() => setShowBind(false)}>取消</Button>
              <Button onClick={saveBind} disabled={bindSaving || !/^\+[1-9]\d{6,14}$/.test(bindPhone.trim())}>{bindSaving ? "保存中…" : "保存绑定"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
