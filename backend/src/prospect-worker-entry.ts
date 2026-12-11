import {
  validateAuthSecurity
} from "./auth.js";
import {
  validateAgentJobSecurity
} from "./agent-job-security.js";
import {
  validateProviderCredentialSecurity
} from "./credential-security.js";
import {
  validateMarketOpportunityCursorSecurity
} from "./market-opportunity-list.js";
import { createMysqlStore } from "./mysql-store.js";
import {
  ProspectWorkerService
} from "./prospect-worker-service.js";
import {
  validateProspectRunSecurity
} from "./prospect-runs.js";
import { loadLocalEnv } from "./runtime-env.js";
import {
  validateTradeObservationCursorSecurity
} from "./trade-observation-list.js";

loadLocalEnv();

process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection] worker 后台异步任务失败（已记录，进程继续运行）:", reason);
});

async function startProspectWorker() {
  validateAuthSecurity();
  validateProviderCredentialSecurity();
  validateAgentJobSecurity();
  validateTradeObservationCursorSecurity();
  validateMarketOpportunityCursorSecurity();
  validateProspectRunSecurity();
  const store = await createMysqlStore({ processRole: "worker" });
  const service = new ProspectWorkerService({ store });
  await service.start();
  console.log("Service CRM CRM independent prospect worker started");

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(
      `Service CRM CRM prospect worker received ${signal}, shutting down`
    );
    try {
      await service.stop();
      await store.close?.();
      process.exit(0);
    } catch (error) {
      console.error(
        "Service CRM CRM prospect worker shutdown failed: "
        + (error instanceof Error ? error.message : String(error))
      );
      process.exit(1);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM").catch((error) => console.error("[prospect-worker-entry] shutdown 后台任务失败:", error)));
  process.once("SIGINT", () => void shutdown("SIGINT").catch((error) => console.error("[prospect-worker-entry] shutdown 后台任务失败:", error)));
}

if (process.env.NODE_ENV !== "test") {
  void startProspectWorker().catch((error) => {
    console.error(
      "Service CRM CRM prospect worker startup failed: "
      + (error instanceof Error ? error.message : String(error))
    );
    process.exit(1);
  });
}
