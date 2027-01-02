/**
 * AI 管家：自然语言对话界面。
 * 危险操作（删客户、发邮件）后端会返回 confirmToken，需要点确认才会执行。
 */
import { useEffect, useRef, useState } from "react";
import { api, apiClient } from "../api";
import type { StewardMessage } from "../api";
import { Button, Card, Input, isPlainEnter } from "../components/ui";
import { NotEnabledNotice } from "../components/StatusNotice";
import { navigate } from "../router";
import { confirmDialog } from "../components/Confirm";
import { useAuth, useQuery } from "../store";

interface StewardPromptState {
  prompt: string;
  isCustom: boolean;
  updatedAt?: string;
  defaultPrompt: string;
  message?: string;
}

/** 6号双栏指挥标识（大哥 2027-01-02 选定，替换 B 小球）：深石墨方块+左右两栏。 */
export function StewardMark({ size = 34, active = false }: { size?: number; active?: boolean }) {
  return (
    <span className={`steward-mark${active ? " is-thinking" : ""}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 34 34" width={size * 0.68} height={size * 0.68} fill="none">
        <rect className="mark-bar mark-main" x="5" y="6" width="15" height="22" rx="3" fill="#fff" />
        <rect className="mark-bar mark-side-a" x="23" y="6" width="6" height="10" rx="2" fill="#fff" opacity=".55" />
        <rect className="mark-bar mark-side-b" x="23" y="19" width="6" height="9" rx="2" fill="#fff" opacity=".55" />
      </svg>
    </span>
  );
}


/** 安全 Markdown 子集渲染：只生成 React 节点，不拼 HTML。支持标题/粗体/列表/表格/代码。 */
function inlineMd(text: string, key: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>
    : part.startsWith("`") && part.endsWith("`") ? <code key={`${key}-${i}`}>{part.slice(1, -1)}</code>
    : <span key={`${key}-${i}`}>{part}</span>);
}
export function StewardMarkdown({ text }: { text: string }) {
  const lines = text.split("\n"); const out: React.ReactNode[] = []; let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i+1] ?? "")) {
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line); i += 2; const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(<div className="steward-md-table" key={out.length}><table><thead><tr>{head.map((h,j)=><th key={j}>{inlineMd(h,`h${j}`)}</th>)}</tr></thead><tbody>{rows.map((r,j)=><tr key={j}>{r.map((c,k)=><td key={k}>{inlineMd(c,`c${j}-${k}`)}</td>)}</tr>)}</tbody></table></div>); continue;
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line); const items: string[] = [];
      while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]!) || /^\s*\d+[.)]\s+/.test(lines[i]!))) items.push(lines[i++]!.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""));
      const List = ordered ? "ol" : "ul";
      out.push(<List className="steward-md-list" key={out.length}>{items.map((it,j)=><li key={j}>{inlineMd(it,`li${j}`)}</li>)}</List>); continue;
    }
    const h = line.match(/^(#{1,3})\s+(.+)$/);
    if (h) { out.push(<div className="steward-md-head" key={out.length}>{inlineMd(h[2]!, "head")}</div>); i++; continue; }
    if (line.trim()) out.push(<div key={out.length}>{inlineMd(line.replace(/^>\s?/, ""), `p${i}`)}</div>);
    i++;
  }
  return <div className="steward-md">{out}</div>;
}

export function AiSteward() {
  const [messages, setMessages] = useState<StewardMessage[]>([
    { role: "assistant", text: "我是CRM系统管家。试试这样问我：\n“帮我找一下上周联系过的客户”\n“给张三发一封跟进邮件”\n“这个月成交了多少？”" },
  ]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{ token: string; summary: string; fields?: Array<{label:string;value:string}> } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  // 进页先探活：模型没配就标未开通并禁用输入，不假装能聊、发了才报错。
  // 横幅只认状态接口的当前结果：历史消息里提过「未配置」（含其他功能未开通）
  // 不能让已配好、能正常聊天的管家一直挂未配置横幅。进页必重取，防缓存旧状态。
  const statusQ = useQuery("ai-steward-status", () => apiClient<{ configured: boolean }>("/api/ai-steward/status"), { refetchOnMount: true });
  const notConfigured = statusQ.data?.configured === false;
  const statusFailed = Boolean(statusQ.error && !statusQ.data);
  const statusUnknown = !statusQ.data;
  // B 双栏指挥台（大哥 2026-12-25 选定）：右栏今日盘面接真实数据，与仪表盘同缓存 key。
  const { user: boardUser } = useAuth();
  const isFinance = boardUser?.role === "finance";
  const todosQ = useQuery("todos", () => apiClient<{ todos: Array<{ done: boolean; status?: string; dueAt?: string; historyAt?: string }> }>("/api/todos"));
  const customersQ = useQuery("dashboard-customers-v2", () => api.customers.list("team"));
  const dealsQ = useQuery(`dashboard-deals-v2-${boardUser?.role ?? "none"}`, () =>
    isFinance ? Promise.resolve({ deals: [], events: [] }) : api.deals.list().catch((e: unknown) => {
      if (e && typeof e === "object" && (e as { status?: unknown }).status === 403) return { deals: [], events: [] };
      throw e;
    }));
  const [activity, setActivity] = useState<Array<{ label: string; state: string }>>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // 聊天记录持久：进页恢复本人历史（后端按用户隔离落库），切页面/刷新回来还在。
  useEffect(() => {
    let alive = true;
    api.aiSteward.conversation()
      .then((r) => {
        if (!alive) return;
        const msgs = (r.conversation?.messages ?? [])
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role as "user" | "assistant", text: m.content }));
        if (msgs.length) setMessages(msgs);
      })
      .catch(() => { /* 历史没拉到不挡聊天，保留开场白 */ })
      .finally(() => { if (alive) { setHistoryLoaded(true); scrollDown(); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const clearChat = async () => {
    if (busy) return;
    if (!(await confirmDialog("清空和 AI 管家的对话记录吗？只清对话，不删客户/商机等业务数据。", { danger: true }))) return;
    try {
      await api.aiSteward.clearConversation();
      setMessages([{ role: "assistant", text: "对话已清空。想查什么、办什么，直接跟我说。" }]);
      setPendingConfirm(null);
      setActivity([]);
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: `清空失败：${err instanceof Error ? err.message : "请求失败"}` }]);
    }
  };
  const boardTodos = (todosQ.data?.todos ?? []).filter((t) => !t.done && !t.historyAt && t.status !== "completed");
  const overdueTodos = boardTodos.filter((t) => t.dueAt && new Date(t.dueAt).getTime() < Date.now());
  const activeDeals = (dealsQ.data?.deals ?? []).filter((d) => !d.archivedAt && d.stage !== "成交" && d.stage !== "丢单");
  const pipelineByCurrency = activeDeals.reduce<Record<string, number>>((acc, d) => {
    const c = (d.currency || "USD").toUpperCase(); acc[c] = (acc[c] || 0) + (d.amount || 0); return acc;
  }, {});
  const pipelineText = Object.entries(pipelineByCurrency)
    .map(([c, v]) => `${c === "USD" ? "$" : c === "CNY" ? "¥" : c + " "}${v.toLocaleString("en-US")}`).join(" / ") || "$0";
  // 管家提示词：只有 super_admin 看得到入口、才会去拉接口；其他用户一律不展示不请求。
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptDraft, setPromptDraft] = useState("");
  const [promptSaved, setPromptSaved] = useState("");
  const [promptIsCustom, setPromptIsCustom] = useState(false);
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptMsg, setPromptMsg] = useState("");
  useEffect(() => {
    if (!isSuperAdmin || !promptOpen || promptSaved) return;
    let alive = true;
    apiClient<StewardPromptState>("/api/ai-steward/prompt")
      .then((r) => {
        if (!alive) return;
        setPromptDraft(r.prompt);
        setPromptSaved(r.prompt);
        setPromptIsCustom(r.isCustom);
      })
      .catch((err) => { if (alive) setPromptMsg(err instanceof Error ? err.message : "提示词加载失败"); });
    return () => { alive = false; };
  }, [isSuperAdmin, promptOpen, promptSaved]);
  const savePrompt = async () => {
    setPromptBusy(true);
    setPromptMsg("");
    try {
      const r = await apiClient<StewardPromptState>("/api/ai-steward/prompt", {
        method: "PUT",
        body: JSON.stringify({ prompt: promptDraft }),
      });
      setPromptSaved(r.prompt);
      setPromptDraft(r.prompt);
      setPromptIsCustom(r.isCustom);
      setPromptMsg(r.message || "提示词已保存，下一次对话立即生效");
    } catch (err) {
      setPromptMsg(err instanceof Error ? err.message : "保存失败");
    } finally {
      setPromptBusy(false);
    }
  };
  const resetPrompt = async () => {
    setPromptBusy(true);
    setPromptMsg("");
    try {
      const r = await apiClient<StewardPromptState>("/api/ai-steward/prompt", { method: "DELETE" });
      setPromptSaved(r.prompt);
      setPromptDraft(r.prompt);
      setPromptIsCustom(r.isCustom);
      setPromptMsg(r.message || "已恢复默认提示词");
    } catch (err) {
      setPromptMsg(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setPromptBusy(false);
    }
  };

  const scrollDown = () => {
    requestAnimationFrame(() => {
      logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    });
  };

  const send = async (preset?: string) => {
    const value = (preset ?? text).trim();
    if (!value || busy) return;
    setText("");
    setMessages((m) => [...m, { role: "user", text: value }]);
    setBusy(true);
    scrollDown();
    try {
      const res = await api.aiSteward.chat(value);
      setActivity((a) => [{ label: value.slice(0, 24), state: res.confirmToken ? "等你确认" : "已完成" }, ...a].slice(0, 5));
      setMessages((m) => [...m, { role: "assistant", text: res.reply }]);
      if (res.confirmToken) {
        setPendingConfirm({ token: res.confirmToken, summary: res.reply, fields: res.confirmFields });
      } else if (res.needsConfirm) {
        // 后端说要确认却没给令牌：明说没执行，不留一张点不了的假卡。
        setMessages((m) => [...m, { role: "assistant", text: "这个操作没能生成确认卡，所以没有执行。请再发一次，或到对应页面手动操作。" }]);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : "请求失败";
      const text = /超时/.test(raw)
        ? "模型这次响应太慢，超时了，操作没有执行。可以再发一次；一直超时就去「AI 配置」换个响应更快的模型。"
        : `出错了：${raw}`;
      setMessages((m) => [...m, { role: "assistant", text }]);
    } finally {
      setBusy(false);
      scrollDown();
    }
  };

  const confirm = async (confirmed: boolean) => {
    if (!pendingConfirm) return;
    const token = pendingConfirm.token;
    setPendingConfirm(null);
    try {
      const res = await api.aiSteward.confirm(token, confirmed);
      setMessages((m) => [...m, { role: "assistant", text: confirmed ? res.message || "已执行。" : "已取消。" }]);
      setActivity((a) => [{ label: "确认操作", state: confirmed ? "已执行" : "已取消" }, ...a].slice(0, 5));
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: `确认失败：${err instanceof Error ? err.message : "请求失败"}` }]);
    }
    scrollDown();
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1 className="steward-title"><StewardMark />AI 管家</h1>
          <p>CRM系统管家 · 用一句话操作 CRM，危险操作会先问你再执行</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => void clearChat()} disabled={busy || !historyLoaded}>新建对话</Button>
          <Button variant="subtle" onClick={() => void clearChat()} disabled={busy || !historyLoaded}>清空记录</Button>
        </div>
      </div>

      {(notConfigured || statusFailed) && (
        <NotEnabledNotice title="AI 模型未配置，AI 管家未开通。" badge="未配置">
          {statusFailed
            ? "开通状态没查到，先按未开通处理：配好模型（或刷新重试）后才能用一句话操作 CRM，其他功能不受影响。"
            : isSuperAdmin
              ? "还没配置可用的 AI 模型，配好后才能用一句话操作 CRM，其他功能不受影响。"
              : "超级管理员还没配置 AI 模型，配好后这里会自动开通，不用你自己配；其他功能不受影响。"}
          {isSuperAdmin && <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/ai-config")}>去配置 AI 模型</button>}
        </NotEnabledNotice>
      )}
      <div className="steward-b">
      <Card>
        <div className="chat">
          <div className="chat-log" ref={logRef}>
            {messages.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                {/* 视频1 Typewriter：仅 AI 助手的最新一条回复逐字打出，旧消息直接显示全文 */}
                {m.role === "assistant" ? <StewardMarkdown text={m.text} /> : m.text}
              </div>
            ))}
            {busy && (
              <div className="chat-msg assistant" aria-live="polite">
                <span className="chat-thinking">
                  <StewardMark size={24} active />
                  <span className="steward-shimmer">思考中</span>
                  <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
                </span>
              </div>
            )}
          </div>
          {pendingConfirm && (
            <div className="steward-confirm">
              <div style={{ flex: 1, fontSize: 13, color: "var(--amber)" }}><div>{pendingConfirm.summary}（点「确认执行」才会真的做，10 分钟内有效）</div>{pendingConfirm.fields?.length ? <dl className="steward-confirm-fields">{pendingConfirm.fields.map((f)=><div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl> : null}</div>
              <Button onClick={() => confirm(true)}>确认执行</Button>
              <Button variant="subtle" onClick={() => confirm(false)}>
                取消
              </Button>
            </div>
          )}
          {messages.length <= 1 && (
            <div className="steward-suggest" aria-label="建议问法">
              {[
                { q: "帮我查一下我的待办事项", t: "查逾期待办", d: overdueTodos.length ? `${overdueTodos.length} 项已逾期，先看最久的` : `${boardTodos.length} 项待办` },
                { q: "这个月成交了多少？", t: "推进在途商机", d: isFinance ? "查本月成交" : `${activeDeals.length} 个商机在途，${pipelineText}` },
                { q: "帮我找一下上周联系过的客户", t: "找最近联系的客户", d: "按上周联系记录找" },
              ].map((x) => (
                <button key={x.q} type="button" disabled={busy || statusUnknown || notConfigured} onClick={() => void send(x.q)}>
                  <b>{x.t}</b><small>{x.d}</small>
                </button>
              ))}
            </div>
          )}
          <div className={`chat-input${busy ? " steward-beam" : ""}`}>
            <Input
              placeholder={notConfigured || statusFailed ? "AI 管家未开通，配好模型后才能发送" : statusUnknown ? "正在确认 AI 模型是否已配置…" : "输入一句话，比如：帮我找一下上周联系过的客户"}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (isPlainEnter(e)) void send();
              }}
              disabled={busy || statusUnknown || notConfigured}
            />
            <Button magnetic onClick={() => void send()} disabled={busy || !text.trim() || statusUnknown || notConfigured}>
              发送
            </Button>
          </div>
        </div>
      </Card>
      <aside className="steward-board" aria-label="今日盘面">
        <h3>今日盘面</h3>
        <div className="steward-kpi">
          <div><b>{boardTodos.length}</b><span>待办{overdueTodos.length ? ` · ${overdueTodos.length} 条逾期` : ""}</span></div>
          {!isFinance && <div><b>{activeDeals.length}</b><span>活跃商机</span></div>}
          {!isFinance && <div><b>{pipelineText}</b><span>在途金额</span></div>}
          <div><b>{customersQ.data?.customers?.length ?? "—"}</b><span>客户</span></div>
        </div>
        <h3>待你确认{pendingConfirm ? " · 1 件" : ""}</h3>
        {pendingConfirm
          ? <ul className="steward-queue"><li><div>{pendingConfirm.summary.slice(0, 60)}</div><span className="badge">10 分钟内</span></li></ul>
          : <p className="steward-empty">没有等你确认的操作。写操作会先出现在这里和对话里，你点了确认才执行。</p>}
        <h3>刚执行完</h3>
        {activity.length
          ? <ul className="steward-queue">{activity.map((a, i) => <li key={i}><div>{a.label}</div><small>{a.state}</small></li>)}</ul>
          : <p className="steward-empty">这次打开页面后还没有执行过操作。</p>}
      </aside>
      </div>

      {isSuperAdmin && (
        <Card>
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0" }}>
            <strong style={{ flex: 1 }}>管家提示词</strong>
            <span style={{ fontSize: 13, color: "var(--muted)" }}>{promptIsCustom ? "当前：自定义" : "当前：默认"}</span>
            <Button variant="subtle" onClick={() => setPromptOpen((v) => !v)}>
              {promptOpen ? "收起" : "查看 / 编辑"}
            </Button>
          </div>
          {promptOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 8 }}>
              <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                只有超级管理员能看和改。保存后下一次对话立即生效；输出格式与安全规则由系统固定在后面，改不坏。
              </p>
              <textarea
                className="input"
                rows={14}
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                disabled={promptBusy || !promptSaved}
                placeholder={promptSaved ? "" : "加载中…"}
                style={{ width: "100%", resize: "vertical", fontFamily: "inherit", lineHeight: 1.6 }}
              />
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span style={{ flex: 1, fontSize: 13, color: "var(--muted)" }}>{promptMsg}</span>
                <Button variant="subtle" onClick={resetPrompt} disabled={promptBusy || !promptIsCustom}>
                  恢复默认
                </Button>
                <Button onClick={savePrompt} disabled={promptBusy || !promptSaved || promptDraft.trim() === promptSaved.trim()}>
                  保存提示词
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
