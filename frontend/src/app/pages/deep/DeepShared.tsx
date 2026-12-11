/**
 * 深水功能共享小件（大修第2件 A批：搜客深水 + 邮件深水）。
 * 样式在 app.css 的 .deep-* 一节：扁平、细边框、无立体阴影；
 * 按钮一律 border-style:solid 写死（全站 Tailwind 关了 preflight，
 * button 默认 border-style 不是 solid，不写死边框会消失/变 outset）。
 */
import type { ReactNode } from "react";
import { Badge, Button } from "../../components/ui";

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
export function fmtTime(v: unknown): string {
  const t = s(v);
  if (!t) return "—";
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? t : d.toLocaleString("zh-CN", { hour12: false });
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
  const tone = /succeed|success|completed|done|ready|active|approved|sent|ok|verified|contactable|replied|opened|clicked/i.test(t)
    ? "green"
    : /fail|error|cancel|rejected|excluded|bounced|blocked|disabled|invalid/i.test(t)
      ? "rose"
      : /running|queued|pending|paused|draft|preview|processing|scheduled|waiting/i.test(t)
        ? "amber"
        : "muted";
  return <Badge tone={tone} dot>{t}</Badge>;
}

/** 键值行：深水接口返回字段多，先把关键字段平铺，完整原文放 JsonView 折叠。 */
export function Kv({ rows }: { rows: Array<[string, ReactNode]> }) {
  const shown = rows.filter(([, v]) => v !== "" && v !== null && v !== undefined);
  if (!shown.length) return null;
  return (
    <dl className="deep-kv">
      {shown.map(([k, v], i) => (
        <div key={`${k}-${i}`} className="deep-kv-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 完整返回原文（折叠）：字段没在界面上逐个画时，也能核对后端真给了什么，不假装。 */
export function JsonView({ title = "完整返回（原文）", data }: { title?: string; data: unknown }) {
  if (data === null || data === undefined) return null;
  let text = "";
  try {
    text = JSON.stringify(data, null, 2);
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
