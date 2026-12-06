/**
 * Service CRM 新前端入口。
 * 与旧 index.html + prototype-api.ts 并行：旧版不动，新版在 app.html。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import { AuthProvider } from "./store";
import { useRoute } from "./router";
import { Layout } from "./components/Layout";
import { Dashboard } from "./pages/Dashboard";
import { Customers } from "./pages/Customers";
import { Leads } from "./pages/Leads";
import { Deals } from "./pages/Deals";
import { Mail } from "./pages/Mail";
import { Files } from "./pages/Files";
import { AiSteward } from "./pages/AiSteward";
import { Settings } from "./pages/Settings";

function App() {
  const route = useRoute();
  return (
    <AuthProvider>
      <Layout>
        {route.name === "dashboard" && <Dashboard />}
        {route.name === "customers" && <Customers />}
        {route.name === "leads" && <Leads />}
        {route.name === "deals" && <Deals />}
        {route.name === "mail" && <Mail />}
        {route.name === "files" && <Files />}
        {route.name === "ai" && <AiSteward />}
        {route.name === "settings" && <Settings />}
      </Layout>
    </AuthProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
