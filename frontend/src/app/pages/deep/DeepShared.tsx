/**
 * 深水功能共享小件（大修第2件 A批：搜客深水 + 邮件深水）。
 * 样式在 app.css 的 .deep-* 一节：扁平、细边框、无立体阴影；
 * 按钮一律 border-style:solid 写死（全站 Tailwind 关了 preflight，
 * button 默认 border-style 不是 solid，不写死边框会消失/变 outset）。
 */
import { useEffect, useRef, type ReactNode } from "react";
import { useToast } from "../../components/Toast";
import { confirmDialog } from "../../components/Confirm";
import { subscribeCacheInvalidated } from "../../query-cache";
import { Badge, Button, Select } from "../../components/ui";
import { formatShanghaiDateTime } from "../../local-date";
import { statusLabel } from "../../labels";

export type AnyObj = Record<string, unknown>;

export function asObj(v: unknown): AnyObj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as AnyObj) : {};
}
export function asArr(v: unknown): AnyObj[] {
  return Array.isArray(v) ? v.map((x) => asObj(x)) : [];
}
export function s(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}
/** 全站时间只换算一次：统一按上海时间显示（后端给 UTC ISO，这里转上海）。 */
export function fmtTime(v: unknown): string {
  return formatShanghaiDateTime(s(v));
}
export function splitList(v: string): string[] {
  return v.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
}
export function errMsg(e: unknown, fallback = "操作失败"): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** 状态徽章：成功绿、进行中琥珀、失败/取消红、其余灰。 */
export function StatusBadge({ value }: { value: unknown }) {
  const t = s(value) || "—";
  const label = t === "—" ? t : statusLabel(t);
  const tone = /succeed|success|completed|done|ready|active|approved|sent|ok|verified|contactable|replied|opened|clicked/i.test(t)
    ? "green"
    : /fail|error|cancel|rejected|excluded|bounced|blocked|disabled|invalid/i.test(t)
      ? "rose"
      : /running|queued|pending|paused|draft|preview|processing|scheduled|waiting/i.test(t)
        ? "amber"
        : "muted";
  return <Badge tone={tone} dot>{label}</Badge>;
}

/**
 * 敏感键脱敏（Kv 键值行与 JsonView 原始返回共用同一口径）：
 * 键名像密码/令牌/密钥的字段一律打码再展示。后端返回里混进
 * password/token/secret/apiKey 等明文时，平铺行和折叠区都不能把
 * 明文摊在页面上（截图/录屏即泄露）。
 */
const SENSITIVE_KEY = /password|passwd|pwd|token|secret|api[-_]?key|access[-_]?key|private[-_]?key|authorization|cookie|credential|share[-_]?code|verification[-_]?code|密码|令牌|密钥|秘钥|私钥|授权码|验证码|凭据/i;
const SECRET_VALUE = /^gj_mcp_|^Bearer\s+\S+/i;
/** Kv 里不是秘密本身的状态/计数说法，不打码（否则「密码：已设密码」「Token 用量：123」也被误伤）。 */
const SAFE_KV_VALUE = /^(已设密码|无密码|已设置|未设置|已配置|未配置|已隐藏|•••已隐藏|是|否|有|无|—)$/;
const COUNT_KV_KEY = /用量|usage|count|数量|次数|total/i;
const COUNT_KV_VALUE = /^[\d,.\s]+(入|出|个|次)?(\s*\/\s*[\d,.\s]+(入|出|个|次)?)?$/;

function kvDisplayValue(key: string, value: ReactNode): ReactNode {
  if (typeof value === "string" && SECRET_VALUE.test(value.trim())) return "•••已隐藏";
  if (!SENSITIVE_KEY.test(key) || COUNT_KV_KEY.test(key)) return value;
  if (typeof value === "string" && (SAFE_KV_VALUE.test(value.trim()) || COUNT_KV_VALUE.test(value.trim()))) {
    return value;
  }
  return "•••已隐藏";
}

/** 键值行：深水接口返回字段多，先把关键字段平铺，完整原文放 JsonView 折叠。敏感键先脱敏。 */
export function Kv({ rows }: { rows: Array<[string, ReactNode]> }) {
  const shown = rows.filter(([, v]) => v !== "" && v !== null && v !== undefined);
  if (!shown.length) return null;
  return (
    <dl className="deep-kv">
      {shown.map(([k, v], i) => (
        <div key={`${k}-${i}`} className="deep-kv-row">
          <dt>{k}</dt>
          <dd>{kvDisplayValue(k, v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function redactSensitive(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") {
    // 值本身长得像密钥明文（gj_mcp_ 前缀 / Bearer 令牌）也打码，不依赖键名。
    if (SECRET_VALUE.test(value.trim())) return "•••已隐藏";
    return value;
  }
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[循环引用]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => redactSensitive(item, seen));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) && item !== null && item !== undefined && item !== ""
        ? "•••已隐藏"
        : redactSensitive(item, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** 完整返回原文（折叠）：字段没在界面上逐个画时，也能核对后端真给了什么，不假装。敏感字段先脱敏。 */
export function JsonView({ title = "高级信息（原始返回）", data }: { title?: string; data: unknown }) {
  if (data === null || data === undefined) return null;
  let text = "";
  try {
    text = JSON.stringify(redactSensitive(data, new WeakSet()), null, 2);
  } catch {
    text = String(data);
  }
  if (text.length > 30000) text = `${text.slice(0, 30000)}\n…（太长已截断显示，后端数据未改动）`;
  return (
    <details className="deep-json">
      <summary>{title}</summary>
      <pre>{text}</pre>
    </details>
  );
}

export function DeepTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: Array<{ key: T; label: string }>;
  value: T;
  onChange: (k: T) => void;
}) {
  return (
    <div className="deep-tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          className={`deep-tab${value === t.key ? " is-active" : ""}`}
          onClick={() => onChange(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="deep-field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function Notice({ text, error }: { text?: string; error?: string }) {
  const toast = useToast();
  const seen = useRef("");
  useEffect(() => {
    const msg = error || text || "";
    if (msg && msg !== seen.current) { seen.current = msg; if (error) toast.error(msg); else toast.success(msg); }
    if (!msg) seen.current = "";
  }, [text, error, toast]);
  if (error) return <p className="deep-notice is-error" role="alert">{error}</p>;
  if (text) return <p className="deep-notice" role="status">{text}</p>;
  return null;
}

/** 未配置/不可用的明确状态：不假装成功，告诉用户缺什么、去哪配。 */
export function Unavailable({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="deep-unavailable">
      <strong>{title}</strong>
      {hint ? <span>{hint}</span> : null}
    </div>
  );
}

export function RowActions({ children }: { children: ReactNode }) {
  return <span className="deep-actions">{children}</span>;
}

export function SmallButton(props: React.ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }) {
  const { danger, ...rest } = props;
  return <Button variant={danger ? "danger" : "subtle"} className="btn-sm deep-btn" {...rest} />;
}

/* ===== C批共享：加载器 / 下载 / 原始上传 / 分片上传 ===== */
import { useCallback, useState } from "react";
import { apiClient, getCsrfToken } from "../../api";
import { safeRandomUUID } from "../../store";

export function useLoader<T>(fn: () => Promise<T>, deps: unknown[], auto = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(auto);
  const fnRef = useRef(fn); fnRef.current = fn;
  const seqRef = useRef(0);
  const reload = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    try { const next = await fnRef.current(); if (seq === seqRef.current) { setData(next); setError(""); } }
    catch (e) { if (seq === seqRef.current) setError(errMsg(e, "加载失败")); }
    finally { if (seq === seqRef.current) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { if (auto) void reload(); }, [reload, auto]);
  useEffect(() => subscribeCacheInvalidated(() => { if (auto) void reload(); }), [reload, auto]);
  return { data, error, loading, reload, setData };
}

/** 客户选择器（巡检 C 批：手填客户 ID 改下拉，选不到就如实说）。 */
export function CustomerSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  // 封顶 100：客户上万时下拉全量拉取会拖慢整页；超量时如实提示。
  const q = useLoader(() => apiClient<{ customers: AnyObj[]; total: number }>("/api/customers?scope=team&page=1&pageSize=100"), []);
  const customers = asArr(q.data?.customers);
  const truncated = (q.data?.total ?? 0) > customers.length;
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{q.loading ? "客户加载中…" : q.error ? "客户列表读不到（无权限或服务未开通）" : "— 请选择客户 —"}</option>
      {truncated && <option value="" disabled>客户较多，仅显示前 {customers.length} 个（共 {q.data?.total}）</option>}
      {customers.map((c) => (
        <option key={s(c.id)} value={s(c.id)}>
          {s(c.company) || s(c.name) || "未命名客户"}{s(c.country) ? `（${s(c.country)}）` : ""}
        </option>
      ))}
    </Select>
  );
}

/** 成员选择器（手填用户 ID 改下拉）。 */
export function MemberSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const q = useLoader(() => apiClient<{ accounts: AnyObj[] }>("/api/accounts"), []);
  const members = asArr(q.data?.accounts);
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{q.loading ? "成员加载中…" : q.error ? "成员列表读不到（无权限）" : "— 请选择成员 —"}</option>
      {members.map((m) => (
        <option key={s(m.id)} value={s(m.id)}>
          {s(m.name) || s(m.email) || "未命名成员"}
        </option>
      ))}
    </Select>
  );
}

export function fmtSize(bytes: unknown): string {
  const n = Number(bytes || 0);
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function dispositionName(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* fallthrough */ } }
  const plain = header.match(/filename="?([^";]+)"?/i);
  if (plain) { try { return decodeURIComponent(plain[1]); } catch { return plain[1]; } }
  return fallback;
}

/** 带 CSRF 的文件下载（导出 Excel/ZIP/PDF 等 POST 接口）：失败时把后端 message 抛出来，不下载假文件。 */
export async function downloadViaApi(path: string, init: RequestInit, fallbackName: string): Promise<{ name: string; skipped: string }> {
  const csrf = getCsrfToken();
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      ...(csrf ? { "x-csrf-token": csrf } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: `下载失败（${res.status}）` })) as { message?: string };
    throw new Error(body.message || `下载失败（${res.status}）`);
  }
  const blob = await res.blob();
  const name = dispositionName(res.headers.get("content-disposition"), fallbackName);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { name, skipped: res.headers.get("x-skipped-count") || "" };
}

/** 原始字节上传（单据导入分析、文件新版本等 octet-stream 接口），返回 JSON。 */
export async function uploadRaw<T>(path: string, file: File, extraHeaders: Record<string, string> = {}): Promise<T> {
  const csrf = getCsrfToken();
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent(file.name),
      "x-file-type": file.type || "application/octet-stream",
      ...(csrf ? { "x-csrf-token": csrf } : {}),
      ...extraHeaders,
    },
    body: file,
  });
  const body = await res.json().catch(() => ({})) as { message?: string };
  if (!res.ok) throw new Error(body.message || `上传失败（${res.status}）`);
  return body as T;
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

/**
 * 分片上传（POST /api/files/uploads 建会话 → PUT chunks/:index → POST complete）。
 * 同 clientToken 复用会话，断网重试不重传已到分片；进度按已确认分片算。
 */
export async function chunkedUpload(
  file: File,
  onProgress?: (pct: number, note: string) => void,
  kind = "other",
): Promise<AnyObj> {
  const clientToken = safeRandomUUID();
  const created = await apiClient<AnyObj>("/api/files/uploads", {
    method: "POST",
    body: JSON.stringify({ fileName: file.name, size: file.size, clientToken, kind }),
  });
  if (created.file) return asObj(created.file);
  const session = asObj(created.session);
  const sessionId = s(session.id);
  const chunkSize = Number(session.chunkSize || 0);
  const totalChunks = Number(session.totalChunks || 0);
  if (!sessionId || !chunkSize || !totalChunks) throw new Error("上传会话创建失败，后端未返回分片参数");
  const received = new Set<number>(Array.isArray(session.received) ? session.received.map(Number) : []);
  const csrf = getCsrfToken();
  for (let index = 0; index < totalChunks; index += 1) {
    if (received.has(index)) continue;
    const part = file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize));
    const res = await fetch(`/api/files/uploads/${encodeURIComponent(sessionId)}/chunks/${index}`, {
      method: "PUT",
      credentials: "same-origin",
      headers: {
        "content-type": "application/octet-stream",
        ...(csrf ? { "x-csrf-token": csrf } : {}),
      },
      body: part,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { message?: string };
      throw new Error(body.message || `分片 ${index + 1}/${totalChunks} 上传失败（${res.status}），可重试续传`);
    }
    received.add(index);
    onProgress?.(Math.round((received.size / totalChunks) * 100), `分片 ${received.size}/${totalChunks}`);
  }
  onProgress?.(100, "分片到齐，正在拼装校验…");
  const done = await apiClient<AnyObj>(`/api/files/uploads/${encodeURIComponent(sessionId)}/complete`, {
    method: "POST", body: "{}",
  });
  return asObj(done.file);
}

/**
 * 上传前同名提示（文件中心直传与分片上传共用）。
 * 以前同名文件直接再传一份，列表里两份一模一样的名字分不清哪份是新的。
 * 现在先按文件名精确查（后端 exactName，权限范围内的在用文件）：
 * - 没有同名：直接放行，不打扰；
 * - 有同名：弹窗说清已有几份、继续上传是新增一份不会覆盖，用户确认才传；
 * - 检查本身失败：不假装查过，弹窗说明没查成，由用户决定是否继续。
 * 返回 true = 继续上传，false = 用户取消（调用方不要再传，也不要报上传失败）。
 */
export async function confirmSameNameFileUpload(fileName: string): Promise<boolean> {
  let sameNameCount: number;
  try {
    const res = await apiClient<{ total: number }>(
      `/api/files?status=active&page=1&pageSize=1&exactName=${encodeURIComponent(fileName)}`,
    );
    sameNameCount = typeof res.total === "number" ? res.total : 0;
  } catch (e) {
    return confirmDialog(
      `同名检查没成功（${errMsg(e, "查询失败")}），没法确认文件中心是否已有「${fileName}」。继续上传可能多出一份同名文件，仍要上传吗？`,
      { title: "同名检查未完成", confirmLabel: "仍要上传", cancelLabel: "取消上传" },
    );
  }
  if (sameNameCount <= 0) return true;
  return confirmDialog(
    `文件中心已有 ${sameNameCount} 个同名文件「${fileName}」。继续上传会新增一份，不会覆盖已有文件，之后列表里会有 ${sameNameCount + 1} 份同名。仍要上传吗？`,
    { title: "已有同名文件", confirmLabel: "仍要上传", cancelLabel: "取消上传" },
  );
}
