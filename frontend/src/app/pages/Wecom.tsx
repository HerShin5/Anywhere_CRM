/**
 * 企业微信：企微会话摘要列表（归档同步）+ 指令回调端点配置。
 * 摘要来自 GET /api/wecom/messages，归档走 POST /api/wecom/messages/:id/archive；
 * 指令回调端点来自 GET /api/wecom-command/endpoints（routes/communication.ts）。
 * 说明：旧版明确标注“当前接口未提供授权状态 / 绑定客户统计”，本页不编造这两项。
 */
import { useMemo } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner, Table } from "../components/ui";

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
          <Button onClick={archiveAll} disabled={pending === 0}>
            全部归档
          </Button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        <Card title="待归档摘要">
          <p style={{ fontSize: 24, margin: "4px 0" }}>{pending}</p>
          <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13, margin: 0 }}>未归档的企微会话摘要</p>
        </Card>
        <Card title="已归档">
          <p style={{ fontSize: 24, margin: "4px 0" }}>{archived}</p>
          <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13, margin: 0 }}>已归档摘要</p>
        </Card>
        <Card title="授权状态">
          <p style={{ fontSize: 24, margin: "4px 0" }}>—</p>
          <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13, margin: 0 }}>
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
                  <Badge tone={m.status === "archived" ? "green" : "amber"}>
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
            hint="企微指令回调端点由团队管理员在旧版中配置；没有权限时会返回 403。"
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
                  return <Badge tone={off ? "muted" : "green"}>{off ? "已停用" : "启用中"}</Badge>;
                },
              },
            ]}
            rows={endpoints}
          />
        )}
      </Card>
    </div>
  );
}
