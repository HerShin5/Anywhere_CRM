import type {
  AiProviderProfile,
  ChannelAccount,
  ChatMessage,
  CommercialReadiness,
  Contact,
  Conversation,
  ConversationAnalysis,
  ConversationFollowUp,
  ConversationTraitFeedback,
  CrmSandboxContact,
  HealthStatus,
  MediaRetentionPolicy,
  RoutingResolution,
  RoutingRule,
  Translation,
  TranslationPreference
} from "@shared/types";
import type { AutomationDelivery, AutomationRun, AutomationRunResult, AutomationSettings, FollowupSyncItem, FollowupSyncRun, FollowupSyncRunResult } from "@shared/types";
import type { AutoChatDraft, AutoChatDraftStatus, AutoChatRunSummary, AutoChatSettings, CliEngineStatus, TrainingExportFormat, TrainingProfile } from "@shared/types";
import type {
  TrainingLibraryEntry,
  TrainingLibraryImportResult,
  TrainingLibraryKind,
  TrainingLibraryMatchResult,
  TrainingLibraryStatus
} from "@shared/types";

/** 训练库条目的入参：问答对必须有 question，其余三类只要求 answer。 */

/**
 * 插件页直连 CRM 后端（/api/todos 等）走同源 Cookie 会话，写操作必须带
 * x-csrf-token（gj_csrf Cookie，与 CRM 前端 api.ts 同口径）。此前漏带，
 * 转待办每次都被后端 403 拦下，界面又没显示错误，看起来就是点了没反应。
 */
function crmCsrfHeaders(): Record<string, string> {
  const match = document.cookie.split("; ").find((item) => item.startsWith("gj_csrf="));
  const token = match ? decodeURIComponent(match.slice("gj_csrf=".length)) : "";
  return token ? { "x-csrf-token": token } : {};
}

export interface TrainingLibraryInput {
  accountId?: string | null;
  kind: TrainingLibraryKind;
  question?: string;
  answer: string;
  tags?: string[];
  languages?: string[];
  priority?: number;
  enabled?: boolean;
}

export interface TrainingExportClientResult {
  format: TrainingExportFormat;
  fileName: string;
  conversationCount: number;
  messageCount: number;
  exchangeCount: number;
  characters: number;
  skippedConversations: number;
  sample: Array<{ conversationId: string; contactName: string; at: string; role: "customer" | "agent"; body: string }>;
  content: string;
}

export interface TrainingScope {
  accountId?: string;
  conversationIds?: string[];
  from?: string;
  to?: string;
}

export type IntegrationStrategy = "free_first" | "official_first" | "hybrid";

export interface IntegrationPreference {
  strategy: IntegrationStrategy;
  defaultProvider: "baileys" | "meta";
  updatedAt: string;
}

export interface RuntimeCapabilities {
  demoProviderEnabled: boolean;
  /** officialOnly 运行时 baileys 通道被禁用；界面据此做条件化提示，而非无条件常驻。 */
  officialOnly: boolean;
  providers: {
    demo: boolean;
    baileys: boolean;
    meta: boolean;
  };
}

export interface MetaAppConfig {
  id: string;
  name: string;
  appId: string;
  appSecretMask: string;
  verifyTokenMask: string;
  webhookKey?: string;
  webhookPath?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface MetaAccountConfiguration {
  accountId: string;
  appConfigId: string;
  appName?: string;
  wabaId: string;
  phoneNumberId: string;
  accessTokenMask: string;
  graphApiVersion: string;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  qualityRating?: string | null;
  lastVerifiedAt?: string | null;
  lastWebhookAt?: string | null;
  updatedAt?: string;
}

export interface CrmCustomerActivitySnapshot {
  id: string;
  type: string;
  content: string;
  operatorName?: string;
  nextReminder?: string;
  createdAt: string;
}

export interface ConversationIntelligenceSnapshot {
  analysis: ConversationAnalysis | null;
  followups: ConversationFollowUp[];
  feedback: ConversationTraitFeedback[];
}

export interface CrmCustomerSnapshot {
  id: string;
  company: string;
  contact: string;
  country?: string;
  whatsapp?: string;
  stage?: string;
  amount?: number;
  health?: number;
  grade?: string;
  ownerName?: string;
  pipelineStage?: string;
  pipelineAmount?: number;
  activeDealCount?: number;
  nextReminder?: string;
  lastActivityAt?: string;
  activities?: CrmCustomerActivitySnapshot[];
}

export interface CrmTodoSnapshot {
  id: string;
  title: string;
  priority: "high" | "medium" | "normal";
  dueAt: string;
  related?: string;
  customerId?: string;
  triggerKey?: string;
  done: boolean;
}

export interface WhatsAppHistoryPreview {
  messageCount: number;
  skippedLines: number;
  participants: string[];
  firstMessageAt: string | null;
  lastMessageAt: string | null;
  sample: Array<{ occurredAt: string; sender: string; body: string }>;
}

export interface WhatsAppHistoryImportResult {
  contact: Contact;
  conversation: Conversation;
  imported: number;
  duplicates: number;
  parsed: number;
  analysis: ConversationAnalysis;
}

export interface CrmMe {
  userId: string;
  role: string;
}

/** 会话/联系人真分页信封：带 q/page/pageSize（或 limit/offset）时服务端返回。 */
export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  /** 联系人分页专用：当前账号已关联 CRM 客户数（与列表徽标同口径）。 */
  linkedTotal?: number;
}

export interface ListPageParams {
  accountId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
  origin?: string;
}

/** 英文报错统一中文：后端 error 原文不直接上屏。 */
export function humanizeWaError(message: string, status?: number): string {
  const m = String(message || "");
  if (/[\u4e00-\u9fff]/.test(m)) return m;
  if (/not connected|disconnected|connection closed|socket/i.test(m)) return "WhatsApp 账号未连接或已断开，请重新扫码连接后再试。";
  if (/not found/i.test(m)) return "没找到对应的会话或联系人，请刷新后重试。";
  if (/official|baileys|demo provider|disabled/i.test(m)) return "该 WhatsApp 通道未开通，已有联系人可查看；请改用 Meta 官方通道。";
  if (/unauthorized|forbidden|permission/i.test(m)) return "当前账号没有这个操作权限。";
  if (/timeout|timed out/i.test(m)) return "请求超时，请检查网络后重试。";
  if (/rate|too many/i.test(m)) return "操作太频繁，请稍后再试。";
  if (/invalid|required/i.test(m)) return "填写内容不正确，请检查后重试。";
  return status ? `操作失败（${status}），请稍后重试。` : "操作失败，请稍后重试。";
}

const pluginBasePath = import.meta.env.BASE_URL.replace(/\/$/u, "");

class ApiClient {
  private async request<T>(path: string, options?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${pluginBasePath}/api${path}`, {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout((options?.method || "GET").toUpperCase() === "GET" ? 10_000 : 30_000),
        ...options,
        headers: {
          "content-type": "application/json",
          // CRM 代理层对 Cookie 会话写请求强制 CSRF 校验；缺头会被 403 拦在插件外。
          ...((options?.method || "GET").toUpperCase() !== "GET"
            ? { "x-csrf-token": document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith("gj_csrf="))?.slice("gj_csrf=".length) || "" }
            : {}),
          ...options?.headers
        }
      });
    } catch {
      throw new Error("连接插件服务失败，请检查网络后重试");
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string; message?: string; details?: { fieldErrors?: Record<string, string[]>; formErrors?: string[] } };
      const fieldMsg = payload.details?.fieldErrors ? Object.values(payload.details.fieldErrors).flat().find(Boolean) : undefined;
      throw new Error(fieldMsg || humanizeWaError(payload.error ?? payload.message ?? (response.status === 502 ? "WhatsApp 插件服务不可用（未启动或未部署）" : ""), response.status));
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  health = () => this.request<HealthStatus>("/health");
  capabilities = () => this.request<RuntimeCapabilities>("/v1/capabilities");
  /** 当前登录用户的 CRM 角色（按角色藏标签用；拿不到时后端默认给 sales）。 */
  me = () => this.request<CrmMe>("/v1/me");
  commercialReadiness = () => this.request<CommercialReadiness>("/v1/commercial-readiness");
  accounts = () => this.request<ChannelAccount[]>("/v1/accounts");
  createAccount = (input: object) =>
    this.request<ChannelAccount>("/v1/accounts", { method: "POST", body: JSON.stringify(input) });
  connectAccount = (id: string) => this.request<ChannelAccount>(`/v1/accounts/${id}/connect`, { method: "POST" });
  logoutAccount = (id: string) => this.request<ChannelAccount>(`/v1/accounts/${id}/logout`, { method: "POST" });
  deleteAccount = (id: string) => this.request<void>(`/v1/accounts/${id}`, { method: "DELETE" });
  syncContacts = (id: string) => this.request<{ count: number }>(`/v1/accounts/${id}/sync/contacts`, { method: "POST" });

  contacts = (accountId?: string) =>
    this.request<Contact[]>(`/v1/contacts${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`);
  contactsPage = (params: ListPageParams) => {
    const query = new URLSearchParams();
    if (params.accountId) query.set("accountId", params.accountId);
    query.set("q", params.q ?? "");
    query.set("page", String(params.page ?? 1));
    query.set("pageSize", String(params.pageSize ?? 50));
    if (params.origin && params.origin !== "all") query.set("origin", params.origin);
    return this.request<PagedResult<Contact>>(`/v1/contacts?${query.toString()}`);
  };
  createContact = (input: { accountId: string; displayName: string; phone: string; createCrmContact?: boolean }) =>
    this.request<{ contact: Contact; conversation: Conversation; crmContact: CrmSandboxContact | null }>("/v1/contacts", {
      method: "POST",
      body: JSON.stringify(input)
    });
  createContactConversation = (contactId: string) =>
    this.request<Conversation>(`/v1/contacts/${contactId}/conversation`, { method: "POST" });
  deleteContact = (contactId: string) =>
    this.request<{ deleted: boolean; contactId: string; deletedConversations: number; deletedMessages: number }>(
      `/v1/contacts/${contactId}`,
      { method: "DELETE" }
    );
  conversations = (accountId?: string) =>
    this.request<Conversation[]>(`/v1/conversations${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`);
  conversationsPage = (params: ListPageParams) => {
    const query = new URLSearchParams();
    if (params.accountId) query.set("accountId", params.accountId);
    query.set("q", params.q ?? "");
    query.set("page", String(params.page ?? 1));
    query.set("pageSize", String(params.pageSize ?? 50));
    return this.request<PagedResult<Conversation>>(`/v1/conversations?${query.toString()}`);
  };
  messages = (conversationId: string) => this.request<ChatMessage[]>(`/v1/conversations/${conversationId}/messages`);
  conversationIntelligence = async (conversationId: string): Promise<ConversationIntelligenceSnapshot> => {
    const snapshot = await this.request<Partial<ConversationIntelligenceSnapshot>>(`/v1/conversations/${conversationId}/intelligence`);
    return {
      analysis: snapshot.analysis ?? null,
      followups: Array.isArray(snapshot.followups) ? snapshot.followups : [],
      feedback: Array.isArray(snapshot.feedback) ? snapshot.feedback : []
    };
  };
  analyzeConversation = (conversationId: string) => this.request<{ analysis: ConversationAnalysis; followups: ConversationFollowUp[] }>(`/v1/conversations/${conversationId}/intelligence/analyze`, { method: "POST" });
  saveTraitFeedback = (conversationId: string, input: { traitKey: string; traitLabel: string; verdict: ConversationTraitFeedback["verdict"]; correctionText?: string }) =>
    this.request<ConversationIntelligenceSnapshot>(`/v1/conversations/${conversationId}/intelligence/feedback`, { method: "PUT", body: JSON.stringify(input) });
  deleteTraitFeedback = (conversationId: string, traitKey: string) =>
    this.request<ConversationIntelligenceSnapshot>(`/v1/conversations/${conversationId}/intelligence/feedback/${encodeURIComponent(traitKey)}`, { method: "DELETE" });
  updateFollowup = (id: string, status: ConversationFollowUp["status"]) => this.request<ConversationFollowUp>(`/v1/followups/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
  completeCrmTodo = async (id: string): Promise<CrmTodoSnapshot> => {
    const response = await fetch(`/api/todos/${encodeURIComponent(id)}/complete`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...crmCsrfHeaders() },
      body: JSON.stringify({ completionResult: "已从即刻沟通客户跟进面板完成" })
    });
    const payload = (await response.json().catch(() => ({}))) as { todo?: CrmTodoSnapshot; message?: string };
    if (!response.ok || !payload.todo) throw new Error(payload.message ?? `Anywhere 待办完成失败 (${response.status})`);
    return payload.todo;
  };
  createAnywhereTodo = async (input: { title: string; priority: ConversationFollowUp["priority"]; dueAt: string; related: string; customerId?: string; triggerKey?: string }): Promise<{ todo?: CrmTodoSnapshot; deduplicated?: boolean }> => {
    const response = await fetch("/api/todos", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...crmCsrfHeaders() },
      body: JSON.stringify({ ...input, type: "customer" })
    });
    const payload = (await response.json().catch(() => ({}))) as { todo?: CrmTodoSnapshot; deduplicated?: boolean; message?: string };
    if (!response.ok) throw new Error(payload.message ?? `转待办失败（${response.status}），请刷新页面后重试。`);
    return payload;
  };
  sendMessage = (conversationId: string, input: { accountId: string; clientMessageId: string; body: string }) =>
    this.request<ChatMessage>(`/v1/conversations/${conversationId}/messages`, {
      method: "POST",
      body: JSON.stringify(input)
    });
  sendMedia = async (conversationId: string, input: {
    accountId: string;
    clientMessageId: string;
    kind: "image" | "video" | "file";
    file: File;
    caption: string;
  }): Promise<ChatMessage> => {
    const query = new URLSearchParams({
      accountId: input.accountId,
      clientMessageId: input.clientMessageId,
      kind: input.kind,
      fileName: input.file.name,
      mimeType: input.file.type || "application/octet-stream",
      caption: input.caption
    });
    const response = await fetch(`${pluginBasePath}/api/v1/conversations/${conversationId}/media?${query.toString()}`, {
      method: "POST",
      // 经后端代理转发（cookie 在后端验、换插件令牌）：写请求必须带 CSRF 头，
      // 与 request() 同口径，缺头会被代理层 403 拦在插件外。
      credentials: "include",
      headers: {
        "content-type": input.file.type || "application/octet-stream",
        "x-csrf-token": document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith("gj_csrf="))?.slice("gj_csrf=".length) || ""
      },
      body: input.file
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string; message?: string; details?: { fieldErrors?: Record<string, string[]>; formErrors?: string[] } };
      const fieldMsg = payload.details?.fieldErrors ? Object.values(payload.details.fieldErrors).flat().find(Boolean) : undefined;
      throw new Error(fieldMsg || humanizeWaError(payload.error ?? payload.message ?? (response.status === 502 ? "WhatsApp 插件服务不可用（未启动或未部署）" : ""), response.status));
    }
    return response.json() as Promise<ChatMessage>;
  };
  revokeMessage = (messageId: string, accountId: string) =>
    this.request<ChatMessage>(`/v1/messages/${messageId}/revoke`, {
      method: "POST",
      body: JSON.stringify({ accountId })
    });
  mediaUrl = (messageId: string) => `${pluginBasePath}/api/v1/messages/${messageId}/media`;
  mediaRetention = () => this.request<MediaRetentionPolicy>("/v1/media-retention");
  updateMediaRetention = (input: Pick<MediaRetentionPolicy, "mode" | "days">) =>
    this.request<MediaRetentionPolicy>("/v1/media-retention", { method: "PUT", body: JSON.stringify(input) });
  sendTemplateMessage = (
    conversationId: string,
    input: { accountId: string; clientMessageId: string; templateName: string; languageCode: string; bodyParameters: string[] }
  ) => this.request<ChatMessage>(`/v1/conversations/${conversationId}/template-messages`, {
    method: "POST",
    body: JSON.stringify(input)
  });
  translateMessage = (messageId: string) =>
    this.request<Translation>(`/v1/messages/${messageId}/translations`, { method: "POST" });

  translationPreference = () => this.request<TranslationPreference>("/v1/translation/preferences");
  updateTranslationPreference = (input: Partial<TranslationPreference>) =>
    this.request<TranslationPreference>("/v1/translation/preferences", { method: "PUT", body: JSON.stringify(input) });
  aiProviders = () => this.request<AiProviderProfile[]>("/v1/ai/providers");
  createAiProvider = (input: object) =>
    this.request<AiProviderProfile>("/v1/ai/providers", { method: "POST", body: JSON.stringify(input) });
  updateAiProvider = (id: string, input: object) =>
    this.request<AiProviderProfile>(`/v1/ai/providers/${id}`, { method: "PUT", body: JSON.stringify(input) });
  testAiProvider = (id: string) =>
    this.request<{ ok: boolean; text?: string; error?: string }>(`/v1/ai/providers/${id}/test`, { method: "POST" });
  deleteAiProvider = (id: string) =>
    this.request<void>(`/v1/ai/providers/${id}`, { method: "DELETE" });

  integrationPreference = () => this.request<IntegrationPreference>("/v1/integration/preference");
  automationSettings = () => this.request<AutomationSettings>("/v1/automation/settings");
  updateAutomationSettings = (input: Pick<AutomationSettings, "analysisIntervalHours" | "intelligenceMode" | "intelligenceProviderId" | "dailyTodoHour" | "dailyTodoMinute" | "timezone" | "enabled">) => this.request<AutomationSettings>("/v1/automation/settings", { method: "PUT", body: JSON.stringify(input) });
  runAutomation = () => this.request<AutomationRunResult>("/v1/automation/run", { method: "POST" });
  automationRuns = (limit = 12) => this.request<AutomationRun[]>(`/v1/automation/runs?limit=${limit}`);
  automationDeliveries = (limit = 30) => this.request<AutomationDelivery[]>(`/v1/automation/deliveries?limit=${limit}`);
  // ---- 跟进同步（WhatsApp 对话 → CRM 客户跟进）----
  updateFollowupSyncSettings = (input: { enabled: boolean; hour: number; minute: number }) =>
    this.request<AutomationSettings>("/v1/automation/followup-sync/settings", { method: "PUT", body: JSON.stringify(input) });
  runFollowupSync = () => this.request<FollowupSyncRunResult>("/v1/automation/followup-sync/run", { method: "POST" });
  followupSyncRuns = (limit = 10) => this.request<FollowupSyncRun[]>(`/v1/automation/followup-sync/runs?limit=${limit}`);
  followupSyncRunItems = (runId: string) => this.request<FollowupSyncItem[]>(`/v1/automation/followup-sync/runs/${runId}`);
  previewWhatsAppHistory = (input: { content: string; dateOrder: "dmy" | "mdy" }) => this.request<WhatsAppHistoryPreview>("/v1/imports/whatsapp-text/preview", { method: "POST", body: JSON.stringify(input) });
  importWhatsAppHistory = (input: { accountId: string; phone: string; displayName: string; customerSender: string; content: string; dateOrder: "dmy" | "mdy" }) => this.request<WhatsAppHistoryImportResult>("/v1/imports/whatsapp-text", { method: "POST", body: JSON.stringify(input) });
  updateIntegrationPreference = (input: Pick<IntegrationPreference, "strategy" | "defaultProvider">) =>
    this.request<IntegrationPreference>("/v1/integration/preference", { method: "PUT", body: JSON.stringify(input) });
  metaApps = () => this.request<MetaAppConfig[]>("/v1/meta/apps");
  createMetaApp = (input: { name: string; appId: string; appSecret: string; verifyToken: string }) =>
    this.request<MetaAppConfig>("/v1/meta/apps", { method: "POST", body: JSON.stringify(input) });
  metaConfigurations = () => this.request<MetaAccountConfiguration[]>("/v1/meta/configurations");
  metaAccountConfiguration = (accountId: string) =>
    this.request<MetaAccountConfiguration>(`/v1/accounts/${accountId}/meta`);
  updateMetaAccountConfiguration = (
    accountId: string,
    input: { appConfigId: string; wabaId: string; phoneNumberId: string; accessToken: string; graphApiVersion: string }
  ) => this.request<MetaAccountConfiguration>(`/v1/accounts/${accountId}/meta`, { method: "PUT", body: JSON.stringify(input) });

  routingRules = () => this.request<RoutingRule[]>("/v1/routing/rules");
  routingRulesPage = (params: ListPageParams) => {
    const query = new URLSearchParams();
    query.set("q", params.q ?? "");
    query.set("page", String(params.page ?? 1));
    query.set("pageSize", String(params.pageSize ?? 50));
    return this.request<PagedResult<RoutingRule>>(`/v1/routing/rules?${query.toString()}`);
  };
  createRoutingRule = (input: object) =>
    this.request<RoutingRule>("/v1/routing/rules", { method: "POST", body: JSON.stringify(input) });
  updateRoutingRule = ({ id, input }: { id: string; input: object }) =>
    this.request<RoutingRule>(`/v1/routing/rules/${id}`, { method: "PUT", body: JSON.stringify(input) });
  deleteRoutingRule = (id: string) => this.request<void>(`/v1/routing/rules/${id}`, { method: "DELETE" });
  resolveRouting = (leadType: string, region: string) =>
    this.request<RoutingResolution>(
      "/v1/routing/resolve",
      { method: "POST", body: JSON.stringify({ leadType, region }) }
    );

  crmContacts = async (): Promise<CrmSandboxContact[]> => {
    try {
      const response = await fetch("/api/customers?scope=team&page=1&pageSize=100", { credentials: "include", signal: AbortSignal.timeout(10_000) });
      if (response.ok) {
        const payload = (await response.json()) as { customers?: Array<{ id: string; company: string; contact?: string; whatsapp?: string; createdAt?: string }> };
        return (payload.customers ?? [])
          .map((customer) => ({ id: customer.id, phone: customer.whatsapp ?? "", name: customer.contact || customer.company, source: "anywhere_crm", sourceContactId: customer.id, createdAt: customer.createdAt ?? new Date().toISOString() }))
          .filter((customer) => /^\+[1-9]\d{7,14}$/u.test(customer.phone));
      }
    } catch {
      // Standalone desktop mode may not have the parent CRM API.
    }
    return this.request<CrmSandboxContact[]>("/v1/crm/contacts");
  };
  crmCustomers = async (): Promise<CrmCustomerSnapshot[]> => {
    const response = await fetch("/api/customers?scope=team&page=1&pageSize=100", { credentials: "include", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`读取 CRM 客户失败 (${response.status})`);
    const payload = (await response.json()) as { customers?: CrmCustomerSnapshot[] };
    return payload.customers ?? [];
  };
  crmTodos = async (): Promise<CrmTodoSnapshot[]> => {
    const response = await fetch("/api/todos", { credentials: "include", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`读取 CRM 待办失败 (${response.status})`);
    const payload = (await response.json()) as { todos?: CrmTodoSnapshot[] };
    return payload.todos ?? [];
  };
  createCustomerActivity = (customerId: string, input: { type: "call" | "email" | "whatsapp" | "wechat" | "meeting" | "note"; content: string; nextReminder?: string }) =>
    fetch(`/api/customers/${encodeURIComponent(customerId)}/activities`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", ...crmCsrfHeaders() },
      body: JSON.stringify(input)
    }).then(async (response) => {
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { message?: string }).message ?? `记录客户互动失败 (${response.status})`);
      return response.json() as Promise<{ activity: CrmCustomerActivitySnapshot }>;
    });
  importCrmContact = ({ crmContactId, accountId, externalContact }: { crmContactId: string; accountId: string; externalContact?: { id: string; name: string; phone: string } }) =>
    this.request<{ contact: Contact; conversation: Conversation; crmContact: CrmSandboxContact }>(`/v1/crm/contacts/${crmContactId}/import`, {
      method: "POST",
      body: JSON.stringify({ accountId, externalContact })
    });
  createCrmContact = (contactId: string) =>
    this.request<{ crmContact: CrmSandboxContact; customer: { id: string; company: string }; created: boolean }>(`/v1/contacts/${contactId}/crm-create`, { method: "POST" });
  simulateInbound = (input: { accountId: string; displayName: string; phone: string; body: string }) =>
    this.request<ChatMessage>("/v1/demo/inbound", { method: "POST", body: JSON.stringify(input) });

  trainingProfiles = () => this.request<TrainingProfile[]>("/v1/training/profiles");
  trainingProfile = (id: string) => this.request<TrainingProfile>(`/v1/training/profiles/${id}`);
  exportTrainingData = (input: TrainingScope & { format: TrainingExportFormat }) =>
    this.request<TrainingExportClientResult>("/v1/training/export", { method: "POST", body: JSON.stringify(input) });
  trainProfile = (input: TrainingScope & { name: string; useAi?: boolean; providerId?: string }) =>
    this.request<{ profile: TrainingProfile; reused: boolean }>("/v1/training/profiles", { method: "POST", body: JSON.stringify(input) });
  deleteTrainingProfile = (id: string) => this.request<void>(`/v1/training/profiles/${id}`, { method: "DELETE" });

  /**
   * 训练库（自动回复的专用语料库）。
   *
   * ⚠️ `status` 缺省 = **只出 active**（与提示词同口径）。导入进来的样本是 `candidate`，
   * 不传 status 是看不到它们的 —— 候选区必须显式 `status: "candidate"` 或 `"all"`。
   */
  trainingLibrary = (options: { kinds?: TrainingLibraryKind[]; enabledOnly?: boolean; status?: "all" | TrainingLibraryStatus } = {}) => {
    const query = new URLSearchParams();
    if (options.kinds?.length) query.set("kind", options.kinds.join(","));
    if (options.enabledOnly) query.set("enabled", "true");
    if (options.status) query.set("status", options.status);
    const suffix = query.toString();
    return this.request<TrainingLibraryEntry[]>(`/v1/training/library${suffix ? `?${suffix}` : ""}`);
  };
  saveTrainingLibraryEntry = (input: TrainingLibraryInput) =>
    this.request<TrainingLibraryEntry>("/v1/training/library", { method: "POST", body: JSON.stringify(input) });
  updateTrainingLibraryEntry = (id: string, input: TrainingLibraryInput) =>
    this.request<TrainingLibraryEntry>(`/v1/training/library/${id}`, { method: "PATCH", body: JSON.stringify(input) });
  deleteTrainingLibraryEntry = (id: string) => this.request<void>(`/v1/training/library/${id}`, { method: "DELETE" });
  /**
   * 候选批量确认 / 丢弃（一次 ≤20）。
   * `confirm` → active 且启用（从这一刻进提示词）；`drop` → 归档留痕（不再被下次导入加回来）。
   */
  reviewTrainingLibraryCandidates = (ids: string[], action: "confirm" | "drop") =>
    this.request<{ changed: number; status: TrainingLibraryStatus }>("/v1/training/library/confirm", {
      method: "POST",
      body: JSON.stringify({ ids, action })
    });
  /** 幂等导入：同一条问答已经存在时只累加 skipped，不会重复入库。 */
  importTrainingLibrary = (profileId: string) =>
    this.request<TrainingLibraryImportResult>("/v1/training/library/import", { method: "POST", body: JSON.stringify({ profileId }) });
  /** 命中预览：不真发消息，先看「客户这句话会用到库里哪几条」。 */
  matchTrainingLibrary = (input: { body: string; accountId?: string }) =>
    this.request<TrainingLibraryMatchResult>("/v1/training/library/match", { method: "POST", body: JSON.stringify(input) });
  /** Markdown 导出走 text 响应，不能用 JSON 请求器。 */
  exportTrainingLibraryMarkdown = async (): Promise<string> => {
    const response = await fetch("/api/v1/training/library/export.md", { credentials: "include" });
    if (!response.ok) throw new Error(`导出训练库失败 (${response.status})`);
    return response.text();
  };

  autoChatSettings = (accountId?: string) =>
    this.request<AutoChatSettings>(`/v1/auto-chat/settings${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`);
  updateAutoChatSettings = (input: Partial<AutoChatSettings> & { enabled: boolean; mode: AutoChatSettings["mode"] }) =>
    this.request<AutoChatSettings>("/v1/auto-chat/settings", { method: "PUT", body: JSON.stringify(input) });
  runAutoChat = (input: { accountId?: string } = {}) =>
    this.request<AutoChatRunSummary>("/v1/auto-chat/run", { method: "POST", body: JSON.stringify(input) });
  autoChatDrafts = (options: { statuses?: AutoChatDraftStatus[]; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (options.statuses?.length) query.set("status", options.statuses.join(","));
    if (options.limit) query.set("limit", String(options.limit));
    const suffix = query.toString();
    return this.request<AutoChatDraft[]>(`/v1/auto-chat/drafts${suffix ? `?${suffix}` : ""}`);
  };
  sendAutoChatDraft = (id: string, body?: string) =>
    this.request<AutoChatDraft>(`/v1/auto-chat/drafts/${id}/send`, { method: "POST", body: JSON.stringify(body ? { body } : {}) });
  dismissAutoChatDraft = (id: string) =>
    this.request<AutoChatDraft>(`/v1/auto-chat/drafts/${id}/dismiss`, { method: "POST" });
  /** 本机 WorkBuddy CLI 引擎的能力状态；refresh 会强制重探，跳过 5 分钟缓存。 */
  autoChatEngine = (refresh = false) =>
    this.request<CliEngineStatus>(`/v1/auto-chat/engine${refresh ? "?refresh=true" : ""}`);
}

export const api = new ApiClient();
