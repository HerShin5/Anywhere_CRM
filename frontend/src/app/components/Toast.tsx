/**
 * Toast 提示：渲染层换 sonner（堆叠/滑动关闭/悬停暂停），
 * 对外仍是自家 useToast()（success/error/info + 可选动作），全站调用零改动。
 * 口径保留：同文案去重（同 id 替换）、最多露 3 条、时长走 toastAutoDismissMs。
 */
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Toaster, toast as sonnerToast } from "sonner";
import { Check, Info, TriangleAlert } from "lucide-react";
import { toastAutoDismissMs } from "./ui";
import "./Toast.css";

export interface ToastAction { label: string; onClick: () => void }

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

function push(kind: "success" | "error" | "info", message: string, action?: ToastAction) {
  const opts = {
    id: `${kind}:${message}`,
    duration: toastAutoDismissMs(kind, Boolean(action)),
    action: action ? { label: action.label, onClick: action.onClick } : undefined,
  };
  if (kind === "success") sonnerToast.success(message, opts);
  else if (kind === "error") sonnerToast.error(message, opts);
  else sonnerToast.info(message, opts);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.colorScheme === "dark" ? "dark" : "light");
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setTheme(el.dataset.colorScheme === "dark" ? "dark" : "light");
    const mo = new MutationObserver(sync);
    mo.observe(el, { attributes: true, attributeFilter: ["data-color-scheme"] });
    sync();
    return () => mo.disconnect();
  }, []);
  const api = useMemo<ToastApi>(() => ({
    success: (m, a) => push("success", m, a),
    error: (m, a) => push("error", m, a),
    info: (m, a) => push("info", m, a),
  }), []);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <Toaster
        position="bottom-right"
        theme={theme}
        visibleToasts={3}
        closeButton
        offset={{ right: 16, bottom: 76 }}
        mobileOffset={{ right: 16, bottom: 76, left: 16 }}
        icons={{
          success: <Check size={14} />,
          error: <TriangleAlert size={14} />,
          info: <Info size={14} />,
        }}
        toastOptions={{ className: "crm-toast" }}
      />
    </ToastContext.Provider>
  );
}
