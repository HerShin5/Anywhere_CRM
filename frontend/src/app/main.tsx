/**
 * Service CRM 新前端入口。
 * 与旧 index.html + prototype-api.ts 并行：旧版不动，新版在 app.html。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import { AuthProvider, useAuth } from "./store";
import { useRoute } from "./router";
import { Layout } from "./components/Layout";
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

function AppInner() {
  const route = useRoute();
  const { user, loading } = useAuth();
  if (route.name === "login") return <Login />;
  if (loading) return <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100vh" }}>加载中…</div>;
  if (!user) return <Login />;
  return (
    <Layout>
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
    </Layout>
  );
}

function App() {
  return (
    <AuthProvider>
      <AppInner />
    </AuthProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
