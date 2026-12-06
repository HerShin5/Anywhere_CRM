import { CrmUnavailableError, crmRequestJson, crmTransportUnavailableReason, resolveCrmTransport } from "./crm-client.js";
export { CrmUnavailableError } from "./crm-client.js";
/**
 * CRM「资源中心」通道（`docs/RESOURCE-HUB-DESIGN.md` 的 4 个 /api/agent/resources* 接口）。
 *
 * 与 `CrmClient` 的分工：`CrmClient` 是只读的客户/报价/知识通道（GET only）；
 * 这里走的是资源中心的 POST 接口（长对话载荷 + 有副作用的 reveal/feedback）。
 * 两者共用同一份 transport 与自签 token 口径，避免超时/鉴权行为分叉。
 *
 * ⚠️ 真实外链**只从 reveal 拿**，而且只在业务员真的点了「复制链接 / 打开」时调用。
 * 推荐结果里永远不含 URL —— 这不是约定，是 CRM 侧的类型层面就下不来的。
 */
export const RESOURCE_LIST_PATH = "/api/agent/resources";
export const RESOURCE_RECOMMEND_PATH = "/api/agent/resources/recommend";
export const RESOURCE_FEEDBACK_PATH = "/api/agent/resources/feedback";
export const RESOURCE_STATS_PATH = "/api/agent/resources/stats";
/**
 * 资料库目录快照（文件中心的治理视图）。
 *
 * 与 `RESOURCE_LIST_PATH` 的分工：`list` 回答「有哪些资料可以推」（四源混合、
 * 只出 published、按可达性过滤），`catalog` 回答「资料库里有什么、治理到什么程度」
 * （单看文件中心，带词表 / 质量标记 / 两池归属 / 含草稿与归档的全量计数 + `since` 增量）。
 */
export const RESOURCE_CATALOG_PATH = "/api/agent/resources/catalog";
export function resourceRevealPath(sourceType, id) {
    return `/api/agent/resources/${encodeURIComponent(sourceType)}/${encodeURIComponent(id)}/reveal`;
}
export const RESOURCE_SOURCE_TYPES = ["file", "skill", "knowledge", "product"];
/** 现场对话 → CRM 的 conversation 形状。inbound = 客户说，outbound = 我方说。 */
export function toCrmConversation(messages) {
    return messages
        .map((message) => ({
        role: message.direction === "inbound" ? "customer" : "agent",
        text: String(message.body || "").trim()
    }))
        .filter((message) => message.text.length > 0)
        .slice(-20);
}
export class ResourceHubClient {
    transport;
    constructor(options) {
        this.transport = resolveCrmTransport(options);
    }
    get configured() {
        return Boolean(this.transport.baseUrl && this.transport.jwtSecret);
    }
    unavailableReason() {
        return crmTransportUnavailableReason(this.transport);
    }
    async list(userId, options = {}) {
        return crmRequestJson(this.transport, userId, RESOURCE_LIST_PATH, {
            method: "GET",
            query: {
                q: options.q,
                sourceType: options.sourceType,
                category: options.category,
                fileType: options.fileType,
                limit: options.limit,
                // 插件面板的目录检索只给「点了能拿到东西」的资料（CRM 侧可达性闸，G5）。
                // CRM 自己的治理视图不传这个参数，那里「待补链接」正是要展示的对象。
                reachable: "1"
            }
        });
    }
    async recommend(userId, input) {
        if (!input.conversation.length)
            throw new CrmUnavailableError("没有可用的对话内容，无法推荐资料");
        return crmRequestJson(this.transport, userId, RESOURCE_RECOMMEND_PATH, {
            method: "POST",
            timeoutMs: input.timeoutMs,
            body: {
                conversation: input.conversation,
                customerId: input.customerId ?? "",
                conversationKey: input.conversationKey ?? "",
                limit: input.limit ?? 6,
                ...(input.sourceTypes?.length ? { sourceTypes: input.sourceTypes } : {}),
                signal: input.signal ?? "manual",
                ...(input.queryVector?.length ? { queryVector: input.queryVector } : {})
            }
        });
    }
    async reveal(userId, sourceType, id, body = {}) {
        return crmRequestJson(this.transport, userId, resourceRevealPath(sourceType, id), {
            method: "POST",
            body: { reason: body.reason ?? "", conversationKey: body.conversationKey ?? "" }
        });
    }
    async feedback(userId, items, conversationKey = "") {
        return crmRequestJson(this.transport, userId, RESOURCE_FEEDBACK_PATH, {
            method: "POST",
            body: { items, conversationKey }
        });
    }
    /** 推荐效果报表（docs/RESOURCE-FEEDBACK-REPORT-DESIGN.md）。days ∈ [1,90]。 */
    async stats(userId, days = 30) {
        return crmRequestJson(this.transport, userId, RESOURCE_STATS_PATH, {
            method: "GET",
            query: { days }
        });
    }
    /**
     * 资料库目录快照（文件中心的治理视图）。
     *
     * 与 `list` 的区别不只是字段多几个：`list` 是**为了推**（四源混合、只出 published、
     * 默认按可达性过滤掉没链接的），`catalog` 是**为了治**（只看文件中心，带词表、
     * 质量标记、两池归属、含草稿与归档的全量计数）。所以它**不过滤可达性** ——
     * 「待补链接」正是要治理的对象，滤掉就看不见了。
     *
     * `since` 传上次响应的 `revision.latestUpdatedAt` 即得增量。
     */
    async catalog(userId, options = {}) {
        return crmRequestJson(this.transport, userId, RESOURCE_CATALOG_PATH, {
            method: "GET",
            query: { since: options.since, limit: options.limit }
        });
    }
}
//# sourceMappingURL=crm-resources.js.map