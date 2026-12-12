/**
 * 确认框（2026-12-08，改版 A 方向）：替代浏览器原生的 window.confirm。
 * 原生 confirm 没法改样式、文案一长就难读；这里用应用内 Modal，
 * 44px 按钮、琥珀色焦点环（品牌色 #b45309），危险操作（删除/驳回/撤回）的确认按钮是红色。
 *
 * 用法：在 async 函数里
 *   if (!(await confirmDialog("确定删除客户「XX」吗？", { danger: true }))) return;
 * 不用 hook，任何 async 函数里直接调；ConfirmProvider 在 main.tsx 里挂在
 * ToastProvider 里面。万一在 Provider 外调用，退回 window.confirm，不中断流程。
 */
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button, Modal } from "./ui";

export interface ConfirmOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 危险操作：确认按钮变红色 */
  danger?: boolean;
}

type ConfirmFn = (message: string, opts?: ConfirmOptions) => Promise<boolean>;

let confirmImpl: ConfirmFn | null = null;

export function confirmDialog(message: string, opts?: ConfirmOptions): Promise<boolean> {
  if (!confirmImpl) {
    // eslint-disable-next-line no-console
    console.warn("confirmDialog 在 ConfirmProvider 外调用，已退回原生 confirm");
    return Promise.resolve(window.confirm(message));
  }
  return confirmImpl(message, opts);
}

interface PendingConfirm {
  message: string;
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (v: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<PendingConfirm[]>([]);
  const pending = queue[0] ?? null;

  const confirm = useCallback<ConfirmFn>((message, opts) => {
    return new Promise<boolean>((resolve) => {
      // 队列化：并发确认不再互相覆盖挂死，前一个答完才出下一个
      setQueue((q) => [...q, {
        message,
        title: opts?.title ?? "请确认",
        confirmLabel: opts?.confirmLabel ?? "确定",
        cancelLabel: opts?.cancelLabel ?? "取消",
        danger: opts?.danger ?? false,
        resolve,
      }]);
    });
  }, []);

  useEffect(() => {
    confirmImpl = confirm;
    return () => {
      confirmImpl = null;
    };
  }, [confirm]);

  function answer(v: boolean) {
    setQueue((q) => {
      q[0]?.resolve(v);
      return q.slice(1);
    });
  }

  return (
    <>
      {children}
      {pending && (
        <Modal title={pending.title} onClose={() => answer(false)}>
          <p style={{ margin: "0 0 20px", fontSize: 14, lineHeight: 1.6, color: "var(--text)" }}>{pending.message}</p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button variant="subtle" onClick={() => answer(false)}>
              {pending.cancelLabel}
            </Button>
            <Button variant={pending.danger ? "danger" : "primary"} onClick={() => answer(true)}>
              {pending.confirmLabel}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
