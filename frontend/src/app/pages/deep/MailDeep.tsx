/**
 * 邮件深水（大修第2件 A批）：挂在原「邮件中心」页内，模板页保留。
 * 邮箱账号同步与文件夹、邮箱检查、旅程消息、个性化与 AI 辅助、开发信发送、
 * 邮件回流追踪、发件邮箱与签名设置——全部照后端真实接口接。
 * 未绑邮箱/未配 AI/同步服务未启动时后端明确报错，界面原样显示，不假装成功。
 * 发送类动作一律先弹确认，收件人由用户填写确认。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { safeRandomUUID, useAuth } from "../../store";
import { Badge, Button, Card, EmptyState, Input, Select, Spinner , RefreshButton , useEditDirty } from "../../components/ui";
import { AccordionSection } from "../../components/Accordion";
import { confirmDialog } from "../../components/Confirm";
import { DatePicker } from "../../components/DatePicker";
import {
  CustomerSelect, DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  Unavailable, asArr, asObj, errMsg, fmtTime, s, splitList, type AnyObj,
} from "./DeepShared";

function useLoader<T>(fn: () => Promise<T>, deps: unknown[], auto = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const fnRef = useRef(fn); fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fnRef.current()); setError(""); }
    catch (e) { setError(errMsg(e, "加载失败")); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { if (auto) void reload(); }, [reload, auto]);
  return { data, error, loading, reload, setData };
}

export type MailTabKey = "inbox" | "compose" | "dev" | "tracking" | "accounts";

export function MailDeep({ tab }: { tab: MailTabKey }) {
  if (tab === "inbox") return <InboxTab />;
  if (tab === "compose") return <ComposeTab />;
  if (tab === "dev") return <DevTab />;
  if (tab === "tracking") return <TrackingTab />;
  return <AccountsTab />;
}

function useAccounts() {
  return useLoader(() => apiClient<AnyObj>("/api/mail-center/accounts"), []);
}

function InboxTab() {
  const accountsQ = useAccounts();
  const accounts = asArr(accountsQ.data?.accounts);
  const [mailboxId, setMailboxId] = useState("");
  const [folder, setFolder] = useState("");
  const [direction, setDirection] = useState("");
  const [keyword, setKeyword] = useState("");
  const [offset, setOffset] = useState(0);
  const foldersQ = useLoader(
    () => apiClient<AnyObj>(`/api/mail-center/folders${mailboxId ? `?mailboxId=${encodeURIComponent(mailboxId)}` : ""}`),
    [mailboxId],
  );
  const messagesQ = useLoader(() => {
    const params = new URLSearchParams({ limit: "30", offset: String(offset) });
    if (mailboxId) params.set("mailboxId", mailboxId);
    if (folder) params.set("folder", folder);
    if (direction) params.set("direction", direction);
    if (keyword.trim()) params.set("q", keyword.trim());
    return apiClient<AnyObj>(`/api/mail-center/messages?${params.toString()}`);
  }, [mailboxId, folder, direction, offset]);
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [journey, setJourney] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const folders = asArr(foldersQ.data?.folders);
  const messages = asArr(messagesQ.data?.messages);
  const total = Number(messagesQ.data?.total ?? messages.length);

  async function accountAct(account: AnyObj, action: "sync" | "check") {
    setBusy(s(account.id) + action); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/mail-center/accounts/${encodeURIComponent(s(account.id))}/${action}`, {
        method: "POST", body: JSON.stringify({}),
      });
      setNotice(action === "sync" ? "同步完成，刷新列表查看新邮件。" : "邮箱检查完成，结果见下方原文。");
      setJourney(r);
      await accountsQ.reload(); await messagesQ.reload(); await foldersQ.reload();
    } catch (e) {
      setError(`${errMsg(e, action === "sync" ? "同步失败" : "检查失败")}（未绑 IMAP/授权码失效/同步服务未启动时后端会明确说明）`);
    } finally { setBusy(""); }
  }
  async function syncSettings(account: AnyObj, syncEnabled: boolean, minutes: number) {
    setBusy(s(account.id) + "settings"); setError(""); setNotice("");
    try {
      await apiClient(`/api/mail-center/accounts/${encodeURIComponent(s(account.id))}/sync`, {
        method: "PATCH", body: JSON.stringify({ syncEnabled, syncIntervalMinutes: minutes }),
      });
      setNotice("同步设置已保存。");
      await accountsQ.reload();
    } catch (e) { setError(errMsg(e, "保存同步设置失败")); } finally { setBusy(""); }
  }
  async function openMessage(m: AnyObj) {
    setError("");
    try {
      const r = await apiClient<AnyObj>(`/api/mail-center/messages/${encodeURIComponent(s(m.id))}`);
      setDetail(asObj(r.message));
      setJourney(null);
    } catch (e) { setError(errMsg(e, "邮件详情加载失败")); }
  }
  async function mark(m: AnyObj, read: boolean) {
    setBusy(s(m.id) + (read ? "read" : "unread")); setError("");
    try {
      await apiClient(`/api/mail-center/messages/${encodeURIComponent(s(m.id))}/${read ? "read" : "unread"}`, {
        method: "POST", body: JSON.stringify({}),
      });
      await messagesQ.reload();
      if (detail && s(detail.id) === s(m.id)) setDetail({ ...detail, isRead: read, readAt: read ? new Date().toISOString() : "" });
    } catch (e) { setError(errMsg(e, "标记失败")); } finally { setBusy(""); }
  }
  async function loadJourney(m: AnyObj, scope: "person" | "thread") {
    setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/mail-center/journey/message/${encodeURIComponent(s(m.id))}?scope=${scope}`);
      setJourney(r);
      setNotice(scope === "thread" ? "已加载同主题往来旅程。" : "已加载与此人的往来旅程。");
    } catch (e) { setError(errMsg(e, "旅程加载失败")); }
  }

  return (
    <div className="deep-grid">
      <AccordionSection title="邮箱账号与同步" summary="同步把 IMAP 邮件拉进 CRM 并自动关联客户/线索" hideCardHead><Card title="邮箱账号与同步" sub="同步把 IMAP 邮件拉进 CRM 并自动关联客户/线索">
        <div className="deep-grid">
          <RowActions><RefreshButton small label="刷新账号" onRefresh={async () => { await accountsQ.reload(); }} /></RowActions>
          {accountsQ.loading && !accountsQ.data ? <Spinner /> : accountsQ.error ? (
            <Unavailable title="邮件中心不可用" hint={`${accountsQ.error}。后端邮件中心/发件邮箱池未就绪时这里明确显示，不会假装有账号。`} />
          ) : accounts.length === 0 ? (
            <Unavailable title="还没有绑定的邮箱" hint="到「账号与签名」绑定发件邮箱（SMTP+IMAP 授权码）后，这里会出现账号并可同步。" />
          ) : (
            <div className="deep-list">
              {accounts.map((a) => (
                <AccountRow key={s(a.id)} account={a} busy={Boolean(busy)}
                  onSync={() => accountAct(a, "sync")} onCheck={() => accountAct(a, "check")}
                  onSettings={(en, min) => syncSettings(a, en, min)} />
              ))}
            </div>
          )}
        </div>
      </Card></AccordionSection>

      <AccordionSection title="邮件列表" summary="同步进来的邮件" defaultOpen hideCardHead><Card title="邮件列表" sub={messagesQ.data ? `共 ${total} 封` : "加载中"}>
        <div className="deep-grid">
          <div className="deep-cols">
            <Field label="邮箱账号">
              <Select value={mailboxId} onChange={(e) => { setMailboxId(e.target.value); setOffset(0); }}>
                <option value="">全部账号</option>
                {accounts.map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.label || a.email)}</option>)}
              </Select>
            </Field>
            <Field label="文件夹">
              <Select value={folder} onChange={(e) => { setFolder(e.target.value); setOffset(0); }}>
                <option value="">全部文件夹</option>
                {folders.map((f) => <option key={s(f.kind)} value={s(f.kind)}>{s(f.label)}（{s(f.total)}，未读 {s(f.unread)}）</option>)}
              </Select>
            </Field>
            <Field label="方向">
              <Select value={direction} onChange={(e) => { setDirection(e.target.value); setOffset(0); }}>
                <option value="">全部</option><option value="inbound">收到的</option><option value="outbound">发出的</option>
              </Select>
            </Field>
            <Field label="搜索（主题/地址/正文）">
              <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="输入后点搜索" />
            </Field>
          </div>
          <RowActions>
            <RefreshButton small label="搜索/刷新" onRefresh={async () => { setOffset(0); await messagesQ.reload(); }} />
            <SmallButton disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 30))}>上一页</SmallButton>
            <SmallButton disabled={offset + 30 >= total} onClick={() => setOffset(offset + 30)}>下一页</SmallButton>
            <span className="deep-muted">第 {Math.floor(offset / 30) + 1} 页</span>
          </RowActions>
          <Notice text={notice} error={error || messagesQ.error || foldersQ.error} />
          {messagesQ.loading && !messagesQ.data ? <Spinner /> : messages.length === 0 ? (
            <EmptyState title="没有邮件" hint="先同步邮箱，或换文件夹/关键词。" />
          ) : (
            <div className="deep-list">
              {messages.map((m) => {
                const eng = asObj(m.engagement);
                const unread = m.isRead === false || (!m.readAt && s(m.direction) === "inbound");
                return (
                  <div key={s(m.id)} className="deep-item">
                    <div className="deep-item-head">
                      <span>
                        {unread ? <Badge tone="amber" dot>未读</Badge> : null}{" "}
                        <strong>{s(m.subject) || "（无主题）"}</strong>
                      </span>
                      <span className="deep-muted">{fmtTime(m.sentAt || m.receivedAt || m.createdAt)}</span>
                    </div>
                    <div className="deep-muted">
                      {s(m.direction) === "inbound" ? `来自 ${s(m.fromName || m.fromAddress)}` : `发给 ${s(m.toAddress || m.to)}`}
                      {s(m.folder) ? ` · ${s(m.folder)}` : ""}
                      {eng.openCount !== undefined && Number(eng.openCount) > 0 ? ` · 已打开 ${s(eng.openCount)} 次` : ""}
                      {eng.repliedAt ? " · 已回复" : ""}
                    </div>
                    {s(m.snippet) ? <div style={{ fontSize: 13 }}>{s(m.snippet)}</div> : null}
                    <RowActions>
                      <SmallButton onClick={() => openMessage(m)}>打开</SmallButton>
                      <SmallButton disabled={Boolean(busy)} onClick={() => mark(m, true)}>标已读</SmallButton>
                      <SmallButton disabled={Boolean(busy)} onClick={() => mark(m, false)}>标未读</SmallButton>
                      <SmallButton onClick={() => loadJourney(m, "person")}>与此人旅程</SmallButton>
                      <SmallButton onClick={() => loadJourney(m, "thread")}>同主题旅程</SmallButton>
                    </RowActions>
                  </div>
                );
              })}
            </div>
          )}
          {detail ? (
            <div className="deep-item">
              <div className="deep-item-head">
                <strong>{s(detail.subject) || "（无主题）"}</strong>
                <SmallButton onClick={() => setDetail(null)}>关闭详情</SmallButton>
              </div>
              <Kv rows={[
                ["发件", `${s(detail.fromName)} ${s(detail.fromAddress)}`.trim()],
                ["收件", s(detail.toAddress || detail.to)],
                ["时间", fmtTime(detail.sentAt || detail.receivedAt)],
                ["关联", s(detail.entityType) ? `${s(detail.entityType)} ${s(detail.entityId)}` : "未关联客户/线索"],
                ["打开/点击", asObj(detail.engagement).openCount !== undefined ? `${s(asObj(detail.engagement).openCount)} / ${s(asObj(detail.engagement).clickCount)}` : ""],
              ]} />
              <div style={{ whiteSpace: "pre-wrap", fontSize: 13, marginTop: 8 }}>{s(detail.bodyText || detail.snippet) || "（无正文文本）"}</div>
              <JsonView title="邮件完整原文" data={detail} />
            </div>
          ) : null}
          {journey ? <JourneyView data={journey} /> : null}
        </div>
      </Card></AccordionSection>

      <CustomerJourneyCard />
    </div>
  );
}

function AccountRow({ account, busy, onSync, onCheck, onSettings }: {
  account: AnyObj; busy: boolean;
  onSync: () => void; onCheck: () => void; onSettings: (en: boolean, min: number) => void;
}) {
  const [enabled, setEnabled] = useState(account.syncEnabled !== false);
  const [minutes, setMinutes] = useState(s(account.syncIntervalMinutes) || "60");
  useEffect(() => {
    setEnabled(account.syncEnabled !== false);
    setMinutes(s(account.syncIntervalMinutes) || "60");
  }, [account.id, account.syncEnabled, account.syncIntervalMinutes]);
  return (
    <div className="deep-item">
      <div className="deep-item-head">
        <span><strong>{s(account.label || account.email)}</strong> <span className="deep-muted">{s(account.email)}</span></span>
        <RowActions>
          <Badge tone={account.enabled === false ? "rose" : "green"} dot>{account.enabled === false ? "已停用" : "启用中"}</Badge>
          <SmallButton disabled={busy} onClick={onSync}>立即同步</SmallButton>
          <SmallButton disabled={busy} onClick={onCheck}>检查邮箱</SmallButton>
        </RowActions>
      </div>
      <Kv rows={[
        ["邮件", `共 ${s(account.totalMessages)} · 未读 ${s(account.unreadMessages)} · 收件 ${s(account.inboundMessages)} · 已关联 ${s(account.matchedMessages)}`],
        ["上次同步", fmtTime(account.lastSyncAt)],
        ["同步状态", s(account.lastSyncStatus)],
        ["同步错误", s(account.lastSyncError)],
        ["服务器", `SMTP ${s(account.smtpHost)}:${s(account.smtpPort)} · IMAP ${s(account.imapHost)}:${s(account.imapPort)}`],
      ]} />
      <RowActions>
        <label className="deep-check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> 自动同步
        </label>
        <span className="deep-muted">每</span>
        <Input type="number" value={minutes} onChange={(e) => setMinutes(e.target.value)} style={{ width: 90 }} />
        <span className="deep-muted">分钟（5–1440）</span>
        <SmallButton disabled={busy || (enabled === (account.syncEnabled !== false) && minutes === (s(account.syncIntervalMinutes) || "60"))} onClick={() => onSettings(enabled, Math.max(5, Math.min(1440, Number(minutes) || 60)))}>保存同步设置</SmallButton>
      </RowActions>
    </div>
  );
}

function JourneyView({ data }: { data: AnyObj }) {
  const events = asArr(data.events || data.messages || data.items || data.timeline);
  const stats = asObj(data.stats || data.summary);
  return (
    <div className="deep-grid">
      <strong>往来旅程</strong>
      {Object.keys(stats).length ? (
        <Kv rows={[
          ["总往来", s(stats.total)], ["收到", s(stats.inbound)], ["发出", s(stats.outbound)],
          ["回复", s(stats.replies)], ["最近回复", fmtTime(stats.lastReplyAt)],
          ["打开率", s(stats.openRate) ? `${s(stats.openRate)}%` : ""],
        ]} />
      ) : null}
      {events.length ? (
        <div className="deep-list">
          {events.map((ev, i) => (
            <div key={s(ev.id) || i} className="deep-item">
              <div className="deep-item-head">
                <span>{s(ev.subject || ev.title || ev.label || ev.type) || "往来记录"}</span>
                <span className="deep-muted">{fmtTime(ev.sentAt || ev.occurredAt || ev.createdAt)}</span>
              </div>
              <div className="deep-muted">
                {s(ev.direction)} {s(ev.fromAddress || ev.from)} {s(ev.toAddress || ev.to)}
              </div>
              {s(ev.snippet || ev.bodyText || ev.content) ? (
                <div style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{s(ev.snippet || ev.bodyText || ev.content).slice(0, 600)}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <JsonView title="旅程完整原文" data={data} />
    </div>
  );
}

function CustomerJourneyCard() {
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<AnyObj[] | null>(null);
  const [journey, setJourney] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function search() {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/mail-center/customers?q=${encodeURIComponent(keyword.trim())}`);
      setItems(asArr(r.items));
      if (!asArr(r.items).length) setNotice("没找到匹配客户/线索，换公司名或邮箱再搜。");
    } catch (e) { setError(errMsg(e, "客户速查失败")); } finally { setBusy(false); }
  }
  async function load(item: AnyObj, kind: "customer" | "journey") {
    setBusy(true); setError(""); setNotice("");
    try {
      const path = kind === "customer"
        ? `/api/mail-center/customer/${encodeURIComponent(s(item.entityType))}/${encodeURIComponent(s(item.entityId))}`
        : `/api/mail-center/journey/${encodeURIComponent(s(item.entityType))}/${encodeURIComponent(s(item.entityId))}`;
      setJourney(await apiClient<AnyObj>(path));
    } catch (e) { setError(errMsg(e, "加载失败")); } finally { setBusy(false); }
  }
  return (
    <AccordionSection title="客户邮件旅程速查" summary="按公司/联系人/邮箱找客户，看完整往来" hideCardHead><Card title="客户邮件旅程速查" sub="按公司/联系人/邮箱找客户，看完整往来">
      <div className="deep-grid">
        <RowActions>
          <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="公司名 / 联系人 / 邮箱" style={{ width: 280 }} />
          <SmallButton onClick={search} disabled={busy}>{busy ? "查找中…" : "查找"}</SmallButton>
        </RowActions>
        <Notice text={notice} error={error} />
        {items?.length ? (
          <div className="deep-list">
            {items.map((item, i) => (
              <div key={s(item.entityId) || i} className="deep-item">
                <div className="deep-item-head">
                  <span><strong>{s(item.company)}</strong> <span className="deep-muted">{s(item.contact)} · {s(item.email)} · {s(item.entityType) === "lead" ? "线索" : "客户"}</span></span>
                  <RowActions>
                    <SmallButton disabled={busy} onClick={() => load(item, "customer")}>往来概览</SmallButton>
                    <SmallButton disabled={busy} onClick={() => load(item, "journey")}>完整旅程</SmallButton>
                  </RowActions>
                </div>
                <Kv rows={[
                  ["邮件数", s(item.totalMessages ?? item.messageCount ?? asObj(item.stats).total)],
                  ["最近往来", fmtTime(item.lastAt || item.lastMessageAt)],
                ]} />
              </div>
            ))}
          </div>
        ) : null}
        {journey ? <JourneyView data={journey} /> : null}
      </div>
    </Card></AccordionSection>
  );
}

function ComposeTab() {
  const accountsQ = useAccounts();
  const accounts = asArr(accountsQ.data?.accounts);
  const templatesQ = useLoader(() => apiClient<AnyObj>("/api/mail-templates"), []);
  const templates = asArr(templatesQ.data?.templates);
  const [form, setForm] = useState({ mailboxId: "", to: "", cc: "", bcc: "", subject: "", content: "" });
  const [attachments, setAttachments] = useState<Array<{ filename: string; contentBase64: string; contentType: string }>>([]);
  const [templateId, setTemplateId] = useState("");
  const [variables, setVariables] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [assist, setAssist] = useState({ action: "polish", lang: "", messageId: "" });
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [aiResult, setAiResult] = useState<AnyObj | null>(null);

  useEffect(() => {
    if (!form.mailboxId && accounts.length) setForm((f) => ({ ...f, mailboxId: s(accounts[0].id) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts.length]);

  async function onFiles(files: FileList | null) {
    if (!files?.length) { setAttachments([]); return; }
    setBusy("attachments"); setError(""); setNotice(`已选 ${files.length} 个附件，正在读取…`);
    try {
    const list: typeof attachments = [];
    for (const file of [...files]) {
      const buf = await file.arrayBuffer();
      let binary = "";
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      list.push({ filename: file.name, contentBase64: btoa(binary), contentType: file.type || "" });
    }
    setAttachments(list);
    setNotice(`已选 ${list.length} 个附件：${list.map((x) => x.filename).join("、")}（总大小上限 12MB，后端会校验）。`);
    } catch (e) { setError(errMsg(e, "附件读取失败")); } finally { setBusy(""); }
  }

  async function renderTemplate() {
    if (!templateId) { setError("先选一个模板。"); return; }
    setBusy("render"); setError(""); setNotice("");
    try {
      const vars: Record<string, string> = {};
      for (const line of variables.split("\n")) {
        const eq = line.indexOf("=");
        if (eq > 0) vars[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
      const r = await apiClient<AnyObj>(`/api/mail-templates/${encodeURIComponent(templateId)}/render`, {
        method: "POST", body: JSON.stringify({ variables: vars, customerId: customerId.trim() }),
      });
      setForm((f) => ({ ...f, subject: s(r.subject) || f.subject, content: s(r.body) || f.content }));
      setNotice("模板已渲染填入下方，检查后发送。未提供的变量会保留 {{变量}} 原样。");
    } catch (e) { setError(errMsg(e, "模板渲染失败")); } finally { setBusy(""); }
  }

  async function personalize() {
    if (!form.to.trim()) { setError("千人千面需要先填收件人邮箱（后端按邮箱匹配客户/线索并引用背调）。"); return; }
    setBusy("personalize"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/mail-center/personalize", {
        method: "POST",
        body: JSON.stringify({ to: form.to, subject: form.subject, content: form.content, lang: "", entityType: "", entityId: "" }),
      });
      setAiResult(r);
      if (r.pending) {
        setNotice(s(r.message) || "背调任务后台进行中，稍后再点一次千人千面。");
      } else if (s(r.text)) {
        setForm((f) => ({ ...f, content: s(r.text) }));
        const research = asObj(r.research);
        setNotice(`个性化正文已生成${s(r.company) ? `（匹配 ${s(r.company)}）` : "（未匹配到客户，按通用口径）"}${research.ran ? "，本次新跑了背调" : research.reused ? "，引用了已有背调" : ""}。检查后发送。`);
      }
    } catch (e) {
      setError(`${errMsg(e, "个性化生成失败")}（AI 未配置/本机 CLI 不可用时后端会明确报错）`);
    } finally { setBusy(""); }
  }

  async function runAssist() {
    if (!form.content.trim() && !assist.messageId.trim()) { setError("AI 助手需要正文素材：先在下方写/粘贴内容，或填邮件 ID。"); return; }
    setBusy("assist"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/mail-center/assist", {
        method: "POST",
        body: JSON.stringify({ action: assist.action, text: form.content, subject: form.subject, messageId: assist.messageId.trim(), lang: assist.lang }),
      });
      setAiResult(r);
      if (s(r.text)) {
        setForm((f) => ({ ...f, content: s(r.text) }));
        setNotice(`AI 助手已处理（${s(r.model) || "模型"}），结果已填入正文，检查后发送。正文会交给本机 CLI 模型处理。`);
      }
    } catch (e) {
      setError(`${errMsg(e, "AI 助手失败")}（AI 未配置/本机 CLI 不可用时后端会明确报错）`);
    } finally { setBusy(""); }
  }

  async function send() {
    if (!form.mailboxId) { setError("没有可用发件邮箱，先到「账号与签名」绑定。"); return; }
    if (!await confirmDialog(`确定用所选邮箱把邮件发给 ${form.to} 吗？发送后不可撤回。`)) return;
    setBusy("send"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/mail-center/send", {
        method: "POST",
        body: JSON.stringify({ ...form, html: "", attachments, inReplyTo: "", references: "" }),
      });
      setNotice("邮件已发送，副本已归档到已发送，回流追踪可见。");
      setAiResult(r);
      setAttachments([]);
    } catch (e) {
      setError(`${errMsg(e, "发送失败")}（邮箱停用/授权码失效时后端会明确说明）`);
    } finally { setBusy(""); }
  }

  return (
    <Card title="写邮件" sub="选发件邮箱发送；可套模板、千人千面、AI 润色/翻译/续写">
      <div className="deep-grid">
        {accountsQ.error ? <Unavailable title="邮件中心不可用" hint={accountsQ.error} />
          : accounts.length === 0 && !accountsQ.loading ? <Unavailable title="还没有发件邮箱" hint="先到「账号与签名」绑定邮箱，再回来写信。" /> : null}
        <div className="deep-cols">
          <Field label="发件邮箱 *">
            <Select value={form.mailboxId} onChange={(e) => setForm({ ...form, mailboxId: e.target.value })}>
              <option value="">选择邮箱…</option>
              {accounts.map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.label || a.email)}（{s(a.email)}）{a.enabled === false ? "·已停用" : ""}</option>)}
            </Select>
          </Field>
          <Field label="收件人 *"><Input value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} placeholder="name@company.com（多个逗号分隔）" /></Field>
          <Field label="抄送"><Input value={form.cc} onChange={(e) => setForm({ ...form, cc: e.target.value })} /></Field>
          <Field label="密送"><Input value={form.bcc} onChange={(e) => setForm({ ...form, bcc: e.target.value })} /></Field>
        </div>
        <Field label="主题 *"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
        <Field label="正文 *"><textarea className="input" rows={12} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="写正文，或先套模板 / 用 AI 生成再改" /></Field>
        <Field label="附件（合计 ≤12MB）"><input type="file" multiple onChange={(e) => void onFiles(e.target.files)} /></Field>
        {attachments.length ? <div className="deep-muted">附件：{attachments.map((a) => a.filename).join("、")}</div> : null}

        <details className="deep-json">
          <summary>套用邮件模板（变量渲染）</summary>
          <div className="deep-grid" style={{ marginTop: 8 }}>
            <div className="deep-cols">
              <Field label="模板">
                <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">选择模板…</option>
                  {templates.map((t) => <option key={s(t.id)} value={s(t.id)}>{s(t.name)}</option>)}
                </Select>
              </Field>
              <Field label="关联客户（选填，自动填变量）"><CustomerSelect value={customerId} onChange={setCustomerId} /></Field>
            </div>
            <Field label="变量（每行 变量名=值）"><textarea className="input" rows={3} value={variables} onChange={(e) => setVariables(e.target.value)} placeholder={"company=Acme\ncontact=John"} /></Field>
            <div><SmallButton onClick={renderTemplate} disabled={Boolean(busy)}>渲染并填入</SmallButton></div>
            {templatesQ.error ? <Notice error={`模板加载失败：${templatesQ.error}`} /> : null}
          </div>
        </details>

        <div className="deep-cols">
          <Field label="AI 助手动作">
            <Select value={assist.action} onChange={(e) => setAssist({ ...assist, action: e.target.value })}>
              <option value="draft">根据素材写邮件</option><option value="summarize">总结要点</option>
              <option value="polish">润色</option><option value="continue">续写</option>
              <option value="translate">中英互译</option><option value="optimize">地道商务英语</option>
            </Select>
          </Field>
          <Field label="语言（选填）">
            <Select value={assist.lang} onChange={(e) => setAssist({ ...assist, lang: e.target.value })}>
              <option value="">自动</option><option value="zh">中文</option><option value="en">英文</option>
            </Select>
          </Field>
          <Field label="或填已有邮件 ID（读那封处理）"><Input value={assist.messageId} onChange={(e) => setAssist({ ...assist, messageId: e.target.value })} /></Field>
        </div>
        <RowActions>
          <SmallButton onClick={personalize} disabled={Boolean(busy) || accounts.length === 0 || !form.content.trim()} title={accounts.length === 0 ? "先绑定发件邮箱" : !form.content.trim() ? "先写正文素材" : undefined}>{busy === "personalize" ? "生成中（可能约1分钟）…" : "千人千面（按客户背调改写）"}</SmallButton>
          <SmallButton onClick={runAssist} disabled={Boolean(busy) || (!form.content.trim() && !assist.messageId.trim())} title={!form.content.trim() && !assist.messageId.trim() ? "先写正文或填邮件 ID" : undefined}>{busy === "assist" ? "AI 处理中…" : "AI 助手处理正文"}</SmallButton>
        </RowActions>
        <Notice text={notice} error={error} />
        <div>
          <Button className="deep-btn" onClick={send} disabled={Boolean(busy) || accounts.length === 0 || !form.mailboxId || !form.to.trim() || !form.subject.trim() || !form.content.trim()}>
            {busy === "send" ? "发送中…" : accounts.length === 0 ? "先绑定邮箱" : "发送邮件"}
          </Button>
        </div>
        {aiResult ? <JsonView title="AI/发送结果原文" data={aiResult} /> : null}
      </div>
    </Card>
  );
}

function DevTab() {
  const { user } = useAuth();
  const [entity, setEntity] = useState({ entityType: "lead", entityId: "" });
  const [draftOpts, setDraftOpts] = useState({ tone: "professional", scenario: "first_touch", goal: "", useAi: true, requireAi: false });
  const [form, setForm] = useState({ to: "", subject: "", body: "", nextFollowAt: "" });
  const [journey, setJourney] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [meta, setMeta] = useState<AnyObj | null>(null);

  async function genDraft() {
    if (!entity.entityId.trim()) { setError("先填对象 ID（线索/客户/搜客候选的 ID，可在对应列表页查看）。"); return; }
    setBusy("draft"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/development-email/draft", {
        method: "POST",
        body: JSON.stringify({
          entityType: entity.entityType, entityId: entity.entityId.trim(), tone: draftOpts.tone,
          scenario: draftOpts.scenario, goal: draftOpts.goal, requireAi: draftOpts.requireAi,
          useResearch: true, useAi: draftOpts.useAi,
        }),
      });
      const draft = asObj(r.draft);
      setMeta(r);
      setForm((f) => ({ ...f, to: s(draft.to) || f.to, subject: s(draft.subject) || f.subject, body: s(draft.body) || f.body }));
      const readiness = asObj(r.readiness);
      setNotice(`草稿已生成（${s(draft.engine) || "模板"}）${readiness.aiReady === false ? "；AI 未配置，本次用基础模板" : ""}。`);
    } catch (e) {
      setError(`${errMsg(e, "生成草稿失败")}${draftOpts.requireAi ? "（已勾选必须 AI，未配置会明确拦截）" : ""}`);
    } finally { setBusy(""); }
  }
  async function sendDev() {
    if (!await confirmDialog(`确定把开发信发给 ${form.to} 吗？发送后不可撤回。`)) return;
    setBusy("send"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/development-email/send", {
        method: "POST",
        body: JSON.stringify({
          entityType: entity.entityType, entityId: entity.entityId.trim(), to: form.to.trim(),
          subject: form.subject.trim(), body: form.body, nextFollowAt: form.nextFollowAt,
          requestId: safeRandomUUID(),
        }),
      });
      setMeta(r);
      setNotice("开发信已发送并落档，回流追踪可见打开/回复。");
    } catch (e) {
      setError(`${errMsg(e, "发送失败")}（发件邮箱/公司资料未配置时后端会明确说明）`);
    } finally { setBusy(""); }
  }
  async function loadJourney(kind: "overview" | "draft" | "journey") {
    setBusy(kind); setError(""); setNotice("");
    try {
      const path = kind === "overview"
        ? "/api/outreach-journey/overview?scope=self"
        : `/api/outreach-journey${kind === "draft" ? "/draft" : ""}?entityType=${encodeURIComponent(entity.entityType === "prospect" ? "prospect_candidate" : entity.entityType)}&entityId=${encodeURIComponent(entity.entityId.trim())}`;
      if (kind !== "overview" && !entity.entityId.trim()) { setError("先填对象 ID。"); return; }
      setJourney(await apiClient<AnyObj>(path));
    } catch (e) { setError(errMsg(e, "旅程加载失败")); } finally { setBusy(""); }
  }
  async function sendJourney() {
    if (!await confirmDialog(`确定按开发信旅程给 ${form.to} 发送吗？发送后不可撤回。`)) return;
    setBusy("journey-send"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/outreach-journey/send", {
        method: "POST",
        body: JSON.stringify({
          entityType: entity.entityType === "prospect" ? "prospect_candidate" : entity.entityType,
          entityId: entity.entityId.trim(), requestId: safeRandomUUID(),
          to: form.to.trim(), subject: form.subject.trim(), body: form.body,
        }),
      });
      setMeta(r);
      setNotice("已按旅程发送下一封，阶段与触达已更新。");
    } catch (e) { setError(errMsg(e, "旅程发送失败")); } finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <AccordionSection title="开发信（按对象生成并发送）" summary="线索/客户/搜客候选，生成草稿并发送" defaultOpen hideCardHead><Card title="开发信（按对象生成并发送）" sub="线索/客户/搜客候选；草稿引用背调与当前阶段，AI 未配置自动退回模板并明示">
        <div className="deep-grid">
          <div className="deep-cols">
            <Field label="对象类型">
              <Select value={entity.entityType} onChange={(e) => setEntity({ ...entity, entityType: e.target.value })}>
                <option value="lead">线索</option><option value="customer">客户</option><option value="prospect">搜客候选</option>
              </Select>
            </Field>
            <Field label="对象 ID *"><Input value={entity.entityId} onChange={(e) => setEntity({ ...entity, entityId: e.target.value })} /></Field>
            <Field label="语气"><Select value={draftOpts.tone} onChange={(e) => setDraftOpts({ ...draftOpts, tone: e.target.value })}><option value="professional">专业</option><option value="concise">简洁</option><option value="warm">亲切</option></Select></Field>
            <Field label="场景"><Select value={draftOpts.scenario} onChange={(e) => setDraftOpts({ ...draftOpts, scenario: e.target.value })}>
              <option value="first_touch">首次触达</option><option value="daily_contact">日常跟进</option>
              <option value="holiday_greeting">节日问候</option><option value="new_product">新品介绍</option><option value="custom_goal">自定义目标</option>
            </Select></Field>
            <Field label="本次目标（选填）"><Input value={draftOpts.goal} onChange={(e) => setDraftOpts({ ...draftOpts, goal: e.target.value })} /></Field>
            <label className="deep-check"><input type="checkbox" checked={draftOpts.useAi} onChange={(e) => setDraftOpts({ ...draftOpts, useAi: e.target.checked })} /> 用 AI 写</label>
            <label className="deep-check"><input type="checkbox" checked={draftOpts.requireAi} onChange={(e) => setDraftOpts({ ...draftOpts, requireAi: e.target.checked })} /> 必须 AI（未配置就报错，不用模板）</label>
          </div>
          <RowActions>
            <SmallButton onClick={genDraft} disabled={Boolean(busy) || !entity.entityId.trim()} title={!entity.entityId.trim() ? "先填对象 ID" : undefined}>{busy === "draft" ? "生成中…" : "生成开发信草稿"}</SmallButton>
            <SmallButton onClick={() => loadJourney("overview")} disabled={Boolean(busy)}>开发信总览（我的）</SmallButton>
            <SmallButton onClick={() => loadJourney("journey")} disabled={Boolean(busy)}>该对象旅程</SmallButton>
            <SmallButton onClick={() => loadJourney("draft")} disabled={Boolean(busy)}>旅程下一封草稿</SmallButton>
          </RowActions>
          <div className="deep-cols">
            <Field label="收件邮箱 *"><Input value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
            <Field label="主题 *"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
            <Field label="下次跟进（选填）"><DatePicker value={form.nextFollowAt} onChange={(v) => setForm({ ...form, nextFollowAt: v })} /></Field>
          </div>
          <Field label="正文 *"><textarea className="input" rows={10} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
          <Notice text={notice} error={error} />
          <RowActions>
            <Button className="deep-btn" onClick={sendDev} disabled={Boolean(busy) || !form.to.trim() || !form.subject.trim() || form.body.trim().length < 10}>
              {busy === "send" ? "发送中…" : "发送开发信"}
            </Button>
            <SmallButton onClick={sendJourney} disabled={Boolean(busy) || !form.to.trim() || !form.subject.trim() || !form.body.trim()}>
              按旅程发送下一封
            </SmallButton>
          </RowActions>
          {meta ? <JsonView title="草稿依据/发送结果原文" data={meta} /> : null}
          {journey ? <JourneyView data={journey} /> : null}
        </div>
      </Card></AccordionSection>
      {user?.role === "super_admin" && <OutreachPlansCard />}
    </div>
  );
}

function OutreachPlansCard() {
  const q = useLoader(() => apiClient<AnyObj>("/api/outreach-plans?limit=30"), []);
  const [form, setForm] = useState({ name: "", countries: "", keyword: "", maxTargets: "50", dailyLimit: "20", stepIntervalHours: "72", startHour: "9", endHour: "11", rotate: "0" });
  const [preview, setPreview] = useState<AnyObj | null>(null);
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const plans = asArr(q.data?.plans);
  const summary = asObj(q.data?.summary);

  async function previewTargets() {
    setBusy("preview"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/outreach-plans/preview", {
        method: "POST", body: JSON.stringify({ countries: splitList(form.countries), keyword: form.keyword }),
      });
      setPreview(r);
      setNotice("目标预览已生成（符合条件的候选数见下方）。");
    } catch (e) { setError(errMsg(e, "预览失败")); } finally { setBusy(""); }
  }
  async function create() {
    if (!form.name.trim()) { setError("方案名称必填。"); return; }
    const targetCount = preview ? Number((preview as AnyObj).total ?? (preview as AnyObj).count ?? NaN) : NaN;
    if (!await confirmDialog(`确定创建自动发送方案「${form.name.trim()}」吗？${Number.isFinite(targetCount) ? `预览命中 ${targetCount} 个目标。` : "还没预览目标，命中数未知。"}创建后后台会按规则持续投递，可随时暂停/停止。`)) return;
    setBusy("create"); setError(""); setNotice("");
    try {
      const created = await apiClient<AnyObj>("/api/outreach-plans", {
        method: "POST",
        body: JSON.stringify({
          name: form.name.trim(),
          target: { countries: splitList(form.countries), keyword: form.keyword, maxTargets: Number(form.maxTargets) || 50, mode: "rules", entries: [] },
          policy: {
            dailyLimit: Number(form.dailyLimit) || 20, stepIntervalHours: Number(form.stepIntervalHours) || 72,
            sendWindowStartHour: Number(form.startHour) || 9, sendWindowEndHour: Number(form.endHour) || 11,
            stopOnReply: true, rotateMailboxEvery: Number(form.rotate) || 0, autoResearch: true,
          },
        }),
      });
      setNotice("自动发送方案已创建。");
      const createdPlan = created.plan as AnyObj | undefined;
      if (createdPlan) q.setData((prev: AnyObj | null) => prev ? { ...prev, plans: [createdPlan, ...asArr(prev.plans).filter((x) => s(x.id) !== s(createdPlan.id))] } : prev);
      await q.reload();
    } catch (e) { setError(errMsg(e, "创建方案失败（无发送权限时后端会明确拦截）")); } finally { setBusy(""); }
  }
  async function control(plan: AnyObj, action: "pause" | "resume" | "stop" | "delete") {
    const label = { pause: "暂停", resume: "恢复", stop: "停止", delete: "删除" }[action];
    if (!await confirmDialog(`确定${label}方案「${s(plan.name)}」吗？`, { danger: action === "delete" || action === "stop" })) return;
    setBusy(s(plan.id) + action); setError(""); setNotice("");
    try {
      if (action === "delete") {
        await apiClient(`/api/outreach-plans/${encodeURIComponent(s(plan.id))}`, { method: "DELETE" });
      } else {
        await apiClient(`/api/outreach-plans/${encodeURIComponent(s(plan.id))}/control`, {
          method: "POST", body: JSON.stringify({ action }),
        });
      }
      setNotice(`方案已${label}。`);
      const nextStatus = { pause: "paused", resume: "active", stop: "stopped", delete: "" }[action];
      q.setData((prev: AnyObj | null) => prev ? { ...prev, plans: asArr(prev.plans).filter((x) => action !== "delete" || s(x.id) !== s(plan.id)).map((x) => s(x.id) === s(plan.id) ? { ...x, status: nextStatus } : x) } : prev);
      await q.reload();
    } catch (e) { setError(errMsg(e, "方案操作失败")); } finally { setBusy(""); }
  }
  async function loadDetail(plan: AnyObj) {
    try { setDetail(await apiClient<AnyObj>(`/api/outreach-plans/${encodeURIComponent(s(plan.id))}`)); }
    catch (e) { setError(errMsg(e, "方案详情加载失败")); }
  }

  return (
    <AccordionSection title="自动发送方案" summary="按规则持续取候选投递，可预览/暂停/恢复/停止" hideCardHead><Card title="自动发送方案" sub="按国家/关键词规则持续取候选投递；可预览目标、暂停/恢复/停止">
      <div className="deep-grid">
        <Notice text={notice} error={error || q.error} />
        {Object.keys(summary).length ? (
          <Kv rows={[["累计已发", s(summary.sent)], ["打开", `${s(summary.opened)}（${s(summary.openRate)}%）`], ["回复", s(summary.replied)], ["退信", s(summary.bounced)]]} />
        ) : null}
        <div className="deep-cols">
          <Field label="方案名称 *"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="目标国家（逗号分隔）"><Input value={form.countries} onChange={(e) => setForm({ ...form, countries: e.target.value })} /></Field>
          <Field label="关键词"><Input value={form.keyword} onChange={(e) => setForm({ ...form, keyword: e.target.value })} /></Field>
          <Field label="最多目标数"><Input type="number" value={form.maxTargets} onChange={(e) => setForm({ ...form, maxTargets: e.target.value })} /></Field>
          <Field label="每日上限"><Input type="number" value={form.dailyLimit} onChange={(e) => setForm({ ...form, dailyLimit: e.target.value })} /></Field>
          <Field label="步骤间隔（小时）"><Input type="number" value={form.stepIntervalHours} onChange={(e) => setForm({ ...form, stepIntervalHours: e.target.value })} /></Field>
          <Field label="窗口开始（时）"><Input type="number" value={form.startHour} onChange={(e) => setForm({ ...form, startHour: e.target.value })} /></Field>
          <Field label="窗口结束（时）"><Input type="number" value={form.endHour} onChange={(e) => setForm({ ...form, endHour: e.target.value })} /></Field>
          <Field label="每几封轮换发件邮箱（0=不轮换）"><Input type="number" value={form.rotate} onChange={(e) => setForm({ ...form, rotate: e.target.value })} /></Field>
        </div>
        <RowActions>
          <SmallButton onClick={previewTargets} disabled={Boolean(busy)}>预览符合目标</SmallButton>
          <Button className="deep-btn" onClick={create} disabled={Boolean(busy)}>{busy === "create" ? "创建中…" : "创建自动发送方案"}</Button>
          <RefreshButton small label="刷新方案" onRefresh={async () => { await q.reload(); }} />
        </RowActions>
        {preview ? <Kv rows={[["命中目标", s(preview.total ?? preview.count ?? asArr(preview.targets ?? preview.items).length)], ["样例", asArr(preview.targets ?? preview.items ?? preview.sample).slice(0, 5).map((i) => s(i.company || i.name || i.email)).filter(Boolean).join("、") || "—"]]} /> : null}
        {q.loading && !q.data ? <Spinner /> : plans.length === 0 ? (
          <EmptyState title="还没有自动发送方案" hint="填好规则先预览目标，再创建。" />
        ) : (
          <div className="deep-list">
            {plans.map((p) => {
              const progress = asObj(p.progress);
              const eng = asObj(p.engagement);
              return (
                <div key={s(p.id)} className="deep-item">
                  <div className="deep-item-head">
                    <span><strong>{s(p.name)}</strong></span>
                    <RowActions>
                      <StatusBadge value={p.status} />
                      <SmallButton onClick={() => loadDetail(p)}>详情</SmallButton>
                      {s(p.status) === "paused" ? <SmallButton disabled={Boolean(busy)} onClick={() => control(p, "resume")}>恢复</SmallButton>
                        : s(p.status) !== "stopped" && s(p.status) !== "completed" ? <SmallButton disabled={Boolean(busy)} onClick={() => control(p, "pause")}>暂停</SmallButton> : null}
                      {s(p.status) !== "stopped" && s(p.status) !== "completed" ? <SmallButton danger disabled={Boolean(busy)} onClick={() => control(p, "stop")}>停止</SmallButton> : null}
                      <SmallButton danger disabled={Boolean(busy)} onClick={() => control(p, "delete")}>删除</SmallButton>
                    </RowActions>
                  </div>
                  <Kv rows={[
                    ["进度", progress.total !== undefined ? `${s(progress.sent ?? progress.done)}/${s(progress.total)}` : ""],
                    ["效果", eng.sent !== undefined ? `已发 ${s(eng.sent)} · 打开 ${s(eng.opened)}（${s(eng.openRate)}%）· 回复 ${s(eng.replied)}` : ""],
                    ["创建", fmtTime(p.createdAt)],
                  ]} />
                  {asArr(p.recentItems).length ? (
                    <div className="deep-muted">
                      最近：{asArr(p.recentItems).map((i) => `${s(i.company)}（${s(i.status)}）`).join("、")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {detail ? <JsonView title="方案详情原文" data={detail} /> : null}
      </div>
    </Card></AccordionSection>
  );
}

function TrackingTab() {
  const { user } = useAuth();
  const [entityType, setEntityType] = useState("");
  const logsQ = useLoader(
    () => apiClient<AnyObj>(`/api/outbound-emails?limit=100${entityType ? `&entityType=${encodeURIComponent(entityType)}` : ""}`),
    [entityType],
  );
  const replyQ = useLoader(() => apiClient<AnyObj>("/api/development-email/reply-stats?days=90"), []);
  const alertsQ = useLoader(() => apiClient<AnyObj>("/api/outbound-emails/alerts"), []);
  const configQ = useLoader(() => apiClient<AnyObj>("/api/email-tracking/config"), []);
  const [baseUrl, setBaseUrl] = useState("");
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [messageIdInput, setMessageIdInput] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const logs = asArr(logsQ.data?.logs);
  const tracking = asObj(logsQ.data?.tracking);
  const config = asObj(configQ.data?.config);

  useEffect(() => { if (s(config.baseUrl)) setBaseUrl(s(config.baseUrl)); }, [config.baseUrl]);

  async function stats(log: AnyObj, kind: "open-stats" | "click-stats" | "engagement") {
    setBusy(s(log.id) + kind); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/outbound-emails/${encodeURIComponent(s(log.id))}/${kind}`);
      setDetail(r);
      setNotice(kind === "open-stats" ? "打开统计已加载。" : kind === "click-stats" ? "点击统计已加载。" : "综合互动已加载。");
    } catch (e) { setError(errMsg(e, "统计加载失败")); } finally { setBusy(""); }
  }
  async function byMessageId() {
    if (!messageIdInput.trim()) { setError("填邮件 Message-ID 再查。"); return; }
    setBusy("msgid"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/outbound-emails/${encodeURIComponent(messageIdInput.trim())}`);
      setDetail(r);
      setNotice("已找到该发送记录与触达。");
    } catch (e) { setError(errMsg(e, "未找到该邮件记录")); } finally { setBusy(""); }
  }
  async function saveConfig() {
    setBusy("config"); setError(""); setNotice("");
    try {
      await apiClient("/api/email-tracking/config", { method: "PUT", body: JSON.stringify({ baseUrl: baseUrl.trim() }) });
      setNotice("追踪域名已保存（仅平台超级管理员可改；生产必须 https）。");
      await configQ.reload(); await logsQ.reload();
    } catch (e) { setError(errMsg(e, "保存追踪域名失败")); } finally { setBusy(""); }
  }

  const reply = asObj(replyQ.data);
  return (
    <div className="deep-grid">
      <AccordionSection title="打开预警" summary="打开未回复/退信/久未打开" defaultOpen hideCardHead><Card title="打开预警" sub="客户打开没回趁热跟，退信高先停查名单">
        {alertsQ.loading && !alertsQ.data ? <Spinner /> : asArr(alertsQ.data?.alerts).length === 0
          ? <EmptyState compact title="暂时没预警" hint="发过带追踪的开发信后，打开未回复、退信率、久未打开会出现在这里。" />
          : <div className="deep-list">{asArr(alertsQ.data?.alerts).map((a, i) => (
              <div key={i} className="deep-item"><strong>{s(a.title)}</strong><div className="deep-muted">{s(a.detail)}</div></div>))}
              {asArr(alertsQ.data?.hot).slice(0, 5).map((h) => (
                <div key={s(h.id)} className="deep-item">已打开 {s(h.openCount)} 次 · {s(h.to)}<div className="deep-muted">{s(h.subject)}</div></div>))}
            </div>}
      </Card></AccordionSection>

      <AccordionSection title="回流总览" summary="打开/点击/回复/退信追踪" defaultOpen hideCardHead><Card title="回流总览" sub="打开/点击靠追踪像素与链接，回复/退信靠收信监听">
        <div className="deep-grid">
          <Kv rows={[
            ["追踪状态", tracking.enabled === false ? "未启用（打开/点击不会被记录）" : s(tracking.status || tracking.message) || (Object.keys(tracking).length ? "已启用" : "")],
            ["追踪域名", s(config.baseUrl) || s(tracking.baseUrl) || "未配置（用系统默认/未配置时打开统计为空）"],
            ["近90天开发信", reply.total !== undefined || reply.sent !== undefined ? `已发 ${s(reply.sent ?? reply.total)} · 回复 ${s(reply.replied ?? reply.replies)} · 回复率 ${s(reply.replyRate)}%` : ""],
          ]} />
          {replyQ.error ? <Notice error={`回复统计加载失败：${replyQ.error}`} /> : null}
          {Object.keys(reply).length ? <JsonView title="回复统计原文" data={reply} /> : null}
          {user?.role === "super_admin" && (<>
          <div className="deep-cols">
            <Field label="追踪域名（https，超级管理员）" hint="邮件里的打开像素/点击链接走这个域名">
              <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://crm.example.com" />
            </Field>
          </div>
          </>)}
          <RowActions>
            {user?.role === "super_admin" && <SmallButton onClick={saveConfig} disabled={busy === "config" || baseUrl.trim() === s(config.baseUrl)}>保存追踪域名</SmallButton>}
            <RefreshButton small label="刷新追踪数据" onRefresh={async () => { await Promise.all([logsQ.reload(), replyQ.reload(), configQ.reload()]); }} />
          </RowActions>
          <Notice text={notice} error={error || logsQ.error || configQ.error} />
        </div>
      </Card></AccordionSection>

      <AccordionSection title="已发邮件回流" summary="已发邮件的回流明细" hideCardHead><Card title="已发邮件回流" sub={logsQ.data ? `共 ${s(logsQ.data.total)} 条` : "加载中"}>
        <div className="deep-grid">
          <div className="deep-cols">
            <Field label="对象类型">
              <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
                <option value="">全部</option><option value="customer">客户</option>
                <option value="lead">线索</option><option value="prospect">搜客候选</option>
              </Select>
            </Field>
            <Field label="按 Message-ID 查">
              <Input value={messageIdInput} onChange={(e) => setMessageIdInput(e.target.value)} placeholder="<...@domain>" />
            </Field>
          </div>
          <RowActions><SmallButton onClick={byMessageId} disabled={busy === "msgid"}>查询该邮件</SmallButton></RowActions>
          {logsQ.loading && !logsQ.data ? <Spinner /> : logs.length === 0 ? (
            <EmptyState title="还没有已发记录" hint="发过开发信/邮件后，打开、点击、回复、退信会出现在这里。" />
          ) : (
            <div className="deep-list">
              {logs.map((log) => (
                <div key={s(log.id)} className="deep-item">
                  <div className="deep-item-head">
                    <span><strong>{s(log.subject) || "（无主题）"}</strong> <span className="deep-muted">→ {s(log.to || log.recipient || log.toAddress)}</span></span>
                    <RowActions>
                      <StatusBadge value={log.dispatchStatus || log.status || "sent"} />
                      {Number(log.openCount) > 0 ? <Badge tone="green">打开 {s(log.openCount)}</Badge> : null}
                      {Number(log.clickCount) > 0 ? <Badge tone="green">点击 {s(log.clickCount)}</Badge> : null}
                      {log.repliedAt ? <Badge tone="green">已回复</Badge> : null}
                      {log.bouncedAt ? <Badge tone="rose">已退信</Badge> : null}
                    </RowActions>
                  </div>
                  <Kv rows={[
                    ["发送", fmtTime(log.sentAt || log.createdAt)],
                    ["来源", s(log.source)], ["对象", s(log.entityType) ? `${s(log.entityType)} ${s(log.entityId)}` : ""],
                    ["首次打开", fmtTime(log.firstOpenedAt || log.openedAt)],
                    ["回复时间", fmtTime(log.repliedAt)], ["退信时间", fmtTime(log.bouncedAt)],
                  ]} />
                  <RowActions>
                    <SmallButton disabled={Boolean(busy)} onClick={() => stats(log, "open-stats")}>打开统计</SmallButton>
                    <SmallButton disabled={Boolean(busy)} onClick={() => stats(log, "click-stats")}>点击统计</SmallButton>
                    <SmallButton disabled={Boolean(busy)} onClick={() => stats(log, "engagement")}>综合互动</SmallButton>
                  </RowActions>
                </div>
              ))}
            </div>
          )}
          {detail ? <JsonView title="统计/记录原文" data={detail} /> : null}
        </div>
      </Card></AccordionSection>
    </div>
  );
}

const EMPTY_MAILBOX = {
  id: "", label: "", email: "", fromName: "", smtpHost: "", smtpPort: "465", smtpSecure: true,
  smtpUser: "", smtpPassword: "", imapHost: "", imapPort: "993", imapUser: "", imapPassword: "",
  signature: "", dailyLimit: "", enabled: true,
};

function AccountsTab() {
  const boxesQ = useLoader(() => apiClient<AnyObj>("/api/sender-mailboxes"), []);
  const profileQ = useLoader(() => apiClient<AnyObj>("/api/profile"), []);
  const [form, setForm] = useState({ ...EMPTY_MAILBOX });
  const mailboxFormDirty = useEditDirty(form.id || null, form);
  const [signature, setSignature] = useState("");
  const [signatureBoxId, setSignatureBoxId] = useState("");
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<AnyObj | null>(null);
  const boxes = asArr(boxesQ.data?.mailboxes);
  const user = asObj(profileQ.data?.user);
  const [binding, setBinding] = useState<AnyObj | null>(null);

  useEffect(() => {
    if (Object.keys(user).length && !binding) {
      setBinding({
        outboundEmail: s(user.outboundEmail), emailSenderName: s(user.emailSenderName),
        emailSignature: s(user.emailSignature), smtpHost: s(user.smtpHost),
        smtpPort: s(user.smtpPort) || "465", smtpSecure: user.smtpSecure !== false,
        smtpUser: s(user.smtpUser), smtpPassword: "", imapHost: s(user.imapHost),
        imapPort: s(user.imapPort) || "993", imapSecure: user.imapSecure !== false,
        imapUser: s(user.imapUser), imapPassword: "", inboundSyncEnabled: Boolean(user.inboundSyncEnabled),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileQ.data]);

  function editBox(box: AnyObj) {
    setForm({
      id: s(box.id), label: s(box.label), email: s(box.email), fromName: s(box.fromName),
      smtpHost: s(box.smtpHost), smtpPort: s(box.smtpPort) || "465", smtpSecure: box.smtpSecure !== false,
      smtpUser: s(box.smtpUser), smtpPassword: "", imapHost: s(box.imapHost),
      imapPort: s(box.imapPort) || "993", imapUser: s(box.imapUser), imapPassword: "",
      signature: s(box.signature), dailyLimit: s(box.dailyLimit), enabled: box.enabled !== false,
    });
    setNotice("已填入表单，授权码留空表示保留原值。");
  }
  function mailboxBody() {
    return {
      label: form.label, email: form.email.trim(), fromName: form.fromName,
      smtpHost: form.smtpHost.trim(), smtpPort: Number(form.smtpPort) || 465, smtpSecure: form.smtpSecure,
      smtpUser: form.smtpUser.trim(), ...(form.smtpPassword ? { smtpPassword: form.smtpPassword } : {}),
      imapHost: form.imapHost.trim(), imapPort: Number(form.imapPort) || 993,
      imapUser: form.imapUser.trim(), imapPassword: form.imapPassword,
      signature: form.signature,
      ...(form.dailyLimit ? { dailyLimit: Number(form.dailyLimit) } : {}),
      enabled: form.enabled,
    };
  }
  async function saveBox() {
    if (!form.id && !form.smtpPassword) { setError("新建发件邮箱必须填 SMTP 授权码。"); return; }
    setBusy("save-box"); setError(""); setNotice("");
    try {
      if (form.id) {
        await apiClient(`/api/sender-mailboxes/${encodeURIComponent(form.id)}`, { method: "PUT", body: JSON.stringify(mailboxBody()) });
        setNotice("发件邮箱已更新。");
      } else {
        await apiClient("/api/sender-mailboxes", { method: "POST", body: JSON.stringify(mailboxBody()) });
        setNotice("发件邮箱已绑定，可在收件箱同步、写信时选用。");
      }
      setForm({ ...EMPTY_MAILBOX });
      await boxesQ.reload();
    } catch (e) { setError(errMsg(e, "保存发件邮箱失败")); } finally { setBusy(""); }
  }
  async function testConnection() {
    setBusy("test-conn"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/mail-center/test-connection", {
        method: "POST",
        body: JSON.stringify({
          mailboxId: form.id, email: form.email.trim(), password: form.smtpPassword,
          smtpHost: form.smtpHost.trim(), smtpPort: Number(form.smtpPort) || 465,
          imapHost: form.imapHost.trim(), imapPort: Number(form.imapPort) || 993,
        }),
      });
      setResult(r);
      setNotice("连接测试完成，结果见下方（不发信、不写库）。");
    } catch (e) {
      setError(`${errMsg(e, "连接测试失败")}（只允许公网标准邮件端口 465/587/993/143）`);
    } finally { setBusy(""); }
  }
  async function boxAct(box: AnyObj, action: "test" | "delete") {
    if (action === "delete" && !await confirmDialog(`确定删除发件邮箱 ${s(box.email)} 吗？已同步邮件不受影响。`, { danger: true })) return;
    if (action === "test" && !await confirmDialog(`确定用 ${s(box.email)} 发一封测试邮件到 ${testTo.trim() || s(box.email)} 吗？`)) return;
    setBusy(s(box.id) + action); setError(""); setNotice("");
    try {
      if (action === "delete") {
        await apiClient(`/api/sender-mailboxes/${encodeURIComponent(s(box.id))}`, { method: "DELETE" });
        setNotice("发件邮箱已删除。");
      } else {
        const r = await apiClient<AnyObj>(`/api/sender-mailboxes/${encodeURIComponent(s(box.id))}/test`, {
          method: "POST", body: JSON.stringify({ to: testTo.trim() }),
        });
        setResult(r);
        setNotice(`测试邮件已发送到 ${s(r.to)}。`);
      }
      await boxesQ.reload();
    } catch (e) { setError(errMsg(e, "操作失败")); } finally { setBusy(""); }
  }
  async function saveSignature() {
    if (!signatureBoxId) { setError("先选要改签名的邮箱。"); return; }
    setBusy("signature"); setError(""); setNotice("");
    try {
      await apiClient(`/api/sender-mailboxes/${encodeURIComponent(signatureBoxId)}/signature`, {
        method: "PATCH", body: JSON.stringify({ signature }),
      });
      setNotice("签名尾缀已保存，之后用该邮箱发信会自动带上。");
      await boxesQ.reload();
    } catch (e) { setError(errMsg(e, "保存签名失败")); } finally { setBusy(""); }
  }
  async function saveBinding() {
    if (!binding) return;
    setBusy("binding"); setError(""); setNotice("");
    try {
      await apiClient("/api/profile/email-binding", {
        method: "PATCH",
        body: JSON.stringify({
          outboundEmail: s(binding.outboundEmail), emailSenderName: s(binding.emailSenderName),
          emailSignature: s(binding.emailSignature), smtpHost: s(binding.smtpHost),
          smtpPort: Number(binding.smtpPort) || 465, smtpSecure: Boolean(binding.smtpSecure),
          smtpUser: s(binding.smtpUser), smtpPassword: s(binding.smtpPassword),
          imapHost: s(binding.imapHost), imapPort: Number(binding.imapPort) || 993,
          imapSecure: Boolean(binding.imapSecure), imapUser: s(binding.imapUser),
          imapPassword: s(binding.imapPassword), inboundSyncEnabled: Boolean(binding.inboundSyncEnabled),
        }),
      });
      setNotice("主发件邮箱绑定已保存（授权码留空保留原值）。");
      await profileQ.reload();
    } catch (e) { setError(errMsg(e, "保存绑定失败")); } finally { setBusy(""); }
  }
  async function profileAct(action: "test-email" | "inbound-test" | "inbound-sync" | "domain-auth") {
    if (action === "test-email" && !await confirmDialog(`确定发测试邮件到 ${testTo.trim() || s(user.outboundEmail) || "主发件邮箱"} 吗？`)) return;
    setBusy(action); setError(""); setNotice("");
    try {
      const path = {
        "test-email": "/api/profile/test-email",
        "inbound-test": "/api/profile/inbound-mail/test",
        "inbound-sync": "/api/profile/inbound-mail/sync",
        "domain-auth": "/api/profile/email-domain-authentication",
      }[action];
      const r = await apiClient<AnyObj>(path, action === "domain-auth"
        ? {}
        : { method: "POST", body: JSON.stringify(action === "test-email" ? { to: testTo.trim() } : {}) });
      setResult(r);
      setNotice({
        "test-email": "测试邮件已发送。", "inbound-test": "IMAP 连接正常。",
        "inbound-sync": "收信同步完成。", "domain-auth": "域名认证（SPF/DKIM/DMARC）检查完成，见下方。",
      }[action]);
      await profileQ.reload();
    } catch (e) {
      setError(`${errMsg(e, "操作失败")}（未完整配置 SMTP/IMAP 时后端会明确说明缺什么）`);
    } finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <AccordionSection title="发件邮箱池" summary="写信/批次轮换/收件同步都用这里的账号" defaultOpen hideCardHead><Card title="发件邮箱池" sub="最多 10 个；写信/批次轮换/收件同步都用这里的账号">
        <div className="deep-grid">
          <Notice text={notice} error={error || boxesQ.error} />
          {boxesQ.loading && !boxesQ.data ? <Spinner /> : boxes.length === 0 ? (
            <Unavailable title="还没有发件邮箱" hint="在下方表单绑定第一个邮箱（SMTP 授权码必填，IMAP 填了才能同步收件）。" />
          ) : (
            <div className="deep-list">
              {boxes.map((box) => (
                <div key={s(box.id)} className="deep-item">
                  <div className="deep-item-head">
                    <span><strong>{s(box.label || box.email)}</strong> <span className="deep-muted">{s(box.email)} · {s(box.fromName)}</span></span>
                    <RowActions>
                      <Badge tone={box.enabled === false ? "rose" : "green"} dot>{box.enabled === false ? "停用" : "启用"}</Badge>
                      <SmallButton onClick={() => editBox(box)}>编辑</SmallButton>
                      <SmallButton disabled={Boolean(busy)} onClick={() => boxAct(box, "test")}>发测试邮件</SmallButton>
                      <SmallButton danger disabled={Boolean(busy)} onClick={() => boxAct(box, "delete")}>删除</SmallButton>
                    </RowActions>
                  </div>
                  <Kv rows={[
                    ["SMTP", `${s(box.smtpHost)}:${s(box.smtpPort)}${box.hasSmtpPassword ? " · 授权码已存" : " · 无授权码"}`],
                    ["IMAP", s(box.imapHost) ? `${s(box.imapHost)}:${s(box.imapPort)}${box.hasImapPassword ? " · 授权码已存" : ""}` : "未配置（不能同步收件）"],
                    ["签名", s(box.signature)],
                    ["每日上限", s(box.dailyLimit)],
                    ["DKIM", box.hasDkimPrivateKey ? `已配置（${s(box.dkimDomain)} / ${s(box.dkimSelector)}）` : "未配置"],
                  ]} />
                </div>
              ))}
            </div>
          )}
          <div className="deep-cols">
            <Field label="测试收件地址（留空发给邮箱自己）"><Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" /></Field>
          </div>
          <strong>{form.id ? "编辑发件邮箱" : "绑定新发件邮箱"}</strong>
          <div className="deep-cols">
            <Field label="备注名"><Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="例如：主发件邮箱" /></Field>
            <Field label="邮箱 *"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="发件人姓名"><Input value={form.fromName} onChange={(e) => setForm({ ...form, fromName: e.target.value })} /></Field>
            <Field label="SMTP 服务器 *"><Input value={form.smtpHost} onChange={(e) => setForm({ ...form, smtpHost: e.target.value })} placeholder="smtp.example.com" /></Field>
            <Field label="SMTP 端口"><Input type="number" value={form.smtpPort} onChange={(e) => setForm({ ...form, smtpPort: e.target.value })} /></Field>
            <label className="deep-check"><input type="checkbox" checked={form.smtpSecure} onChange={(e) => setForm({ ...form, smtpSecure: e.target.checked })} /> SMTP 加密（465 开 / 587 关）</label>
            <Field label="SMTP 账号 *"><Input value={form.smtpUser} onChange={(e) => setForm({ ...form, smtpUser: e.target.value })} /></Field>
            <Field label={form.id ? "SMTP 授权码（留空保留）" : "SMTP 授权码 *"}><Input type="password" autoComplete="new-password" value={form.smtpPassword} onChange={(e) => setForm({ ...form, smtpPassword: e.target.value })} /></Field>
            <Field label="IMAP 服务器（同步收件用）"><Input value={form.imapHost} onChange={(e) => setForm({ ...form, imapHost: e.target.value })} placeholder="imap.example.com" /></Field>
            <Field label="IMAP 端口"><Input type="number" value={form.imapPort} onChange={(e) => setForm({ ...form, imapPort: e.target.value })} /></Field>
            <Field label="IMAP 账号"><Input value={form.imapUser} onChange={(e) => setForm({ ...form, imapUser: e.target.value })} /></Field>
            <Field label="IMAP 授权码"><Input type="password" autoComplete="new-password" value={form.imapPassword} onChange={(e) => setForm({ ...form, imapPassword: e.target.value })} /></Field>
            <Field label="每日发送上限（选填）"><Input type="number" value={form.dailyLimit} onChange={(e) => setForm({ ...form, dailyLimit: e.target.value })} /></Field>
            <label className="deep-check"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> 启用该邮箱</label>
          </div>
          <Field label="签名尾缀"><textarea className="input" rows={3} value={form.signature} onChange={(e) => setForm({ ...form, signature: e.target.value })} placeholder={"Best regards,\nYour Name | Company"} /></Field>
          <RowActions>
            <Button className="deep-btn" onClick={saveBox} disabled={Boolean(busy) || !mailboxFormDirty}>{busy === "save-box" ? "保存中…" : form.id ? "保存修改" : "绑定邮箱"}</Button>
            <SmallButton onClick={testConnection} disabled={Boolean(busy)}>{busy === "test-conn" ? "测试中…" : "测试连接（不发信）"}</SmallButton>
            {form.id ? <SmallButton onClick={() => setForm({ ...EMPTY_MAILBOX })}>取消编辑</SmallButton> : null}
          </RowActions>
          <div className="deep-cols">
            <Field label="快速改签名：选邮箱">
              <Select value={signatureBoxId} onChange={(e) => {
                setSignatureBoxId(e.target.value);
                const box = boxes.find((b) => s(b.id) === e.target.value);
                setSignature(box ? s(box.signature) : "");
              }}>
                <option value="">选择邮箱…</option>
                {boxes.map((b) => <option key={s(b.id)} value={s(b.id)}>{s(b.email)}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="新签名尾缀"><textarea className="input" rows={3} value={signature} onChange={(e) => setSignature(e.target.value)} /></Field>
          <div><SmallButton onClick={saveSignature} disabled={busy === "signature" || !signatureBoxId || signature === s(boxes.find((b) => s(b.id) === signatureBoxId)?.signature)}>只保存签名</SmallButton></div>
        </div>
      </Card></AccordionSection>

      <AccordionSection title="主发件邮箱绑定（账号级）" summary="开发信默认发件身份" hideCardHead><Card title="主发件邮箱绑定（账号级）" sub="开发信默认发件身份；与上方邮箱池独立，首次进邮件中心会自动登记进池">
        <div className="deep-grid">
          {profileQ.error ? <Notice error={`账号加载失败：${profileQ.error}`} /> : null}
          <Kv rows={[
            ["当前主邮箱", s(user.outboundEmail) || "未绑定"],
            ["发件人", s(user.emailSenderName)],
            ["SMTP 授权码", user.hasSmtpPassword ? "已存" : "未存"],
            ["IMAP 授权码", user.hasImapPassword ? "已存" : "未存"],
            ["收信监听", user.inboundSyncEnabled ? "已开启" : "未开启"],
            ["上次收信同步", fmtTime(user.lastInboundSyncAt)],
            ["收信同步错误", s(user.lastInboundSyncError)],
          ]} />
          {binding ? (
            <>
              <div className="deep-cols">
                <Field label="主发件邮箱"><Input value={s(binding.outboundEmail)} onChange={(e) => setBinding({ ...binding, outboundEmail: e.target.value })} /></Field>
                <Field label="发件人姓名"><Input value={s(binding.emailSenderName)} onChange={(e) => setBinding({ ...binding, emailSenderName: e.target.value })} /></Field>
                <Field label="SMTP 服务器"><Input value={s(binding.smtpHost)} onChange={(e) => setBinding({ ...binding, smtpHost: e.target.value })} /></Field>
                <Field label="SMTP 端口"><Input type="number" value={s(binding.smtpPort)} onChange={(e) => setBinding({ ...binding, smtpPort: e.target.value })} /></Field>
                <Field label="SMTP 账号"><Input value={s(binding.smtpUser)} onChange={(e) => setBinding({ ...binding, smtpUser: e.target.value })} /></Field>
                <Field label="SMTP 授权码（留空保留）"><Input type="password" autoComplete="new-password" value={s(binding.smtpPassword)} onChange={(e) => setBinding({ ...binding, smtpPassword: e.target.value })} /></Field>
                <Field label="IMAP 服务器"><Input value={s(binding.imapHost)} onChange={(e) => setBinding({ ...binding, imapHost: e.target.value })} /></Field>
                <Field label="IMAP 端口"><Input type="number" value={s(binding.imapPort)} onChange={(e) => setBinding({ ...binding, imapPort: e.target.value })} /></Field>
                <Field label="IMAP 账号"><Input value={s(binding.imapUser)} onChange={(e) => setBinding({ ...binding, imapUser: e.target.value })} /></Field>
                <Field label="IMAP 授权码（留空保留）"><Input type="password" autoComplete="new-password" value={s(binding.imapPassword)} onChange={(e) => setBinding({ ...binding, imapPassword: e.target.value })} /></Field>
                <label className="deep-check"><input type="checkbox" checked={Boolean(binding.smtpSecure)} onChange={(e) => setBinding({ ...binding, smtpSecure: e.target.checked })} /> SMTP 加密</label>
                <label className="deep-check"><input type="checkbox" checked={Boolean(binding.imapSecure)} onChange={(e) => setBinding({ ...binding, imapSecure: e.target.checked })} /> IMAP 加密</label>
                <label className="deep-check"><input type="checkbox" checked={Boolean(binding.inboundSyncEnabled)} onChange={(e) => setBinding({ ...binding, inboundSyncEnabled: e.target.checked })} /> 开启收信监听（回复/退信回流）</label>
              </div>
              <Field label="默认签名"><textarea className="input" rows={3} value={s(binding.emailSignature)} onChange={(e) => setBinding({ ...binding, emailSignature: e.target.value })} /></Field>
            </>
          ) : <Spinner />}
          <RowActions>
            <Button className="deep-btn" onClick={saveBinding} disabled={Boolean(busy) || !binding || (binding !== null && s(binding.outboundEmail) === s(user.outboundEmail) && s(binding.emailSenderName) === s(user.emailSenderName) && s(binding.emailSignature) === s(user.emailSignature) && s(binding.smtpHost) === s(user.smtpHost) && s(binding.smtpPort) === (s(user.smtpPort) || "465") && Boolean(binding.smtpSecure) === (user.smtpSecure !== false) && s(binding.smtpUser) === s(user.smtpUser) && !s(binding.smtpPassword) && s(binding.imapHost) === s(user.imapHost) && s(binding.imapPort) === (s(user.imapPort) || "993") && Boolean(binding.imapSecure) === (user.imapSecure !== false) && s(binding.imapUser) === s(user.imapUser) && !s(binding.imapPassword) && Boolean(binding.inboundSyncEnabled) === Boolean(user.inboundSyncEnabled))}>{busy === "binding" ? "保存中…" : "保存主邮箱绑定"}</Button>
            <SmallButton disabled={Boolean(busy)} onClick={() => profileAct("test-email")}>发测试邮件</SmallButton>
            <SmallButton disabled={Boolean(busy)} onClick={() => profileAct("inbound-test")}>测试 IMAP 连接</SmallButton>
            <SmallButton disabled={Boolean(busy)} onClick={() => profileAct("inbound-sync")}>立即同步收信</SmallButton>
            <SmallButton disabled={Boolean(busy)} onClick={() => profileAct("domain-auth")}>检查域名认证 SPF/DKIM/DMARC</SmallButton>
          </RowActions>
          {result ? <JsonView title="检查/测试结果原文" data={result} /> : null}
        </div>
      </Card></AccordionSection>
    </div>
  );
}
