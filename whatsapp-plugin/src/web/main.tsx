import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { installHostTheme } from "./theme";
import "./styles.css";

// 必须在首屏渲染前套用：晚一步就会先闪一帧插件的默认品牌色再跳到宿主的主题色。
installHostTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    // 切回窗口不全量重拉（账号有 15 秒轮询、消息有实时推送兜底），防请求风暴拖慢页面。
    queries: { staleTime: 3_000, retry: 0, refetchOnWindowFocus: false },
    mutations: { retry: 0 }
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>
);

