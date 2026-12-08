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
import { prefersReducedMotion } from "./ui";

export interface ToastItem {
  id: number;
  kind: "success" | "error" | "info";
  message: string;
}

interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast 必须在 <ToastProvider> 内使用");
  return api;
}

const AUTO_DISMISS_MS: Record<ToastItem["kind"], number> = {
  success: 4000,
  info: 4000,
  error: 6000,
};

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

  const push = useCallback(
    (kind: ToastItem["kind"], message: string) => {
      const id = ++idRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), AUTO_DISMISS_MS[kind])
      );
    },
    [dismiss]
  );

  const api: ToastApi = {
    success: (message) => push("success", message),
    error: (message) => push("error", message),
    info: (message) => push("info", message),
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
            onClick={() => dismiss(t.id)}
          >
            <span className="toast-icon" aria-hidden>
              {t.kind === "success" ? <Check size={14} /> : t.kind === "error" ? <TriangleAlert size={14} /> : <Info size={14} />}
            </span>
            <span className="toast-message">{t.message}</span>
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
