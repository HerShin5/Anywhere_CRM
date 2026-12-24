import { Children, isValidElement, type PropsWithChildren, type ReactNode, type SelectHTMLAttributes, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import * as SelectPrimitive from "@radix-ui/react-select";
import { motion } from "motion/react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import type { AccountStatus } from "@shared/types";

export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  unconfigured: "未配置",
  waiting_qr: "等待扫码",
  connecting: "连接中",
  connected: "在线",
  reconnecting: "重连中",
  logged_out: "已退出",
  credential_invalid: "凭据失效",
  degraded: "异常"
};

export function accountStatusLabel(status: string): string {
  return ACCOUNT_STATUS_LABELS[status as AccountStatus] ?? "未知状态";
}


/** 统一下拉（2026-12-18 C 折中版）：与主站同口径 Radix Select，保留原生
 * <option> 子节点、value/defaultValue/name/required 与 onChange(e.target.value)，
 * 表单 FormData 仍能取到值（Radix 隐藏域）。空值选项用哨兵映射。 */
const SELECT_EMPTY = "__anywhere_empty__";
/** 下拉遮罩残留兜底（与主站同口径）：两个下拉/弹窗同时开时先关的清理
 * 会被仍开着的层否决，分段重试到浮层全关才清 body 锁残留。 */
export function clearRadixOverlayResidue() {
  for (const delay of [0, 80, 250, 600, 1200]) {
    window.setTimeout(() => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"], .select-content, .modal-backdrop')) return;
      if (document.body.style.pointerEvents === "none") document.body.style.pointerEvents = "";
      document.body.removeAttribute("data-scroll-locked");
      if (document.body.style.overflow === "hidden") document.body.style.overflow = "";
    }, delay);
  }
}
/** 下拉单开注册表：开一个关其他，防两个下拉同时打开。 */
const openSelectClosers = new Set<() => void>();
/** Radix Select 默认模态：Content 对 Tab 直接 preventDefault（源码如此设计），
 * 焦点困在下拉里，与原生 select 的 Tab 关闭并移到下一控件不一致。
 * 全站统一口径：Tab/Shift+Tab 关闭下拉、不改值（不触发 onValueChange），
 * 焦点移到触发按钮相邻的下一个/上一个可聚焦控件；弹窗内只在弹窗里找并循环。 */
function focusAdjacentToSelect(trigger: HTMLElement | null, backwards: boolean) {
  if (!trigger) return;
  const dialog = trigger.closest<HTMLElement>('[role="dialog"]');
  const scope: ParentNode = dialog ?? document.body;
  const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const items = Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter((el) => {
    if (el.closest('[role="listbox"], [role="option"], [data-radix-select-viewport]')) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  const index = items.indexOf(trigger);
  let target = index >= 0 ? items[index + (backwards ? -1 : 1)] : undefined;
  if (!target && dialog && items.length) target = backwards ? items[items.length - 1] : items[0];
  const destination = target ?? trigger;
  // Radix 关闭卸载时还会把焦点还给触发按钮（实测晚于两帧），分几次落位；
  // 只在焦点仍停在触发按钮/页面时才抢，用户已自己移走就不打扰。
  const land = () => {
    if (document.activeElement === trigger || document.activeElement === document.body) destination.focus();
  };
  requestAnimationFrame(() => requestAnimationFrame(land));
  window.setTimeout(land, 80);
  window.setTimeout(land, 200);
}

type SelectOption = { value: string; label: ReactNode; disabled?: boolean };
function collectSelectOptions(children: ReactNode, out: SelectOption[] = []): SelectOption[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as { value?: unknown; disabled?: boolean; children?: ReactNode };
    if (child.type === "option") out.push({ value: String(props.value ?? ""), label: props.children, disabled: props.disabled });
    else if (props.children) collectSelectOptions(props.children, out);
  });
  return out;
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const { children, value, defaultValue, onChange, className, style, id, name, disabled, required, title } = props;
  const [open, setOpen] = useState(false);
  const [innerValue, setInnerValue] = useState<string>(value !== undefined ? String(value ?? "") : String(defaultValue ?? ""));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const options = useMemo(() => collectSelectOptions(children), [children]);
  const toRadix = (v: unknown) => (v === "" || v === undefined || v === null ? SELECT_EMPTY : String(v));
  const hasEmptyOption = options.some((o) => o.value === "");
  const current = value !== undefined ? toRadix(value) : undefined;
  const matched = options.some((o) => toRadix(o.value) === current);
  const emptyLabel = options.find((o) => o.value === "")?.label;
  const placeholder = matched ? emptyLabel : value ? String(value) : emptyLabel ?? "请选择";
  const closeSelf = useCallback(() => { setOpen(false); clearRadixOverlayResidue(); }, []);
  useEffect(() => {
    if (!open) return;
    openSelectClosers.add(closeSelf);
    return () => { openSelectClosers.delete(closeSelf); };
  }, [open, closeSelf]);
  useEffect(() => () => clearRadixOverlayResidue(), []);
  return (
    <SelectPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (next) for (const closeOther of Array.from(openSelectClosers)) if (closeOther !== closeSelf) closeOther();
        setOpen(next);
        if (!next) clearRadixOverlayResidue();
      }}
      value={current}
      defaultValue={value === undefined && defaultValue !== undefined ? toRadix(defaultValue) : undefined}
      disabled={disabled}
      required={required}
      onValueChange={(next) => {
        const real = next === SELECT_EMPTY ? "" : next;
        setInnerValue(real);
        onChange?.({ target: { value: real }, currentTarget: { value: real } } as never);
      }}
    >
      <SelectPrimitive.Trigger ref={triggerRef} id={id} title={title} aria-label={props["aria-label"]} className={`select-trigger ${className || ""}`} style={style}>
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon className="select-icon" aria-hidden="true">▾</SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      {name ? <input type="hidden" name={name} value={value !== undefined ? String(value ?? "") : innerValue} /> : null}
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content className="select-content" position="popper" sideOffset={4} collisionPadding={8}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              closeSelf();
              focusAdjacentToSelect(triggerRef.current, e.shiftKey);
              return;
            }
            if (e.key !== "Home" && e.key !== "End") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])'));
            (e.key === "Home" ? items[0] : items[items.length - 1])?.focus();
          }}>
          <SelectPrimitive.Viewport className="select-viewport">
            {!hasEmptyOption && value === "" ? (
              <SelectPrimitive.Item value={SELECT_EMPTY} className="select-item">
                <SelectPrimitive.ItemText>请选择</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ) : null}
            {options.map((o) => (
              <SelectPrimitive.Item key={toRadix(o.value)} value={toRadix(o.value)} disabled={o.disabled} className="select-item">
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="select-check">✓</SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function StatusBadge({ status }: { status: AccountStatus }) {
  return <span className={`status-badge status-${status}`}>{accountStatusLabel(status)}</span>;
}

export function Modal({
  title,
  children,
  onClose,
  width = "520px"
}: PropsWithChildren<{ title: string; onClose(): void; width?: string }>) {
  useEffect(() => () => clearRadixOverlayResidue(), []);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-backdrop" />
        <Dialog.Content className="modal radix-modal" style={{ maxWidth: width }} aria-describedby={undefined}>
          <motion.div initial={{ opacity: 0, y: 10, scale: 0.985 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: "spring", stiffness: 380, damping: 30, mass: 0.9 }} className="modal-motion">
            <header className="modal-header">
              <div className="modal-title-group"><span className="modal-title-mark" aria-hidden="true" /><Dialog.Title asChild><h2>{title}</h2></Dialog.Title></div>
              <Dialog.Close asChild>
                <button className="icon-button" type="button" title="关闭" aria-label="关闭弹窗"><X size={18} /></button>
              </Dialog.Close>
            </header>
            <div className="modal-body">{children}</div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: ReactNode; title: string; description: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <strong>{title}</strong>
      <span>{description}</span>
      {action}
    </div>
  );
}

export function ConfirmModal({
  title,
  message,
  consequences,
  confirmLabel = "确认删除",
  pending = false,
  onClose,
  onConfirm
}: {
  title: string;
  message: string;
  consequences: string[];
  confirmLabel?: string;
  pending?: boolean;
  onClose(): void;
  onConfirm(): void;
}) {
  return (
    <Modal title={title} width="440px" onClose={() => !pending && onClose()}>
      <div className="confirm-content">
        <div className="confirm-alert-icon" aria-hidden="true"><AlertTriangle size={20} /></div>
        <div className="confirm-content-copy">
          <p>{message}</p>
          <div className="confirm-impact">
            <strong>确认后将发生</strong>
            <ul>{consequences.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        </div>
      </div>
      <div className="modal-actions confirm-actions">
        <button type="button" className="button secondary" disabled={pending} onClick={onClose}>取消</button>
        <button type="button" className="button danger" disabled={pending} aria-busy={pending} onClick={onConfirm}>
          {pending ? <Spinner /> : <Trash2 size={16} />} {pending ? "正在删除" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="加载中"><i /><i /><i /></span>;
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-list" role="status" aria-label="正在加载">
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <span className="skeleton-avatar" />
          <span className="skeleton-copy"><i /><i /></span>
          <span className="skeleton-action" />
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange(checked: boolean): void; label: string }) {
  const labelId = useId();
  return (
    <div className="toggle-row">
      <span id={labelId}>{label}</span>
      <Switch.Root checked={checked} onCheckedChange={onChange} aria-labelledby={labelId} className="toggle radix-switch">
        <Switch.Thumb className="toggle-thumb" />
      </Switch.Root>
    </div>
  );
}

/**
 * 客户号码 → WhatsApp **网页版**直链。
 *
 * 刻意锁定 `web.whatsapp.com`，而不用 `wa.me` / `api.whatsapp.com`：
 * 后两者是 universal 链接，会「设备上装了 WhatsApp 就唤起客户端」，
 * 于是落到桌面 App —— 那是另一个关联设备，不是使用者已扫码登录的浏览器会话。
 * 本产品面向桌面 CRM，使用者的登录态就在浏览器里，所以直奔网页版。
 *
 * 号码只保留数字（网页版同样不接受 `+`、空格、横线）；
 * 位数不足 6 位视为无效，返回空串以便调用方退化渲染成纯文本。
 *
 * 代价：手机浏览器打开它只会看到「请在电脑上使用 WhatsApp Web」的提示。
 * 这是有意的取舍 —— 宁可明确提示，也不要误跳到客户端。
 */
export function whatsAppWebHref(phone: string | null | undefined): string {
  const digits = String(phone ?? "").replace(/\D/gu, "");
  return digits.length >= 6 ? `https://web.whatsapp.com/send?phone=${digits}` : "";
}

/**
 * 把客户号码渲染成「在浏览器里的 WhatsApp 网页版打开」的链接。
 *
 * 点击只是把一个 URL 交给浏览器新标签，不自己发起任何网络请求、
 * 也不碰插件通道（既不走 Baileys 也不走 Meta API），因此不受
 * officialOnly / 账号连接状态约束，也不存在因它触发的封号风险。
 * 浏览器未登录网页版时，会停在官方二维码页等待扫码 —— 这是期望行为。
 */
export function WhatsAppNumberLink({ phone, className }: { phone: string; className?: string }) {
  const href = whatsAppWebHref(phone);
  if (!href) return <span className={className}>{phone}</span>;
  return (
    <a
      className={className ? `wa-web-link ${className}` : "wa-web-link"}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title="在 WhatsApp 网页版打开"
    >
      {phone}
    </a>
  );
}
