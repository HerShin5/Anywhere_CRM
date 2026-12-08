/**
 * useModuleConfig：订阅模块化配置的 React hook（B 批）。
 * 初始值 loadModuleConfig()；监听 themes.ts 里 applyModuleConfig 发出的
 * "anywhere-module-config-changed" 事件（同页实时跟随）和 storage 事件
 * （跨标签页同步），事件来了就 setState。themes.ts 保持纯 TS，不放 hook。
 */
import { useEffect, useState } from "react";
import { loadModuleConfig } from "./themes";
import type { ModuleConfig } from "./themes";

const STORAGE_KEY = "anywhere-module-config";

export function useModuleConfig(): ModuleConfig {
  const [config, setConfig] = useState<ModuleConfig>(() => loadModuleConfig());

  useEffect(() => {
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<ModuleConfig>).detail;
      setConfig(detail ?? loadModuleConfig());
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setConfig(loadModuleConfig());
    };
    window.addEventListener("anywhere-module-config-changed", onChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("anywhere-module-config-changed", onChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return config;
}
