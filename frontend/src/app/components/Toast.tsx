/**
 * Toast 提示：渲染层换 sonner（堆叠/滑动关闭），
 * 对外仍是自家 useToast()（success/error/info + 可选动作），全站调用零改动。
 * 口径保留：同文案去重（同 id 替换并重置时长）、最多露 3 条、时长走 toastAutoDismissMs。
 * 计时自管（sonner 传 Infinity）：sonner 只在鼠标悬停时暂停、键盘聚焦不暂停，
 * 故悬停/聚焦/页面隐藏统一暂停计时，移开后按剩余时间恢复，不重置整段时长。
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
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

interface ToastTimer { remaining: number; startedAt: number; timeout: ReturnType<typeof setTimeout> | null }

const timers = new Map<string, ToastTimer>();
const pauseSources = { hover: false, focus: false, hidden: false };
const isPaused = () => pauseSources.hover || pauseSources.focus || pauseSources.hidden;

function clearTimer(id: string) {
  const timer = timers.get(id);
  if (timer?.timeout) clearTimeout(timer.timeout);
  timers.delete(id);
  // toast 在光标/焦点下消失时 mouseleave/blur 可能不触发，暂停态会卡死后续提示；
  // 没有存活提示时复位悬停/聚焦暂停，页面隐藏仍按真实可见性走。
  if (timers.size === 0) {
    pauseSources.hover = false;
    pauseSources.focus = false;
  }
}

function armTimer(id: string, timer: ToastTimer) {
  timer.startedAt = Date.now();
  timer.timeout = setTimeout(() => {
    timers.delete(id);
    sonnerToast.dismiss(id);
  }, timer.remaining);
}

function setPaused(source: keyof typeof pauseSources, value: boolean) {
  if (pauseSources[source] === value) return;
  const wasPaused = isPaused();
  pauseSources[source] = value;
  const nowPaused = isPaused();
  if (wasPaused === nowPaused) return;
  for (const [id, timer] of timers) {
    if (nowPaused) {
      if (timer.timeout) {
        clearTimeout(timer.timeout);
        timer.timeout = null;
        timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
      }
    } else if (!timer.timeout) {
      armTimer(id, timer);
    }
  }
}

function push(kind: "success" | "error" | "info", message: string, action?: ToastAction) {
  const id = `${kind}:${message}`;
  // 同文案去重：同 id 替换旧 toast，计时重置为完整时长（暂停中则等恢复再走）。
  clearTimer(id);
  // 最多保留 3 条：新提示进来先关最旧的，历史提示不长期堆叠遮挡页面。
  while (timers.size >= 3) {
    const oldest = timers.keys().next().value as string;
    clearTimer(oldest);
    sonnerToast.dismiss(oldest);
  }
  const timer: ToastTimer = { remaining: toastAutoDismissMs(kind, Boolean(action)), startedAt: Date.now(), timeout: null };
  timers.set(id, timer);
  if (!isPaused()) armTimer(id, timer);
  const opts = {
    id,
    duration: Infinity,
    onDismiss: () => clearTimer(id),
    action: action ? { label: action.label, onClick: () => { clearTimer(id); action.onClick(); } } : undefined,
  };
  if (kind === "success") sonnerToast.success(message, opts);
  else if (kind === "error") sonnerToast.error(message, opts);
  else sonnerToast.info(message, opts);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.colorScheme === "dark" ? "dark" : "light");
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setTheme(el.dataset.colorScheme === "dark" ? "dark" : "light");
    const mo = new MutationObserver(sync);
    mo.observe(el, { attributes: true, attributeFilter: ["data-color-scheme"] });
    sync();
    const onVisibility = () => setPaused("hidden", document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => {
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      setPaused("hover", false);
      setPaused("focus", false);
      setPaused("hidden", false);
    };
  }, []);
  const api = useMemo<ToastApi>(() => ({
    success: (m, a) => push("success", m, a),
    error: (m, a) => push("error", m, a),
    info: (m, a) => push("info", m, a),
  }), []);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        ref={wrapRef}
        onMouseEnter={() => setPaused("hover", true)}
        onMouseLeave={() => setPaused("hover", false)}
        onFocus={() => setPaused("focus", true)}
        onBlur={(event) => {
          if (!wrapRef.current?.contains(event.relatedTarget as Node | null)) setPaused("focus", false);
        }}
      >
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
      </div>
    </ToastContext.Provider>
  );
}
