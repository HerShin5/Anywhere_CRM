/**
 * 错误边界（治理第 2 批）：任一页面渲染抛错时只降级这一块，不整站白屏。
 *
 * 两层用法（见 main.tsx）：
 * - 页面层：包住当前路由页面，key 随路由变化自动重置，侧边栏/顶栏照常可用，
 *   可以重试本页或跳回仪表盘；
 * - 应用层：包住整个 App，兜住 Layout/登录页等页面层之外的渲染错误，
 *   给「重新加载」。
 *
 * 样式只用 app.css 现有 token（--card-bg/--line/--ink/--muted/--brand 等）
 * 与 .btn/.card 类，与现有主题（白天/黑天/系统）一致，不引入新配色。
 * 错误详情只进 console，不把堆栈甩给用户看。
 */
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** app = 整站兜底（全屏居中 + 重新加载）；page = 单页降级（卡片 + 重试/回仪表盘）。 */
  variant?: "app" | "page";
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  private retry = () => {
    this.setState({ error: null });
  };

  private goDashboard = () => {
    this.setState({ error: null });
    window.location.hash = "#/dashboard";
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const isApp = this.props.variant === "app";
    return (
      <div
        role="alert"
        style={
          isApp
            ? {
                minHeight: "100vh",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
                background: "var(--bg, transparent)",
              }
            : { padding: 24 }
        }
      >
        <div className="card" style={{ maxWidth: 520, margin: "0 auto", width: "100%" }}>
          <div className="empty">
            <div className="empty-title">这一页没打开</div>
            <div className="empty-hint">
              页面渲染时出了点问题，其他功能不受影响。
              {error.message ? `（${error.message}）` : ""}
            </div>
            <div
              style={{
                display: "flex",
                gap: 10,
                justifyContent: "center",
                flexWrap: "wrap",
                marginTop: 18,
              }}
            >
              {isApp ? (
                <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                  重新加载
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-primary" onClick={this.retry}>
                    重试本页
                  </button>
                  <button type="button" className="btn btn-subtle" onClick={this.goDashboard}>
                    回仪表盘
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
}
