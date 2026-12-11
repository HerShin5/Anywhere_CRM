/**
 * Service CRM 新前端入口。
 * 旧版前端已退役删除（归档 tag legacy-frontend-final），index.html 即本入口。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import { applyModuleConfig, loadModuleConfig } from "./modules/themes";
import { AuthProvider, useAuth } from "./store";
import { ToastProvider } from "./components/Toast";
import { ConfirmProvider } from "./components/Confirm";
import { ROUTES, navigate, useRoute } from "./router";
import { Layout } from "./components/Layout";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Dashboard } from "./pages/Dashboard";
import { Customers } from "./pages/Customers";
import { Leads } from "./pages/Leads";
import { Deals } from "./pages/Deals";
import { CustomerPool } from "./pages/CustomerPool";
import { Suppliers } from "./pages/Suppliers";
import { Products } from "./pages/Products";
import { Orders } from "./pages/Orders";
import { Commission } from "./pages/Commission";
import { Reports } from "./pages/Reports";
import { Documents } from "./pages/Documents";
import { Shipments } from "./pages/Shipments";
import { Roles } from "./pages/Roles";
import { MemberAuth } from "./pages/MemberAuth";
import { OrgStructure } from "./pages/OrgStructure";
import { Approvals } from "./pages/Approvals";
import { Reminders } from "./pages/Reminders";
import { Todo } from "./pages/Todo";
import { DailyReports } from "./pages/DailyReports";
import { Memos } from "./pages/Memos";
import { Mail } from "./pages/Mail";
import { Files } from "./pages/Files";
import { AiSteward } from "./pages/AiSteward";
import { Members } from "./pages/Members";
import { Settings } from "./pages/Settings";
import { Login } from "./pages/Login";
import { LeadFinder } from "./pages/LeadFinder";
import { ProspectList } from "./pages/ProspectList";
import { AutoFlow } from "./pages/AutoFlow";
import { LeadAds } from "./pages/LeadAds";
import { WhatsAppPlugin } from "./pages/WhatsAppPlugin";
import { Exchange } from "./pages/Exchange";
import { IntegrationCenter } from "./pages/IntegrationCenter";
import { Knowledge } from "./pages/Knowledge";
import { Competitors } from "./pages/Competitors";
import { Cases } from "./pages/Cases";
import { Problems } from "./pages/Problems";
import { Peers } from "./pages/Peers";
import { Leaderboard } from "./pages/Leaderboard";
import { PlanTasks } from "./pages/PlanTasks";
import { DbMaintenance } from "./pages/DbMaintenance";
import { Logs } from "./pages/Logs";
import { UiAccess } from "./pages/UiAccess";
import { PermissionAudit } from "./pages/PermissionAudit";
import { ApprovalWorkflows } from "./pages/ApprovalWorkflows";
import { AiConfig } from "./pages/AiConfig";
import { SalesSkillCenter } from "./pages/SalesSkillCenter";
import { KbTraining } from "./pages/KbTraining";
import { Exams } from "./pages/Exams";
import { Wecom } from "./pages/Wecom";
import { Tools } from "./pages/Tools";
import { GlobalMap } from "./pages/GlobalMap";
import { AiAgent } from "./pages/AiAgent";
import { AgentSkills } from "./pages/AgentSkills";
import { Profile } from "./pages/Profile";
import { MaintenanceCenter } from "./pages/MaintenanceCenter";
import { SalesDistillation } from "./pages/SalesDistillation";
import { ModuleConfig } from "./pages/ModuleConfig";
import { PlatformDeep } from "./pages/deep/PlatformDeep";

function AppInner() {
  const route = useRoute();
  const { user, loading } = useAuth();
  if (route.name === "login") return (<ErrorBoundary key="login" variant="page"><Login /></ErrorBoundary>);
  if (loading) return <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh" }}>加载中…</div>;
  if (!user) return (<ErrorBoundary key="login" variant="page"><Login /></ErrorBoundary>);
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
      {route.name === "dashboard" && <Dashboard />}
      {route.name === "customers" && <Customers />}
      {route.name === "leads" && <Leads />}
      {route.name === "deals" && <Deals />}
      {route.name === "pool" && <CustomerPool />}
      {route.name === "suppliers" && <Suppliers />}
      {route.name === "products" && <Products />}
      {route.name === "orders" && <Orders />}
      {route.name === "commission" && <Commission />}
      {route.name === "reports" && <Reports />}
      {route.name === "documents" && <Documents />}
      {route.name === "shipments" && <Shipments />}
      {route.name === "roles" && <Roles />}
      {route.name === "member-auth" && <MemberAuth />}
      {route.name === "org" && <OrgStructure />}
      {route.name === "approvals" && <Approvals />}
      {route.name === "reminders" && <Reminders />}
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

// 模块化配置 A 批：开机同步应用已保存的主题，避免刷新后先闪默认再跳配置。
applyModuleConfig(loadModuleConfig());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
