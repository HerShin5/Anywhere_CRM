/**
 * WhatsApp 待回复（仪表盘模块，H2 批）。
 * 数据：WhatsApp 插件服务端 GET /api/v1/conversations 返回的会话列表。
 *
 * 主应用前端能直接调通的核实链路（2026-12-08 已读代码确认，未编造）：
 * - 插件 web 客户端（whatsapp-plugin/src/web/api.ts）调的是
 *   `${BASE_URL}/api/v1/conversations`，插件 vite 的 base 是
 *   "/whatsapp-plugin/"（whatsapp-plugin/vite.config.ts），即同源
 *   GET /whatsapp-plugin/api/v1/conversations。
 * - 主应用后端（backend/src/server-core.ts 约 358 行）把
 *   /whatsapp-plugin/api 挂在 requireAuth 后面、经 http-proxy 转给插件
 *   服务端（req.url 前补 /api）；2026-12-16 独立服务密钥后 Cookie 只在后端验，
 *   转发时换 aud=whatsapp-plugin 短期令牌并剥掉 Cookie，插件只认该令牌
 *   （whatsapp-plugin/src/server/crm-auth.ts），不再持有主 JWT 密钥。
 * - 主应用 apiClient 用 credentials: "same-origin"（frontend/src/app/api.ts），
 *   同源请求会带上该 Cookie，与插件 iframe 内请求同一身份。
 * - 服务端按登录人过滤：app.ts 的 /api/v1/conversations 调
 *   repository.listConversations(accountId, crmIdentity.userId)，只返回
 *   channel_accounts.owner_user_id = 当前登录人的会话，所以这里不再另做
 *   ownerId 过滤；返回的 Conversation 是驼峰字段（mapConversation：
 *   unreadCount / contactName / lastMessage / lastMessageAt）。
 *
 * 口径：unreadCount > 0 的会话，按 lastMessageAt 倒序，最多 5 条；
 * 每行联系人 + 最后一条消息摘要 + 未读数徽章；点行跳 WhatsApp 插件页。
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

/** 插件 Conversation 的最小子集（只取本模块用的字段，不引插件 shared 类型）。 */
interface WhatsappConversation {
  id: string;
  contactName: string;
  contactPhone: string;
  unreadCount: number;
  lastMessage: string | null;
  lastMessageAt: string | null;
}

const MAX_ROWS = 5;

/** 最后消息时间写成 MM-DD HH:mm（Dashboard.tsx 的 fmtFeedTime 同写法）。 */
function fmtTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 消息摘要：超 40 字截断。 */
function snippet(body: string | null): string {
  const t = (body || "").trim();
  if (!t) return "—";
  return t.length > 40 ? `${t.slice(0, 40)}…` : t;
}

export function WhatsappPending({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("whatsapp-pending", () =>
    apiClient<WhatsappConversation[]>("/whatsapp-plugin/api/v1/conversations"),
  );

  const rows = useMemo(() => {
    const list = q.data ?? [];
    return list
      .filter((c) => Number(c.unreadCount || 0) > 0)
      .sort((a, b) => {
        const ta = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
        const tb = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
        return tb - ta;
      })
      .slice(0, MAX_ROWS);
  }, [q.data]);

  const totalUnread = useMemo(
    () => (q.data ?? []).reduce((s, c) => s + Number(c.unreadCount || 0), 0),
    [q.data],
  );
  const pendingCount = useMemo(
    () => (q.data ?? []).filter((c) => Number(c.unreadCount || 0) > 0).length,
    [q.data],
  );

  return (
    <Card
      dragHandle={dragHandle}
      title="WhatsApp 待回复"
      sub={q.data ? (rows.length > 0 ? `本人账号 ${pendingCount} 个会话有未读 · 共 ${totalUnread} 条未读消息 · 按最后消息时间列最近 ${rows.length} 个` : "本人账号暂无未读会话 · 共 0 条未读消息") : "本人账号有未读的会话，按最后消息时间倒序"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/whatsapp-plugin-embedded")}>
          查看全部
        </Button>
        </>
      }
    >
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <div>
          <EmptyState title="本人账号暂无未读会话" hint="客户发来新消息且未读时，会话会列在这里；已读会话不计入未读数。" />
          <div style={{ marginTop: 12 }}>
            <Button magnetic onClick={() => navigate("/whatsapp-plugin-embedded")}>
              打开 WhatsApp
            </Button>
          </div>
        </div>
      ) : (
        <div>
          {rows.map((c) => (
            <button
              key={c.id}
              type="button"
              className="feed-item"
              style={{
                width: "100%",
                background: "none",
                borderWidth: "0 0 1px",
                borderStyle: "solid",
                borderColor: "var(--line-soft)",
                textAlign: "left",
                cursor: "pointer",
                font: "inherit",
                color: "inherit",
                alignItems: "center",
              }}
              onClick={() => navigate("/whatsapp-plugin-embedded")}
              title={c.contactName || c.contactPhone}
            >
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {c.contactName || c.contactPhone}
                <span style={{ color: "var(--muted)", fontSize: 13 }}> · {snippet(c.lastMessage)}</span>
              </span>
              <span style={{ fontSize: 13, color: "var(--muted)", flex: "0 0 auto" }}>{fmtTime(c.lastMessageAt)}</span>
              <Badge tone="rose" dot>
                {c.unreadCount} 条未读
              </Badge>
            </button>
          ))}
          {pendingCount > MAX_ROWS && (
            <p style={{ margin: "10px 0 0", fontSize: 13, color: "var(--muted)" }}>
              还有 {pendingCount - MAX_ROWS} 个有未读的会话未列出，
              <button
                type="button"
                onClick={() => navigate("/whatsapp-plugin-embedded")}
                style={{ background: "none", border: 0, padding: 0, fontSize: 13, color: "var(--brand)", cursor: "pointer" }}
              >
                去 WhatsApp 页查看全部
              </button>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
