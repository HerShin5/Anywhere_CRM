/**
 * AI 管家（大内总管）：自然语言对话界面。
 * 危险操作（删客户、发邮件）后端会返回 confirmToken，需要点确认才会执行。
 */
import { useRef, useState } from "react";
import { api, apiClient } from "../api";
import type { StewardMessage } from "../api";
import { Button, Card, Input, Typewriter, isPlainEnter } from "../components/ui";
import { NotEnabledNotice } from "../components/StatusNotice";
import { navigate } from "../router";
import { useQuery } from "../store";

export function AiSteward() {
  const [messages, setMessages] = useState<StewardMessage[]>([
    { role: "assistant", text: "我是大内总管。试试这样问我：\n“帮我找一下上周联系过的客户”\n“给张三发一封跟进邮件”\n“这个月成交了多少？”" },
  ]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  // 进页先探活：模型没配就标未开通并禁用输入，不假装能聊、发了才报错。
  const statusQ = useQuery("ai-steward-status", () => apiClient<{ configured: boolean }>("/api/ai-steward/status"));
  const notConfigured = statusQ.data?.configured === false;
  const statusUnknown = !statusQ.data;

  const scrollDown = () => {
    requestAnimationFrame(() => {
      logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
    });
  };

  const send = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setText("");
    setMessages((m) => [...m, { role: "user", text: value }]);
    setBusy(true);
    scrollDown();
    try {
      const res = await api.aiSteward.chat(value);
      setMessages((m) => [...m, { role: "assistant", text: res.reply }]);
      if (res.confirmToken) setPendingConfirm(res.confirmToken);
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: `出错了：${err instanceof Error ? err.message : "请求失败"}` }]);
    } finally {
      setBusy(false);
      scrollDown();
    }
  };

  const confirm = async (confirmed: boolean) => {
    if (!pendingConfirm) return;
    const token = pendingConfirm;
    setPendingConfirm(null);
    try {
      const res = await api.aiSteward.confirm(token, confirmed);
      setMessages((m) => [...m, { role: "assistant", text: confirmed ? res.message || "已执行。" : "已取消。" }]);
    } catch (err) {
      setMessages((m) => [...m, { role: "assistant", text: `确认失败：${err instanceof Error ? err.message : "请求失败"}` }]);
    }
    scrollDown();
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>AI 管家</h1>
          <p>大内总管 · 用一句话操作 CRM，危险操作会先问你再执行</p>
        </div>
      </div>

      {(notConfigured || statusQ.error || messages.some((m) => m.role === "assistant" && /未配置|未开通|没有可用模型|无可用模型|还没配置/.test(m.text))) && (
        <NotEnabledNotice title="AI 模型未配置，AI 管家未开通。" badge="未配置">
          {statusQ.error && !statusQ.data
            ? "开通状态没查到，先按未开通处理：配好模型（或刷新重试）后才能用一句话操作 CRM，其他功能不受影响。"
            : "还没配置可用的 AI 模型，配好后才能用一句话操作 CRM，其他功能不受影响。"}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("/ai-config")}>去配置 AI 模型</button>
        </NotEnabledNotice>
      )}
      <Card>
        <div className="chat">
          <div className="chat-log" ref={logRef}>
            {messages.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                {/* 视频1 Typewriter：仅 AI 助手的最新一条回复逐字打出，旧消息直接显示全文 */}
                {i === messages.length - 1 && m.role === "assistant" ? <Typewriter text={m.text} /> : m.text}
              </div>
            ))}
            {busy && <div className="chat-msg assistant">想了一下…</div>}
          </div>
          {pendingConfirm && (
            <div style={{ display: "flex", gap: 8, padding: "12px 0", borderTop: "1px solid var(--line-soft)" }}>
              <span style={{ flex: 1, fontSize: 13, color: "var(--amber)" }}>这个操作需要你确认才会执行。</span>
              <Button onClick={() => confirm(true)}>确认执行</Button>
              <Button variant="subtle" onClick={() => confirm(false)}>
                取消
              </Button>
            </div>
          )}
          <div className="chat-input">
            <Input
              placeholder={notConfigured || statusQ.error ? "AI 管家未开通，配好模型后才能发送" : statusUnknown ? "正在确认 AI 模型是否已配置…" : "输入一句话，比如：帮我找一下上周联系过的客户"}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (isPlainEnter(e)) void send();
              }}
              disabled={busy || statusUnknown || notConfigured}
            />
            <Button magnetic onClick={send} disabled={busy || !text.trim() || statusUnknown || notConfigured}>
              发送
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
