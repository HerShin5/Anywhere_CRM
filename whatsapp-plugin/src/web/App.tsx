import { Component, Suspense, lazy, type ErrorInfo, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CircleAlert,
  ContactRound,
  MessageSquareText,
  Network,
  SlidersHorizontal,
  ClipboardCheck,
  GraduationCap,
  Smartphone,
  Wifi,
  TimerReset
} from "lucide-react";
import type { RealtimeEvent } from "@shared/types";
import { useAccounts, useMe, useRealtimeInvalidation } from "./data";
import { WorkspacePage } from "./pages/WorkspacePage";
import { SkeletonRows } from "./components/ui";
// 首屏只下会话页：其余 9 页按需加载（此前单包 752KB，训练页等全挤在首屏里）。
const AccountsPage = lazy(() => import("./pages/AccountsPage").then((m) => ({ default: m.AccountsPage })));
const AccessSettingsPage = lazy(() => import("./pages/AccessSettingsPage").then((m) => ({ default: m.AccessSettingsPage })));
const AiSettingsPage = lazy(() => import("./pages/AiSettingsPage").then((m) => ({ default: m.AiSettingsPage })));
const ContactsPage = lazy(() => import("./pages/ContactsPage").then((m) => ({ default: m.ContactsPage })));
const DiagnosticsPage = lazy(() => import("./pages/DiagnosticsPage").then((m) => ({ default: m.DiagnosticsPage })));
const RoutingPage = lazy(() => import("./pages/RoutingPage").then((m) => ({ default: m.RoutingPage })));
const AutomationPage = lazy(() => import("./pages/AutomationPage").then((m) => ({ default: m.AutomationPage })));
const CommercialReadinessPage = lazy(() => import("./pages/CommercialReadinessPage").then((m) => ({ default: m.CommercialReadinessPage })));
const TrainingPage = lazy(() => import("./pages/TrainingPage").then((m) => ({ default: m.TrainingPage })));
import * as Tabs from "@radix-ui/react-tabs";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "motion/react";

type View = "accounts" | "workspace" | "contacts" | "routing" | "access" | "ai" | "diagnostics" | "automation" | "training" | "readiness";

const views: Array<{ id: View; label: string; icon: typeof Smartphone }> = [
  { id: "accounts", label: "账号与扫码", icon: Smartphone },
  { id: "workspace", label: "会话", icon: MessageSquareText },
  { id: "contacts", label: "联系人", icon: ContactRound },
  { id: "routing", label: "线索路由", icon: Network },
  { id: "access", label: "接入设置", icon: SlidersHorizontal },
  { id: "ai", label: "AI 翻译", icon: Bot },
  { id: "training", label: "训练与自动回复", icon: GraduationCap },
  { id: "diagnostics", label: "诊断", icon: Activity },
  { id: "automation", label: "自动化节奏", icon: TimerReset }
  ,{ id: "readiness", label: "商业上线", icon: ClipboardCheck }
];

/**
 * 按 CRM 角色可见的标签（大哥 2026-12-07 定，2026-12-07 晚补充）：
 * - sales 看会话/联系人/账号与扫码/接入设置（2026-12-24 大哥定：业务员能加自己的账号，免费 Baileys 与官方 Meta 两通道都可用）；
 * - manager 再加线索路由/训练与自动回复/自动化节奏/账号与扫码
 *   （主管要能给自己接 WhatsApp 账号，不能只看不能加）；
 * - admin 看除 AI 翻译外的全部；AI 翻译配置只给 super_admin 看
 *   （2026-12-24 大哥定：其他角色直接隐藏，不提醒；翻译本身仍可用超管配置）。
 * role 拿不到或不在四种角色里时按 sales 处理（fail safe，只给最少权限）。
 */
const SALES_VIEWS: View[] = ["workspace", "contacts", "accounts"];
const MANAGER_VIEWS: View[] = [...SALES_VIEWS, "routing", "training", "automation"];

function viewsForRole(role: string | undefined): View[] {
  if (role === "super_admin") return views.map((item) => item.id);
  if (role === "admin") return views.map((item) => item.id).filter((id) => id !== "ai" && id !== "access");
  if (role === "manager") return MANAGER_VIEWS;
  return SALES_VIEWS;
}

class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[communication-workspace]", { event: "workspace_render_failed", error: error.message, componentStack: info.componentStack });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="workspace-fallback" role="alert">
        <CircleAlert size={24} />
        <div><h2>客户工作台暂时无法显示</h2><p>会话数据仍然安全保留。刷新工作台即可重新加载，不会重复生成待办。</p></div>
        <button className="button primary" type="button" onClick={() => this.setState({ failed: false })}>重新加载工作台</button>
      </section>
    );
  }
}

export function App() {
  const launchParams = new URLSearchParams(window.location.search);
  const embedded = launchParams.get("embedded") === "1";
  const requestedView = launchParams.get("view");
  const accountsQuery = useAccounts();
  const meQuery = useMe();
  const visibleViews = views.filter((item) => viewsForRole(meQuery.data?.role).includes(item.id));
  const [view, setView] = useState<View>(() => views.some((item) => item.id === requestedView) ? requestedView as View : "workspace");
  const [selectedAccountId, setSelectedAccountId] = useState<string | undefined>(launchParams.get("accountId") || undefined);
  const [requestedConversationId, setRequestedConversationId] = useState<string | undefined>(launchParams.get("conversationId") || undefined);
  const [lastEvent, setLastEvent] = useState<RealtimeEvent | null>(null);
  const initialQrRouteHandled = useRef(false);
  const onEvent = useCallback((event: RealtimeEvent) => setLastEvent(event), []);
  const openConversation = useCallback((accountId: string, conversationId: string) => {
    setSelectedAccountId(accountId);
    setRequestedConversationId(conversationId);
    setView("workspace");
  }, []);
  const clearConversationRequest = useCallback(() => setRequestedConversationId(undefined), []);
  useRealtimeInvalidation(onEvent);

  useEffect(() => {
    if (!selectedAccountId && accountsQuery.data?.[0]) setSelectedAccountId(accountsQuery.data[0].id);
    if (selectedAccountId && accountsQuery.data && !accountsQuery.data.some((item) => item.id === selectedAccountId)) {
      setSelectedAccountId(accountsQuery.data[0]?.id);
    }
  }, [accountsQuery.data, selectedAccountId]);

  // 当前标签被角色藏掉了（比如销售直接打开了 view=accounts 的链接），切回会话。
  // me 没回来之前 viewsForRole 按 sales 算，只会往少里藏，不会把管理员标签闪给销售看。
  useEffect(() => {
    if (!meQuery.data) return;
    if (!viewsForRole(meQuery.data.role).includes(view)) setView("workspace");
  }, [meQuery.data, view]);

  useEffect(() => {
    if (initialQrRouteHandled.current || !accountsQuery.data) return;
    initialQrRouteHandled.current = true;
    if (!requestedConversationId && accountsQuery.data.some((account) => account.status === "waiting_qr" && account.qrDataUrl)) {
      setView("accounts");
    }
  }, [accountsQuery.data, requestedConversationId]);

  const selectedAccount = accountsQuery.data?.find((item) => item.id === selectedAccountId);

  return (
    <div className={`app-shell ${embedded ? "is-embedded" : ""}`}>
      <header className="app-header">
        <div className="product-mark" aria-label="即刻沟通">
          <span className="product-logo"><MessageSquareText size={19} /></span>
          <span className="product-name">即刻沟通</span>
        </div>
        <Tooltip.Provider delayDuration={350}><Tabs.Root value={view} onValueChange={(v) => setView(v as View)}><Tabs.List className="primary-nav" aria-label="主导航">
          {visibleViews.map((item) => {
            const Icon = item.icon;
            return (
              <Tooltip.Root key={item.id}><Tooltip.Trigger asChild>
              <Tabs.Trigger
                value={item.id}
                data-view={item.id}
                className={view === item.id ? "is-active" : ""}
                aria-label={item.label}
              >
                {view === item.id && <motion.span layoutId="nav-active" className="nav-active-pill" transition={{ type: "spring", stiffness: 420, damping: 30, mass: 0.9 }} />}
                <Icon size={15} />
                <span className="nav-label">{item.label}</span>
              </Tabs.Trigger></Tooltip.Trigger>
              <Tooltip.Portal><Tooltip.Content className="radix-tooltip" sideOffset={6}>{item.label}</Tooltip.Content></Tooltip.Portal></Tooltip.Root>
            );
          })}
        </Tabs.List></Tabs.Root></Tooltip.Provider>
        <div className="header-status">
          <span className={`live-dot ${selectedAccount?.status === "connected" ? "is-online" : ""}`} />
          <span>{selectedAccount?.name ?? "未选择账号"}</span>
          <Wifi size={15} />
        </div>
      </header>

      <main className="app-main"><AnimatePresence mode="wait" initial={false}><motion.div key={view} className="page-motion" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}><Suspense fallback={<div className="page"><SkeletonRows rows={6} /></div>}>
        {view === "accounts" && (
          <AccountsPage selectedAccountId={selectedAccountId} onSelectAccount={setSelectedAccountId} onOpenWorkspace={() => setView("workspace")} onOpenAccessSettings={() => setView("access")} />
        )}
        {view === "workspace" && (
          <WorkspaceErrorBoundary>
            <WorkspacePage
              selectedAccountId={selectedAccountId}
              requestedConversationId={requestedConversationId}
              onRequestedConversationHandled={clearConversationRequest}
              onSelectAccount={setSelectedAccountId}
              onManageAccounts={() => setView("accounts")}
            />
          </WorkspaceErrorBoundary>
        )}
        {view === "contacts" && <ContactsPage selectedAccountId={selectedAccountId} onSelectAccount={setSelectedAccountId} onOpenConversation={openConversation} />}
        {view === "routing" && <RoutingPage />}
        {view === "access" && <AccessSettingsPage selectedAccountId={selectedAccountId} onManageAccounts={() => setView("accounts")} />}
        {view === "ai" && <AiSettingsPage />}
        {view === "training" && <TrainingPage />}
        {view === "diagnostics" && <DiagnosticsPage lastEvent={lastEvent} />}
        {view === "automation" && <AutomationPage />}
        {view === "readiness" && <CommercialReadinessPage onNavigate={setView} />}
      </Suspense></motion.div></AnimatePresence></main>
    </div>
  );
}
