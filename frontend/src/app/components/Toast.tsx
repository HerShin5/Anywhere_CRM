/**
 * Toast 提示（2026-12-08）：参考 bencho.dev 的 Toast stack，
 * 但按咱们 CRM 自己的风格做的——中性卡片、细边框、6px 圆角，不花哨。
 * 用来替代浏览器 alert/prompt：认领、放回公池、保存这些操作成功或失败，
 * 右下角弹一条小提示，几秒自己消失，不挡操作。
 *
 * 用法：在组件里 const toast = useToast();
 *   toast.success("「XX」已认领到你名下。");
 *   toast.error(err instanceof Error ? err.message : "认领失败");
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Check, Info, TriangleAlert, X } from "lucide-react";
import { prefersReducedMotion, toastAutoDismissMs } from "./ui";

export interface ToastAction { label: string; onClick: () => void }
export interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  message: string;
  action?: ToastAction;
}

interface ToastApi {
  success: (message: string, action?: ToastAction) => void;
  error: (message: string, action?: ToastAction) => void;
  info: (message: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast 必须在 <ToastProvider> 内使用");
  return api;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  /** 正在离场（已加 is-closing、等 150ms 再卸载）的 toast id。 */
  const [closingIds, setClosingIds] = useState<ReadonlySet<number>>(new Set());
  const idRef = useRef(0);
  const timers = useRef(new Map<number, number>());
  const closeTimers = useRef(new Map<number, number>());

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    setClosingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  /** 点关闭/自动消失：先加 is-closing 跑 150ms 离场动画，再真正卸载；减动效时 0ms 直接卸。重复 dismiss 只认第一次。 */
  const dismiss = useCallback(
    (id: number) => {
      const timer = timers.current.get(id);
      if (timer) {
        window.clearTimeout(timer);
        timers.current.delete(id);
      }
      if (closeTimers.current.has(id)) return;
      if (prefersReducedMotion()) {
        removeToast(id);
        return;
      }
      setClosingIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
      closeTimers.current.set(
        id,
        window.setTimeout(() => {
          closeTimers.current.delete(id);
          removeToast(id);
        }, 150),
      );
    },
    [removeToast],
  );

  useEffect(
    () => () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      closeTimers.current.forEach((t) => window.clearTimeout(t));
    },
    [],
  );

  // Sonner 口径：鼠标悬停/键盘聚焦在 toast 上时暂停自动消失，移开再重新计时，
  // 不在人正看/正要点的半路消失；错误不自动消失（toastAutoDismissMs 返回 0）。
  const scheduleDismiss = useCallback(
    (id: number, kind: ToastItem["kind"], hasAction: boolean) => {
      const ms = toastAutoDismissMs(kind, hasAction);
      if (ms <= 0) return;
      const old = timers.current.get(id);
      if (old) window.clearTimeout(old);
      timers.current.set(id, window.setTimeout(() => dismiss(id), ms));
    },
    [dismiss],
  );
  const pauseDismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (kind: ToastItem["kind"], message: string, action?: ToastAction) => {
      const id = ++idRef.current;
      setToasts((prev) => {
        // 同文案去重：保存成功不再 toast+横幅/重复 toast 叠两条，只留最新一条。
        const deduped = prev.filter((t) => !(t.kind === kind && t.message === message));
        return [...deduped.slice(-2), { id, kind, message, action }];
      });
      scheduleDismiss(id, kind, Boolean(action));
    },
    [scheduleDismiss]
  );

  const api: ToastApi = {
    success: (message, action) => push("success", message, action),
    error: (message, action) => push("error", message, action),
    info: (message, action) => push("info", message, action),
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t, i) => (
          <div
            key={t.id}
            className={`toast toast-${t.kind}${closingIds.has(t.id) ? " is-closing" : ""}`}
            style={{ "--toast-index": toasts.length - 1 - i } as React.CSSProperties}
            role={t.kind === "error" ? "alert" : undefined}
            onMouseEnter={() => pauseDismiss(t.id)}
            onMouseLeave={() => scheduleDismiss(t.id, t.kind, Boolean(t.action))}
            onFocus={() => pauseDismiss(t.id)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) scheduleDismiss(t.id, t.kind, Boolean(t.action));
            }}
            onClick={() => { if (t.kind !== "error") dismiss(t.id); }}
          >
            <span className="toast-icon" aria-hidden>
              {t.kind === "success" ? <Check size={14} /> : t.kind === "error" ? <TriangleAlert size={14} /> : <Info size={14} />}
            </span>
            <span className="toast-message">{t.message}</span>
            {t.action && (
              <button className="toast-action" onClick={(e) => { e.stopPropagation(); t.action!.onClick(); dismiss(t.id); }}>
                {t.action.label}
              </button>
            )}
            <button
              className="toast-close"
              aria-label="关闭"
              onClick={(e) => {
                e.stopPropagation();
                dismiss(t.id);
              }}
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
