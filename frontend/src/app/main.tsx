/**
 * Service CRM 新前端入口。
 * 旧版前端已退役删除（归档 tag legacy-frontend-final），index.html 即本入口。
 */
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import { applyModuleConfig, loadModuleConfig } from "./modules/themes";
import { AuthProvider, useAuth } from "./store";
import { ToastProvider } from "./components/Toast";
import { ConfirmProvider } from "./components/Confirm";
import { ROUTES, navigate, useRoute } from "./router";
import { Layout } from "./components/Layout";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { installChunkReloadGuard } from "./chunk-reload";
const Dashboard = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const Customers = lazy(() => import("./pages/Customers").then((m) => ({ default: m.Customers })));
const Leads = lazy(() => import("./pages/Leads").then((m) => ({ default: m.Leads })));
const Deals = lazy(() => import("./pages/Deals").then((m) => ({ default: m.Deals })));
const CustomerPool = lazy(() => import("./pages/CustomerPool").then((m) => ({ default: m.CustomerPool })));
const Suppliers = lazy(() => import("./pages/Suppliers").then((m) => ({ default: m.Suppliers })));
const Products = lazy(() => import("./pages/Products").then((m) => ({ default: m.Products })));
const Orders = lazy(() => import("./pages/Orders").then((m) => ({ default: m.Orders })));
const Reports = lazy(() => import("./pages/Reports").then((m) => ({ default: m.Reports })));
const Documents = lazy(() => import("./pages/Documents").then((m) => ({ default: m.Documents })));
const Shipments = lazy(() => import("./pages/Shipments").then((m) => ({ default: m.Shipments })));
const Roles = lazy(() => import("./pages/Roles").then((m) => ({ default: m.Roles })));
const MemberAuth = lazy(() => import("./pages/MemberAuth").then((m) => ({ default: m.MemberAuth })));
const OrgStructure = lazy(() => import("./pages/OrgStructure").then((m) => ({ default: m.OrgStructure })));
const Approvals = lazy(() => import("./pages/Approvals").then((m) => ({ default: m.Approvals })));
const Reminders = lazy(() => import("./pages/Reminders").then((m) => ({ default: m.Reminders })));
const Notifications = lazy(() => import("./pages/Notifications").then((m) => ({ default: m.Notifications })));
const Todo = lazy(() => import("./pages/Todo").then((m) => ({ default: m.Todo })));
const DailyReports = lazy(() => import("./pages/DailyReports").then((m) => ({ default: m.DailyReports })));
const Memos = lazy(() => import("./pages/Memos").then((m) => ({ default: m.Memos })));
const Mail = lazy(() => import("./pages/Mail").then((m) => ({ default: m.Mail })));
const Files = lazy(() => import("./pages/Files").then((m) => ({ default: m.Files })));
const AiSteward = lazy(() => import("./pages/AiSteward").then((m) => ({ default: m.AiSteward })));
const Members = lazy(() => import("./pages/Members").then((m) => ({ default: m.Members })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
// 登录页懒加载：它带 react-hook-form+zod+tailwind-merge，已登录用户首包不该背这几百 KB。
const Login = lazy(() => import("./pages/Login").then((m) => ({ default: m.Login })));
const LeadFinder = lazy(() => import("./pages/LeadFinder").then((m) => ({ default: m.LeadFinder })));
const ProspectList = lazy(() => import("./pages/ProspectList").then((m) => ({ default: m.ProspectList })));
const AutoFlow = lazy(() => import("./pages/AutoFlow").then((m) => ({ default: m.AutoFlow })));
const LeadAds = lazy(() => import("./pages/LeadAds").then((m) => ({ default: m.LeadAds })));
const WhatsAppPlugin = lazy(() => import("./pages/WhatsAppPlugin").then((m) => ({ default: m.WhatsAppPlugin })));
const Exchange = lazy(() => import("./pages/Exchange").then((m) => ({ default: m.Exchange })));
const IntegrationCenter = lazy(() => import("./pages/IntegrationCenter").then((m) => ({ default: m.IntegrationCenter })));
const Knowledge = lazy(() => import("./pages/Knowledge").then((m) => ({ default: m.Knowledge })));
const Competitors = lazy(() => import("./pages/Competitors").then((m) => ({ default: m.Competitors })));
const Cases = lazy(() => import("./pages/Cases").then((m) => ({ default: m.Cases })));
const Problems = lazy(() => import("./pages/Problems").then((m) => ({ default: m.Problems })));
const Peers = lazy(() => import("./pages/Peers").then((m) => ({ default: m.Peers })));
const Leaderboard = lazy(() => import("./pages/Leaderboard").then((m) => ({ default: m.Leaderboard })));
const PlanTasks = lazy(() => import("./pages/PlanTasks").then((m) => ({ default: m.PlanTasks })));
const DbMaintenance = lazy(() => import("./pages/DbMaintenance").then((m) => ({ default: m.DbMaintenance })));
const Logs = lazy(() => import("./pages/Logs").then((m) => ({ default: m.Logs })));
const UiAccess = lazy(() => import("./pages/UiAccess").then((m) => ({ default: m.UiAccess })));
const PermissionAudit = lazy(() => import("./pages/PermissionAudit").then((m) => ({ default: m.PermissionAudit })));
const ApprovalWorkflows = lazy(() => import("./pages/ApprovalWorkflows").then((m) => ({ default: m.ApprovalWorkflows })));
const AiConfig = lazy(() => import("./pages/AiConfig").then((m) => ({ default: m.AiConfig })));
const SalesSkillCenter = lazy(() => import("./pages/SalesSkillCenter").then((m) => ({ default: m.SalesSkillCenter })));
const KbTraining = lazy(() => import("./pages/KbTraining").then((m) => ({ default: m.KbTraining })));
const Exams = lazy(() => import("./pages/Exams").then((m) => ({ default: m.Exams })));
const Wecom = lazy(() => import("./pages/Wecom").then((m) => ({ default: m.Wecom })));
const Tools = lazy(() => import("./pages/Tools").then((m) => ({ default: m.Tools })));
const GlobalMap = lazy(() => import("./pages/GlobalMap").then((m) => ({ default: m.GlobalMap })));
const AiAgent = lazy(() => import("./pages/AiAgent").then((m) => ({ default: m.AiAgent })));
const AgentSkills = lazy(() => import("./pages/AgentSkills").then((m) => ({ default: m.AgentSkills })));
const Profile = lazy(() => import("./pages/Profile").then((m) => ({ default: m.Profile })));
const MaintenanceCenter = lazy(() => import("./pages/MaintenanceCenter").then((m) => ({ default: m.MaintenanceCenter })));
const SalesDistillation = lazy(() => import("./pages/SalesDistillation").then((m) => ({ default: m.SalesDistillation })));
const ModuleConfig = lazy(() => import("./pages/ModuleConfig").then((m) => ({ default: m.ModuleConfig })));
const PlatformDeep = lazy(() => import("./pages/deep/PlatformDeep").then((m) => ({ default: m.PlatformDeep })));

function PageSkeleton({ full = false }: { full?: boolean }) {
  return (
    <div className={`route-skeleton${full ? " route-skeleton-full" : ""}`} role="status" aria-label="加载中">
      <div className="route-skeleton-head"><div className="skeleton" /><div className="skeleton" /></div>
      <div className="route-skeleton-tools"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div>
      <div className="route-skeleton-views"><div className="skeleton" /></div>
      <div className="route-skeleton-table" aria-hidden="true">
        <div className="route-skeleton-cardhead"><div className="skeleton" /></div>
        <div className="route-skeleton-seg"><div className="skeleton" /></div>
        <div className="route-skeleton-thead"><div className="skeleton" /></div>
        {Array.from({ length: 12 }, (_, i) => (
          <div className="route-skeleton-row" key={i}>
            <div className="skeleton" /><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
          </div>
        ))}
      </div>
    </div>
  );
}

function AppInner() {
  const route = useRoute();
  const { user, loading } = useAuth();
  const loginPage = (
    <ErrorBoundary key="login" variant="page">
      <Suspense fallback={<PageSkeleton full />}>
        <Login />
      </Suspense>
    </ErrorBoundary>
  );
  if (route.name === "login") return loginPage;
  if (loading) return <PageSkeleton full />;
  if (!user) return loginPage;
  if (route.name === "not-found") {
    return (
      <Layout>
        <div style={{ padding: 32 }}>
          <h2>页面不存在</h2>
          <p>地址「#{route.path}」没有对应的页面，可能链接写错了，或这个功能已经下线。</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate("/dashboard")}>回到仪表盘</button>
        </div>
      </Layout>
    );
  }
  // 直达 hash 也要过角色名单：菜单看不到的页面不渲染（后端接口闸同口径 403 兜底）。
  const routeDef = ROUTES.find((r) => r.name === route.name);
  if (routeDef && !routeDef.allowedRoles.includes(user.role)) {
    return (
      <Layout>
        <div style={{ padding: 32 }}>
          <h2>无权访问该功能</h2>
          <p>当前账号角色（{user.role}）不在该功能的开放范围内。</p>
          <button type="button" onClick={() => navigate("/dashboard")}>回到仪表盘</button>
        </div>
      </Layout>
    );
  }
  return (
    <Layout>
      <ErrorBoundary key={route.name} variant="page">
      <Suspense fallback={<PageSkeleton />}>
      {route.name === "dashboard" && <Dashboard />}
      {route.name === "customers" && <Customers />}
      {route.name === "leads" && <Leads />}
      {route.name === "deals" && <Deals />}
      {route.name === "pool" && <CustomerPool />}
      {route.name === "suppliers" && <Suppliers />}
      {route.name === "products" && <Products />}
      {route.name === "orders" && <Orders />}
      {route.name === "reports" && <Reports />}
      {route.name === "documents" && <Documents />}
      {route.name === "shipments" && <Shipments />}
      {route.name === "roles" && <Roles />}
      {route.name === "member-auth" && <MemberAuth />}
      {route.name === "org" && <OrgStructure />}
      {route.name === "approvals" && <Approvals />}
      {route.name === "reminders" && <Reminders />}
      {route.name === "notifications" && <Notifications />}
      {route.name === "todo" && <Todo />}
      {route.name === "daily-reports" && <DailyReports />}
      {route.name === "memos" && <Memos />}
      {route.name === "mail" && <Mail />}
      {route.name === "files" && <Files />}
      {route.name === "ai" && <AiSteward />}
      {route.name === "members" && <Members />}
      {route.name === "settings" && <Settings />}
      {route.name === "lead-finder" && <LeadFinder />}
      {route.name === "prospect-list" && <ProspectList />}
      {route.name === "auto-flow" && <AutoFlow />}
      {route.name === "lead-ads" && <LeadAds />}
      {route.name === "whatsapp-plugin" && <WhatsAppPlugin />}
      {route.name === "exchange" && <Exchange />}
      {route.name === "integration-center" && <IntegrationCenter />}
      {route.name === "knowledge" && <Knowledge />}
      {route.name === "competitors" && <Competitors />}
      {route.name === "cases" && <Cases />}
      {route.name === "problems" && <Problems />}
      {route.name === "peers" && <Peers />}
      {route.name === "leaderboard" && <Leaderboard />}
      {route.name === "plan-tasks" && <PlanTasks />}
      {route.name === "db-maintenance" && <DbMaintenance />}
      {route.name === "logs" && <Logs />}
      {route.name === "ui-access" && <UiAccess />}
      {route.name === "permission-audit" && <PermissionAudit />}
      {route.name === "approval-workflows" && <ApprovalWorkflows />}
      {route.name === "ai-config" && <AiConfig />}
      {route.name === "sales-skill-center" && <SalesSkillCenter />}
      {route.name === "kb-training" && <KbTraining />}
      {route.name === "exams" && <Exams />}
      {route.name === "wecom" && <Wecom />}
      {route.name === "tools" && <Tools />}
      {route.name === "global-map" && <GlobalMap />}
      {route.name === "ai-agent" && <AiAgent />}
      {route.name === "agent-skills" && <AgentSkills />}
      {route.name === "profile" && <Profile />}
      {route.name === "maintenance-center" && <MaintenanceCenter />}
      {route.name === "sales-distillation" && <SalesDistillation />}
      {route.name === "module-config" && <ModuleConfig />}
      {route.name === "platform-ops" && <PlatformDeep />}
      </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

function App() {
  return (
    <ErrorBoundary variant="app">
    <AuthProvider>
      <ToastProvider>
        <ConfirmProvider>
          <AppInner />
        </ConfirmProvider>
      </ToastProvider>
    </AuthProvider>
    </ErrorBoundary>
  );
}

// 部署后旧标签页 chunk 404 自愈：预加载失败直接整页刷新（冷却防循环）。
installChunkReloadGuard();

// 模块化配置 A 批：开机同步应用已保存的主题，避免刷新后先闪默认再跳配置。
applyModuleConfig(loadModuleConfig());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
