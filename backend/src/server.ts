/**
 * Service CRM CRM API 入口。
 *
 * - server-core.ts：应用实例、全局中间件/权限闸、共享辅助函数与运行时状态
 * - routes/*.ts：按业务域拆分的路由，下方按原 server.ts 的顺序注册
 *
 * Express 按注册顺序匹配路由：调整注册顺序前先确认不同模块之间没有路径重叠。
 */
import { app, startServer } from "./server-core.js";
import { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { EngineUnavailableError } from "./ai-engine-service.js";
import { MysqlDataImportError } from "./mysql-data-import.js";
import { registerSwagger } from "./swagger.js";
import { registerCommunicationRoutes } from "./routes/communication.js";
import { registerProspectListRoutes } from "./routes/prospect-list.js";
import { registerSystemRoutes } from "./routes/system.js";
import { registerMailRoutes } from "./routes/mail.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerOutreachRoutes } from "./routes/outreach.js";
import { registerDealsRoutes } from "./routes/deals.js";
import { registerWorkspaceRoutes } from "./routes/workspace.js";
import { registerIamRoutes } from "./routes/iam.js";
import { registerCustomersRoutes } from "./routes/customers.js";
import { registerAiEngineRoutes } from "./routes/ai-engine.js";
import { registerLeadsRoutes } from "./routes/leads.js";
import { registerLeadAdsRoutes } from "./routes/lead-ads.js";
import { registerCommissionRoutes } from "./routes/commission.js";
import { registerKbRoutes } from "./routes/kb.js";
import { registerExchangeRoutes } from "./routes/exchange.js";
import { registerKnowledgeExamsRoutes } from "./routes/knowledge-exams.js";
import { registerTradeDocumentsRoutes } from "./routes/trade-documents.js";
import { registerToolsRoutes } from "./routes/tools.js";
import { registerOrganizationsRoutes } from "./routes/organizations.js";
import { registerAgentRoutes } from "./routes/agent.js";
import { registerOrdersRoutes } from "./routes/orders.js";
import { registerPaymentRoutes } from "./routes/payments.js";
import { registerFilesRoutes } from "./routes/files.js";
import { registerLeadFinderRoutes } from "./routes/lead-finder.js";
import { registerProspectingRoutes } from "./routes/prospecting.js";
import { registerReportsRoutes } from "./routes/reports.js";
import { registerTranslationRoutes } from "./routes/translation.js";
import { registerAutoSearchRoutes } from "./routes/auto-search.js";
import { registerGoogleMapsRoutes } from "./routes/google-maps.js";
import { registerProductListingRoutes } from "./routes/product-listing.js";
import { registerAiStewardRoutes } from "./routes/ai-steward.js";
import { registerFileCenterRoutes } from "./routes/file-center.js";
import { registerTeamManagementRoutes } from "./routes/team-management.js";
import { registerMcpRoutes } from "./routes/mcp.js";
import { registerIndependentSiteRoutes } from "./routes/independent-site.js";
import { registerFeishuRoutes } from "./routes/feishu.js";
import { registerWeComRoutes } from "./routes/wecom.js";
import { registerTelegramRoutes } from "./routes/telegram.js";
import { registerAiIntegrationRoutes } from "./routes/ai-integration.js";
import { registerScraplingRoutes } from "./routes/scrapling.js";
import { registerAgentReachRoutes } from "./routes/agent-reach.js";
import { registerDuplicateRoutes } from "./routes/duplicates.js";
import { registerCustomerDetailRoutes } from "./routes/customer-detail.js";
import { roleGateMiddleware } from "./role-gate.js";

process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection] 后台异步任务失败（已记录，进程继续运行）:", reason);
});

// 中央接口角色闸：菜单看不到的功能直达接口一律 403（公开/机器通道豁免，见 role-gate.ts）。
app.use(roleGateMiddleware);

registerCommunicationRoutes(app);
registerProspectListRoutes(app);
registerSystemRoutes(app);
registerMailRoutes(app);
registerAuthRoutes(app);
registerOutreachRoutes(app);
registerDealsRoutes(app);
registerWorkspaceRoutes(app);
registerIamRoutes(app);
registerCustomersRoutes(app);
registerAiEngineRoutes(app);
registerLeadsRoutes(app);
registerLeadAdsRoutes(app);
registerCommissionRoutes(app);
registerKbRoutes(app);
registerExchangeRoutes(app);
registerKnowledgeExamsRoutes(app);
registerTradeDocumentsRoutes(app);
registerToolsRoutes(app);
registerOrganizationsRoutes(app);
registerAgentRoutes(app);
registerOrdersRoutes(app);
registerPaymentRoutes(app);
registerFilesRoutes(app);
registerLeadFinderRoutes(app);
registerProspectingRoutes(app);
registerReportsRoutes(app);
registerTranslationRoutes(app);
registerAutoSearchRoutes(app);
registerGoogleMapsRoutes(app);
registerProductListingRoutes(app);
registerAiStewardRoutes(app);
registerFileCenterRoutes(app);
registerTeamManagementRoutes(app);
registerMcpRoutes(app);
registerIndependentSiteRoutes(app);
registerFeishuRoutes(app);
registerWeComRoutes(app);
registerTelegramRoutes(app);
registerAiIntegrationRoutes(app);
registerScraplingRoutes(app);
registerAgentReachRoutes(app);
registerDuplicateRoutes(app);
registerCustomerDetailRoutes(app);

registerSwagger(app);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof MysqlDataImportError) {
    res.status(error.status).json({ message: error.message });
    return;
  }
  // 本机 CLI 不可用是「可恢复的执行环境问题」，不是服务器故障：
  // 必须把原因和 code 原样回给前端，否则用户只看到「服务器处理请求失败」，不知道该去起 Runner 还是换来源。
  if (error instanceof EngineUnavailableError) {
    res.status(error.status).json({ message: error.message, code: error.code, engineUnavailable: true });
    return;
  }
  if (error instanceof z.ZodError) {
    // 二开改动 2026-12-07：把第一条具体校验原因拼进 message，否则前端只看到
    // 笼统的「参数格式错误」，用户不知道是密码不够长还是邮箱不对。
    const first = error.issues[0];
    const detail = first?.message ? `：${first.message}` : "";
    res.status(400).json({ message: `参数格式错误${detail}`, issues: error.issues });
    return;
  }
  if (typeof error === "object" && error && "type" in error && error.type === "entity.too.large") {
    // 带上 code：前端要把「体积超限」翻译成「压缩图片/改用网盘链接」，而不是原样甩「请求内容过大」
    res.status(413).json({ message: "请求内容过大", code: "PAYLOAD_TOO_LARGE" });
    return;
  }
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ message: "JSON 格式不正确" });
    return;
  }
  if (typeof error === "object" && error && "status" in error) {
    const status = Number(error.status);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({ message: error instanceof Error ? error.message : "请求被拒绝" });
      return;
    }
  }
  if (process.env.NODE_ENV !== "test") console.error(error);
  res.status(500).json({ message: "服务器处理请求失败" });
});

if (process.env.NODE_ENV !== "test") {
  void startServer().catch((error) => {
    console.error("Service CRM CRM server startup failed:", error);
    process.exit(1);
  });
}

export {
  app,
  setBusinessCardRecognizerForTest,
  setOutboundEmailDispatchObserverForTest,
  normalizeCrmCompanyName,
  isSameProviderOpportunity
} from "./server-core.js";
