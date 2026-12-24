/**
 * 系统日志：业务分类/敏感警告/行详情展开（变更前后、对象链接、原因、建议），
 * 日期筛选、重置、刷新时间、搜索高亮与清除。数据 GET /api/tools/logs。
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, RefreshButton, isPlainEnter } from "../components/ui";
const DateRangePicker = lazy(() => import("../components/DateRangePicker"));
import { formatShanghaiDateTime } from "../local-date";

type LogLevel = "info" | "success" | "warning" | "error";
interface LogEntry {
  id: string; level: LogLevel; category: string; action: string; message: string;
  actorName: string; createdAt: string;
  businessCategory?: string; businessCategoryLabel?: string; sensitive?: boolean; sensitiveReason?: string;
  object?: { label: string; href: string };
  changes?: Array<{ field: string; before: string; after: string }>;
  reason?: string; suggestion?: string; meta?: Record<string, unknown>;
}
const LEVEL_LABEL: Record<LogLevel, string> = { info: "信息", success: "成功", warning: "警告", error: "错误" };
const LEVEL_TONE: Record<LogLevel, "muted" | "green" | "amber" | "rose"> = { info: "muted", success: "green", warning: "amber", error: "rose" };
const BIZ: Record<string, string> = { auth: "账号与登录", permission: "权限与成员", customer: "客户与线索", deal: "商机与订单", document: "单据与审批", approval: "审批流程", shipment: "发货物流", backup: "数据备份", integration: "对接集成", file: "文件与分享", export: "数据导出", prospect: "搜客获客", skill: "智能体技能", system: "系统其他" };
const ACTION_LABEL: Record<string, string> = {
  login: "登录成功", login_failed: "登录失败", login_mfa: "二次验证登录",
  backup_create: "创建备份", backup_cancel: "取消备份", backup_download: "下载备份", backup_delete: "删除备份",
  member_create: "创建成员", member_approve: "通过成员申请", member_reject: "驳回成员申请",
  member_disable: "停用成员", member_delete: "删除成员", member_permission_change: "成员角色/状态变更",
  iam_role_permissions_replace: "角色权限变更", iam_role_update: "角色资料变更", iam_role_create: "新建角色",
  iam_role_clone: "复制角色", iam_role_disable: "停用角色", iam_member_roles_replace: "成员角色变更",
  iam_member_grants_create: "成员临时授权", iam_member_grants_revoke: "撤销临时授权",
  iam_member_create: "新建成员", iam_member_update: "成员资料变更", iam_member_delete: "删除成员",
  iam_organization_create: "新建组织节点", iam_organization_update: "组织节点变更", iam_organization_assign: "成员组织归属变更",
  prospect_outreach_batch_approved: "外联批次放行", ai_background_research: "AI 背调",
};
function Highlight({ text, kw }: { text: string; kw: string }): ReactNode {
  const k = kw.trim(); if (!k) return text;
  const i = text.toLowerCase().indexOf(k.toLowerCase()); if (i < 0) return text;
  return <>{text.slice(0, i)}<mark className="log-mark" style={{ background: "#fde68a", padding: "0 1px", borderRadius: 2 }}>{text.slice(i, i + k.length)}</mark>{text.slice(i + k.length)}</>;
}

export function Logs() {
  const [level, setLevel] = useState(""); const [biz, setBiz] = useState("");
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [keyword, setKeyword] = useState(""); const [applied, setApplied] = useState("");
  const [openId, setOpenId] = useState(""); const [refreshedAt, setRefreshedAt] = useState("");
  // 加载更多：limit 递增（后端单次上限 500）；后端 total 是截断后条数，
  // 不能当总数报，这里只报「已显示」。
  const [limit, setLimit] = useState(200);
  const params = useMemo(() => {
    const sp = new URLSearchParams();
    if (level) sp.set("level", level);
    if (biz) sp.set("businessCategory", biz);
    if (sensitiveOnly) sp.set("sensitive", "1");
    if (from) sp.set("from", from); if (to) sp.set("to", to);
    if (applied.trim()) sp.set("keyword", applied.trim());
    sp.set("limit", String(limit)); return sp.toString();
  }, [level, biz, sensitiveOnly, from, to, applied, limit]);
  const q = useQuery(`logs-${params}`, () => apiClient<{ logs: LogEntry[]; refreshedAt?: string }>(`/api/tools/logs?${params}`));
  // 加载更多换 limit 会换 query key、无缓存先闪骨架并丢滚动位置：
  // 同一筛选下先留着已显示的行，新一批回来再整表换掉。
  const filterSig = [level, biz, sensitiveOnly, from, to, applied].join("|");
  const shownRef = useRef<{ sig: string; rows: LogEntry[] }>({ sig: "", rows: [] });
  useEffect(() => { if (q.data) shownRef.current = { sig: filterSig, rows: q.data.logs }; }, [q.data, filterSig]);
  const rows = q.data?.logs ?? (shownRef.current.sig === filterSig ? shownRef.current.rows : []);
  const mayHaveMore = rows.length >= limit;
  useEffect(() => { if (q.data?.refreshedAt) setRefreshedAt(q.data.refreshedAt); }, [q.data]);
  const reset = () => { setLevel(""); setBiz(""); setSensitiveOnly(false); setFrom(""); setTo(""); setKeyword(""); setApplied(""); setOpenId(""); setLimit(200); };
  const dirty = level || biz || sensitiveOnly || from || to || applied;
  const sensitiveCount = rows.filter((r) => r.sensitive).length;

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>系统日志</h1>
          <p>{rows.length || q.data ? `已显示 ${rows.length} 条日志${mayHaveMore ? "（可能还有更多）" : ""}${sensitiveCount ? ` · 已显示中敏感动作 ${sensitiveCount} 条` : ""}` : "加载中"} · 点一行展开详情
            {refreshedAt ? ` · 上次刷新 ${formatShanghaiDateTime(refreshedAt)}` : ""}</p>
        </div>
        <RefreshButton onRefresh={async () => { const ok = await q.refetch(); setRefreshedAt(new Date().toISOString()); return ok; }} />
      </div>

      <div className="toolbar" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Select value={biz} onChange={(e) => { setBiz(e.target.value); setLimit(200); }} style={{ width: 150 }} aria-label="业务分类">
          <option value="">全部业务分类</option>
          {Object.entries(BIZ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select value={level} onChange={(e) => { setLevel(e.target.value); setLimit(200); }} style={{ width: 120 }} aria-label="级别">
          <option value="">全部级别</option>
          {(Object.keys(LEVEL_LABEL) as LogLevel[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
        </Select>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={sensitiveOnly} onChange={(e) => { setSensitiveOnly(e.target.checked); setLimit(200); }} /> 只看敏感动作
        </label>
        <Suspense fallback={<span style={{ fontSize: 13, color: "var(--muted)" }}>日期范围…</span>}>
          <DateRangePicker from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); setLimit(200); }} />
        </Suspense>
        <div style={{ position: "relative" }}>
          <Input placeholder="搜索内容、操作人、动作…" value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => { if (isPlainEnter(e)) { setApplied(keyword); setLimit(200); } }} style={{ width: 260, paddingRight: 30 }} />
          {keyword && <button type="button" aria-label="清除搜索" title="清除搜索"
            onClick={() => { setKeyword(""); setApplied(""); setLimit(200); }}
            style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", border: 0, background: "none", cursor: "pointer", color: "var(--muted)", fontSize: 16 }}>×</button>}
        </div>
        <Button variant="subtle" onClick={() => { setApplied(keyword); setLimit(200); }}>搜索</Button>
        {dirty && <Button variant="subtle" onClick={reset}>重置筛选</Button>}
      </div>

      <Card>
        {q.loading && rows.length === 0 ? <Spinner /> : q.error && rows.length === 0 ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : rows.length === 0 ? <EmptyState title="没有符合条件的日志" hint="登录、备份、权限、文件、导出、公池、审批流程、智能体技能、发货、搜客等关键动作会自动记录；可重置筛选再看。" action={dirty ? <Button variant="subtle" onClick={reset}>重置筛选</Button> : undefined} />
        : (
          <div>
            {rows.map((l) => {
              const open = openId === l.id;
              return (
                <div key={l.id} style={{ borderBottom: "1px solid var(--border)", background: l.sensitive ? "rgba(244,63,94,.05)" : undefined }}>
                  <button type="button" onClick={() => setOpenId(open ? "" : l.id)} aria-expanded={open}
                    style={{ display: "grid", gridTemplateColumns: "62px 92px 158px minmax(0, 1fr) 84px 146px 20px", gap: 12, width: "100%", textAlign: "left", background: "none", border: 0, padding: "9px 10px", cursor: "pointer", alignItems: "center", color: "inherit", font: "inherit" }}>
                    <Badge tone={LEVEL_TONE[l.level]} dot>{LEVEL_LABEL[l.level] || l.level}</Badge>
                    <span style={{ fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{l.businessCategoryLabel || BIZ[l.businessCategory || ""] || "系统其他"}</span>
                    <span style={{ fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}><Highlight text={ACTION_LABEL[l.action] || (l.action.startsWith("iam_") ? "权限变更" : l.action || "—")} kw={applied} />
                      {l.sensitive && <span className="log-sensitive" title={l.sensitiveReason} style={{ color: "#e11d48", marginLeft: 6, fontSize: 13 }}>⚠ 敏感</span>}</span>
                    <span style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><Highlight text={l.message || "—"} kw={applied} /></span>
                    <span style={{ fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}><Highlight text={l.actorName || "—"} kw={applied} /></span>
                    <span style={{ fontSize: 13, color: "var(--muted)", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{formatShanghaiDateTime(l.createdAt)}</span>
                    <span style={{ transition: "transform .25s", transform: open ? "rotate(180deg)" : "none", color: "var(--muted)" }}>▾</span>
                  </button>
                  {open && (
                    <div style={{ padding: "4px 16px 16px 84px", fontSize: 13, display: "grid", gap: 8 }}>
                      {l.sensitive && <div className="log-sensitive-box" style={{ color: "#be123c", background: "rgba(244,63,94,.08)", padding: "8px 10px", borderRadius: 8 }}>⚠ 敏感动作警告：{l.sensitiveReason}。请确认是本人有意操作。</div>}
                      <div><b>完整内容：</b><Highlight text={l.message || "—"} kw={applied} /></div>
                      <div><b>对象：</b>{l.object?.href
                        ? <a className="log-object-link" href={l.object.href} style={{ color: "var(--accent, #ea580c)" }}>{l.object.label} → 去查看</a>
                        : l.object?.label || "—"}</div>
                      {l.changes && l.changes.length > 0 ? (
                        <div><b>变更前后：</b>
                          {l.changes.map((c, i) => <div key={i} style={{ marginTop: 4 }}>{c.field}：<span style={{ color: "var(--muted)", textDecoration: "line-through" }}>{c.before}</span> → <b>{c.after}</b></div>)}
                        </div>) : <div style={{ color: "var(--muted)" }}>变更前后：这条日志未记录字段级变更（新建/登录类动作通常没有）。</div>}
                      <div><b>原因：</b>{l.reason || "未填写原因"}</div>
                      <div><b>建议：</b>{l.suggestion || "无需处理，留痕备查。"}</div>
                      <div style={{ color: "var(--muted)", fontSize: 13 }}>操作人 {l.actorName || "—"} · {formatShanghaiDateTime(l.createdAt)}（上海） · 日志编号 {l.id}</div>
                    </div>
                  )}
                </div>
              );
            })}
            {mayHaveMore && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "center", padding: "12px 8px" }}>
                {limit < 500 ? (
                  <Button variant="subtle" disabled={q.loading} onClick={() => setLimit((n) => Math.min(500, n + 200))}>
                    {q.loading ? "加载中…" : "加载更多"}
                  </Button>
                ) : (
                  <span style={{ fontSize: 13, color: "var(--muted)" }}>已显示 {rows.length} 条，达到单次上限 500 条；更早的日志请用日期/关键词筛选缩小范围。</span>
                )}
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
