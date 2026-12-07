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

import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";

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
  const idRef = useRef(0);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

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
            className={`toast toast-${t.kind}`}
            style={{ "--toast-index": toasts.length - 1 - i } as React.CSSProperties}
            onClick={() => dismiss(t.id)}
          >
            <span className="toast-icon" aria-hidden>
              {t.kind === "success" ? "✓" : t.kind === "error" ? "!" : "i"}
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
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
