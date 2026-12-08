/**
 * useDashboardLayout：订阅仪表盘布局的 React hook。
 * 初始值 loadDashboardLayout()；监听 dashboard-layout.ts 里 applyDashboardLayout 发出的
 * "anywhere-dashboard-layout-changed" 事件（同页实时跟随）和 storage 事件
 * （跨标签页同步），事件来了就 setState。dashboard-layout.ts 保持纯 TS，不放 hook。
 */
import { useEffect, useState } from "react";
import {
  DASHBOARD_LAYOUT_CHANGED_EVENT,
  DASHBOARD_LAYOUT_STORAGE_KEY,
  loadDashboardLayout,
} from "./dashboard-layout";
import type { DashboardLayout } from "./dashboard-layout";

export function useDashboardLayout(): DashboardLayout {
  const [layout, setLayout] = useState<DashboardLayout>(() => loadDashboardLayout());

  useEffect(() => {
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<DashboardLayout>).detail;
      setLayout(detail ?? loadDashboardLayout());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === DASHBOARD_LAYOUT_STORAGE_KEY) setLayout(loadDashboardLayout());
    };
    window.addEventListener(DASHBOARD_LAYOUT_CHANGED_EVENT, onChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(DASHBOARD_LAYOUT_CHANGED_EVENT, onChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return layout;
}
