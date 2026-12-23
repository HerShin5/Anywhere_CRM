/**
 * 站内通知全页（收件箱）：铃铛「查看全部」和点单条都落到这里，
 * 带 ?id= 时对应条高亮并滚到可见处。只收不发——发站内信仅超级管理员，
 * 入口在系统管理→维护中心，普通用户这里没有发信表单。
 * 手机号全页打码（notifications.ts，与铃铛下拉同口径）。
 */
import { useEffect, useRef, useState } from "react";
import { apiClient } from "../api";
import { useRoute } from "../router";
import { invalidateQueries } from "../store";
import { Button, Card, EmptyState, Spinner, RefreshButton } from "../components/ui";
import {
  fmtNotificationTime, isUnread, maskPhoneNumbers, senderLabel, type InternalMessage,
} from "../notifications";

export function Notifications() {
  const route = useRoute();
  const targetId = route.query.get("id") || "";
  const [items, setItems] = useState<InternalMessage[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [visible, setVisible] = useState(20);
  const targetRef = useRef<HTMLDivElement | null>(null);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const r = await apiClient<{ messages?: InternalMessage[]; unreadCount?: number }>("/api/internal-messages");
      // 历史重复（同主题+同内容）合并成一条并标次数，不再连排 5 条一样的
      const merged = new Map<string, InternalMessage & { dupCount?: number }>();
      for (const m of r.messages ?? []) {
        const k = `${m.subject}|${m.content}`;
        const prev = merged.get(k);
        if (prev) prev.dupCount = (prev.dupCount ?? 1) + ((m as { dupCount?: number }).dupCount ?? 1);
        else merged.set(k, { ...m });
      }
      setItems([...merged.values()]);
      setUnread(Math.max(0, Number(r.unreadCount) || 0));
    } catch {
      setError("通知没加载出来，检查一下网络，点刷新再试。");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (targetId && items?.some((m) => m.id === targetId)) {
      targetRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [targetId, items]);

  async function markRead(m: InternalMessage) {
    setBusy(m.id);
    setError("");
    try {
      await apiClient(`/api/internal-messages/${encodeURIComponent(m.id)}/read`, { method: "POST", body: "{}" });
      setItems((prev) => prev?.map((x) => (x.id === m.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? prev);
      setUnread((n) => Math.max(0, n - 1));
      invalidateQueries("notifications");
    } catch {
      setError("标已读没成功，检查一下网络再试。");
    } finally {
      setBusy("");
    }
  }

  async function readAll() {
    setBusy("all");
    setError("");
    setNotice("");
    try {
      const r = await apiClient<{ updatedCount?: number }>("/api/internal-messages/read-all", { method: "POST", body: "{}" });
      setItems((prev) => prev?.map((x) => ({ ...x, readAt: x.readAt || new Date().toISOString() })) ?? prev);
      setUnread(0);
      invalidateQueries("notifications");
      setNotice(`已全部标为已读（${Number(r.updatedCount) || 0} 条）。`);
    } catch {
      setError("全部已读没成功，检查一下网络再试。");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>站内通知{unread > 0 ? `（${unread} 条未读）` : ""}</h1>
          <p>公告、提醒和站内信都在这里</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RefreshButton onRefresh={async () => { await load(); }} />
          <Button variant="subtle" disabled={!!busy || unread === 0} onClick={() => void readAll()}>全部已读</Button>
        </div>
      </div>
      {notice && <p style={{ margin: 0, fontSize: 13, color: "var(--green, #15803d)" }}>{notice}</p>}
      {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--rose)" }}>{error}</p>}
      <Card title="收件箱">
        {loading ? (
          <Spinner fill />
        ) : !items || items.length === 0 ? (
          <EmptyState title="收件箱是空的" hint="公告、商机提醒和站内信会出现在这里。" />
        ) : (
          <div className="deep-grid notif-list">
            {items.slice(0, visible).map((m) => {
              const unreadItem = isUnread(m);
              const isTarget = m.id === targetId;
              return (
                <div
                  key={m.id}
                  ref={isTarget ? targetRef : undefined}
                  className={`deep-item deep-grid notif-item${unreadItem ? " is-unread" : ""}${isTarget ? " is-target" : ""}`}
                >
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                    {unreadItem && <span className="topbar-notif-dot is-on" aria-hidden="true" style={{ marginTop: 0 }} />}
                    <span className="notif-subject" style={{ fontSize: 15 }}>{maskPhoneNumbers(m.subject) || "（无主题）"}{((m as { dupCount?: number }).dupCount ?? 1) > 1 ? ` ×${(m as { dupCount?: number }).dupCount}` : ""}</span>
                    <span style={{ fontSize: 13, color: "var(--muted)" }}>
                      {senderLabel(m)} · {fmtNotificationTime(m.createdAt)} · {unreadItem ? "未读" : "已读"}
                    </span>
                  </div>
                  <p className="notif-body" style={{ margin: 0, fontSize: 14, lineHeight: "22px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    {maskPhoneNumbers(m.content)}
                  </p>
                  {unreadItem && (
                    <div>
                      <Button variant="subtle" disabled={busy === m.id} onClick={() => void markRead(m)}>
                        标为已读
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            {items.length > visible && (
              <Button variant="subtle" onClick={() => setVisible((v) => v + 20)}>
                加载更多（已显示 {visible} / 共 {items.length} 条）
              </Button>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
