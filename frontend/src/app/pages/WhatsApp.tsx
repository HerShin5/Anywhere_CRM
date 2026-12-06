/**
 * WhatsApp：客户对话列表 + 消息查看 / 手动发送。
 * 旧版：frontend/src/modules/whatsapp.ts
 * 后端：GET /api/whatsapp/threads（会话列表）、
 *       GET /api/whatsapp/customers/:customerId/messages（对话记录 + 绑定信息）、
 *       POST /api/whatsapp/customers/:customerId/messages（手动录入一条收/发消息；
 *       手动绑定只记账不真发，web-scan / Twilio 绑定才会真发）、
 *       POST /api/whatsapp/customers/:customerId/read（标已读）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner } from "../components/ui";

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
  "web-scan": "扫码登录",
  "twilio-api": "Twilio",
};

const STATUS_TONE: Record<string, "muted" | "green" | "amber" | "rose"> = {
  connected: "green",
  disconnected: "muted",
  connecting: "amber",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function WhatsApp() {
  const [selectedId, setSelectedId] = useState("");
  const [keyword, setKeyword] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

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
      .catch(() => undefined);
  }

  async function send() {
    const content = draft.trim();
    if (!content || !selectedId) return;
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
          : "已记录为待发消息：当前为手动绑定，不会真发到对方手机；扫码或 Twilio 绑定后才会真发。",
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
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("whatsapp-threads");
              void q.refetch();
            }}
          >
            刷新
          </Button>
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
          {q.loading ? (
            <Spinner />
          ) : q.error ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : threads.length === 0 ? (
            <EmptyState title="没有会话" hint="有 WhatsApp 绑定或消息的客户会出现在这里。" />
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
                    border: `1px solid ${t.customerId === selectedId ? "#be123c" : "var(--hatch-widget-border)"}`,
                    background: t.customerId === selectedId ? "var(--hatch-widget-surface-muted)" : "transparent",
                    cursor: "pointer",
                    color: "var(--hatch-widget-text)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <strong>{t.company}</strong>
                    {t.unreadCount > 0 && <Badge tone="rose">{t.unreadCount} 条未读</Badge>}
                  </div>
                  <div style={{ color: "var(--hatch-widget-muted)", fontSize: 12, marginTop: 4 }}>
                    {t.contact || t.phoneNumber || "—"} · {t.country || ""}
                  </div>
                  <div style={{ color: "var(--hatch-widget-muted)", fontSize: 12, marginTop: 4 }}>
                    {t.lastMessage ? (t.lastMessage.length > 40 ? `${t.lastMessage.slice(0, 40)}…` : t.lastMessage) : "暂无消息"}
                  </div>
                  <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Badge tone={STATUS_TONE[t.connectionStatus] || "muted"}>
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
          ) : detailQ.loading ? (
            <Spinner />
          ) : detailQ.error ? (
            <ErrorState error={detailQ.error} onRetry={() => detailQ.refetch()} />
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <Badge tone={STATUS_TONE[binding?.connectionStatus || ""] || "muted"}>
                  {binding?.connectionStatus === "connected"
                    ? "已连接"
                    : binding?.connectionStatus === "connecting"
                      ? "连接中"
                      : "未连接"}
                </Badge>
                <Badge tone="muted">{MODE_LABEL[binding?.bindingMode || ""] || binding?.bindingMode || "未绑定"}</Badge>
                <span style={{ color: "var(--hatch-widget-muted)" }}>
                  {binding?.phoneNumber || selected.phoneNumber || "未绑定号码"}
                  {binding?.waProfileName ? ` · ${binding.waProfileName}` : ""}
                </span>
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
                        border: "1px solid var(--hatch-widget-border)",
                        background: m.direction === "outbound" ? "var(--hatch-widget-surface-muted)" : "transparent",
                      }}
                    >
                      <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.content}</div>
                      {m.contentTranslated && m.contentTranslated !== m.content && (
                        <div style={{ color: "var(--hatch-widget-muted)", fontSize: 12, marginTop: 4 }}>
                          译：{m.contentTranslated}
                        </div>
                      )}
                      <div style={{ color: "var(--hatch-widget-muted)", fontSize: 11, marginTop: 4 }}>
                        {m.direction === "outbound" ? "我" : "对方"} · {fmt(m.createdAt)} · {m.status}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {notice && <p style={{ margin: 0 }}>{notice}</p>}
              {formError && <ErrorState error={new Error(formError)} />}
              <div style={{ display: "flex", gap: 8 }}>
                <Input
                  placeholder={canManage ? "输入消息…" : "只有客户负责人可以发送消息"}
                  value={draft}
                  disabled={!canManage}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void send();
                  }}
                  style={{ flex: 1 }}
                />
                <Button onClick={() => void send()} disabled={sending || !draft.trim() || !canManage}>
                  发送
                </Button>
              </div>
              {!canManage && (
                <p style={{ margin: 0, color: "var(--hatch-widget-muted)" }}>只有客户负责人可以发起 WhatsApp 绑定与消息。</p>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
