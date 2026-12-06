/**
* 翻译插件 · CRM 侧 API 路由（2026-12-06，第二批功能：获客核心）。
*
* 对标 Kevin 视频 #34（翻译插件大更新）、#12（网页端对话翻译插件）、
* #23（翻译 SKILL 制作思考）：
* - 网页端对话实时翻译（中英互译，自动检测对方语言、自动跟随）
* - 翻译记录同步到 CRM 客户跟进记录
* - 支持 WhatsApp、邮件、网页聊天全渠道
* - 翻译历史可查询
*
* 安全注意（不要破坏已修复漏洞）：
* - 全部接口 requireAuth；历史查询强制按 teamId 过滤（P0-2 / N2 教训）。
* - 同步跟进、读写偏好必须经 findWritableCustomer 校验客户归属，
* 跨租户客户一律返回 404（不泄露存在性）。
* - 翻译走 translation-plugin.ts 的 translateText，内部用 callAiModel，
* 其 createAiHttpClient 已做 SSRF 防护；本文件不直接 fetch AI 端点。
* - 文本长度上限 4000 字符（MAX_TRANSLATE_CHARS），防 AI 成本放大（CV-11）。
*/
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { getStore } from "../store.js";
import { asyncRoute, findWritableCustomer } from "../server-core.js";
import { LANGUAGE_NAMES, MAX_TRANSLATE_CHARS, SUPPORTED_LANGUAGES, detectLanguage, isSupportedLanguage, isTranslatable, normalizeLanguage, translateText } from "../translation-plugin.js";
const CHANNELS = ["whatsapp", "email", "webchat", "manual"];
function ensureTranslationCollections(store) {
    store.translationHistory ||= [];
    store.translationPreferences ||= [];
    return store;
}
/** 渠道 → 客户跟进记录类型。 */
function activityTypeForChannel(channel) {
    if (channel === "whatsapp")
        return "whatsapp";
    if (channel === "email")
        return "email";
    return "note";
}
export function registerTranslationRoutes(app) {
    /**
    * 翻译一段文本（实时翻译核心接口）。
    * 请求：{ text, channel, customerId?, leadId?, targetLanguage?, autoTranslate?}
    * 响应：{ translation: TranslationRecord}，附带译文与语言信息。
    * 未配置 AI 模型时 translated=false + reason=no_model，不阻断前端录入。
    */
    app.post("/api/translation/translate", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({
            text: z.string().trim().min(1).max(MAX_TRANSLATE_CHARS),
            channel: z.enum(["whatsapp", "email", "webchat", "manual"]).default("manual"),
            customerId: z.string().trim().max(100).optional(),
            leadId: z.string().trim().max(100).optional(),
            targetLanguage: z.string().trim().max(10).optional(),
            autoSyncToCustomer: z.boolean().optional().default(false)
        });
        const body = schema.parse(req.body);
        const store = ensureTranslationCollections(getStore());
        // 关联客户时先校验归属：跨租户客户一律 404。
        let customer = null;
        if (body.customerId) {
            customer = findWritableCustomer(req.user, body.customerId, res);
            if (!customer)
                return;
        }
        const result = await translateText(req.user, body.text, {
            channel: body.channel,
            customerId: body.customerId,
            leadId: body.leadId,
            targetLanguage: body.targetLanguage
        });
        const record = {
            id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            teamId: req.user.teamId,
            ownerId: req.user.id,
            channel: body.channel,
            customerId: body.customerId,
            leadId: body.leadId,
            originalText: result.originalText,
            translatedText: result.translatedText,
            sourceLanguage: result.sourceLanguage,
            targetLanguage: result.targetLanguage,
            syncedToCustomer: false,
            createdAt: new Date().toISOString()
        };
        store.translationHistory.unshift(record);
        // autoSyncToCustomer=true 且有关联客户时，直接写入跟进记录。
        if (body.autoSyncToCustomer && customer && result.translated) {
            const activity = {
                id: `ca_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                customerId: customer.id,
                type: activityTypeForChannel(body.channel),
                content: `${result.originalText}\n译文：${result.translatedText}`,
                operatorId: req.user.id,
                nextReminder: "",
                createdAt: new Date().toISOString()
            };
            store.customerActivities.unshift(activity);
            record.syncedToCustomer = true;
        }
        await store.persist();
        res.json({ translation: record, translated: result.translated, reason: result.reason });
    }));
    /**
    * 仅检测语言，不调用 AI。
    * 请求：{ text}，响应：{ language, name, translatable}。
    */
    app.post("/api/translation/detect", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({ text: z.string().trim().min(1).max(MAX_TRANSLATE_CHARS) });
        const body = schema.parse(req.body);
        const language = detectLanguage(body.text);
        res.json({
            language,
            name: LANGUAGE_NAMES[language] ?? language,
            translatable: isTranslatable(body.text)
        });
    }));
    /**
    * 查询翻译历史（本团队可见范围）。
    * 查询参数：channel / customerId / leadId / q（原文或译文关键字）/ limit / offset。
    * 强制 teamId 过滤：即使传了别人的 customerId 也只能看到本团队记录。
    */
    app.get("/api/translation/history", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({
            channel: z.enum(["whatsapp", "email", "webchat", "manual"]).optional(),
            customerId: z.string().trim().max(100).optional(),
            leadId: z.string().trim().max(100).optional(),
            q: z.string().trim().max(200).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(20),
            offset: z.coerce.number().int().min(0).default(0)
        });
        const query = schema.parse(req.query);
        const store = ensureTranslationCollections(getStore());
        let items = store.translationHistory.filter((item) => item.teamId === req.user.teamId);
        if (query.channel)
            items = items.filter((item) => item.channel === query.channel);
        if (query.customerId)
            items = items.filter((item) => item.customerId === query.customerId);
        if (query.leadId)
            items = items.filter((item) => item.leadId === query.leadId);
        if (query.q) {
            const keyword = query.q.toLowerCase();
            items = items.filter((item) => item.originalText.toLowerCase().includes(keyword)
                || item.translatedText.toLowerCase().includes(keyword));
        }
        const total = items.length;
        const page = items.slice(query.offset, query.offset + query.limit);
        res.json({ items: page, total, limit: query.limit, offset: query.offset });
    }));
    /**
    * 把一条翻译记录同步写入客户跟进记录。
    * 请求：{ translationId, customerId}。translationId 必须属于本团队，
    * customerId 必须经 findWritableCustomer 校验归属。
    */
    app.post("/api/translation/sync-to-customer", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({
            translationId: z.string().trim().min(1).max(100),
            customerId: z.string().trim().min(1).max(100)
        });
        const body = schema.parse(req.body);
        const store = ensureTranslationCollections(getStore());
        const record = store.translationHistory.find((item) => item.id === body.translationId && item.teamId === req.user.teamId);
        if (!record) {
            res.status(404).json({ message: "翻译记录不存在" });
            return;
        }
        const customer = findWritableCustomer(req.user, body.customerId, res);
        if (!customer)
            return;
        const activity = {
            id: `ca_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            customerId: customer.id,
            type: activityTypeForChannel(record.channel),
            content: `${record.originalText}\n译文：${record.translatedText}`,
            operatorId: req.user.id,
            nextReminder: "",
            createdAt: new Date().toISOString()
        };
        store.customerActivities.unshift(activity);
        record.syncedToCustomer = true;
        record.customerId = customer.id;
        await store.persist();
        res.json({ activity, translation: record });
    }));
    /**
    * 读取某客户的语言偏好（自动跟随）。
    * 未设置过返回默认：preferredLanguage=en，autoTranslate=true。
    */
    app.get("/api/translation/preferences/:customerId", requireAuth, asyncRoute(async (req, res) => {
        const customer = findWritableCustomer(req.user, req.params.customerId, res);
        if (!customer)
            return;
        const store = ensureTranslationCollections(getStore());
        const pref = store.translationPreferences.find((item) => item.customerId === customer.id && item.teamId === req.user.teamId);
        res.json({
            preference: pref ?? {
                customerId: customer.id,
                preferredLanguage: "en",
                autoTranslate: true
            }
        });
    }));
    /**
    * 设置某客户的语言偏好。
    * 请求：{ preferredLanguage, autoTranslate}。
    */
    app.put("/api/translation/preferences/:customerId", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({
            preferredLanguage: z.string().trim().max(10).refine((value) => isSupportedLanguage(value), { message: "不支持的语言" }),
            autoTranslate: z.boolean()
        });
        const body = schema.parse(req.body);
        const customer = findWritableCustomer(req.user, req.params.customerId, res);
        if (!customer)
            return;
        const store = ensureTranslationCollections(getStore());
        const now = new Date().toISOString();
        const existing = store.translationPreferences.find((item) => item.customerId === customer.id && item.teamId === req.user.teamId);
        if (existing) {
            existing.preferredLanguage = normalizeLanguage(body.preferredLanguage);
            existing.autoTranslate = body.autoTranslate;
            existing.updatedAt = now;
            existing.updatedBy = req.user.id;
            await store.persist();
            res.json({ preference: existing });
            return;
        }
        const pref = {
            id: `tp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            teamId: req.user.teamId,
            customerId: customer.id,
            preferredLanguage: normalizeLanguage(body.preferredLanguage),
            autoTranslate: body.autoTranslate,
            updatedAt: now,
            updatedBy: req.user.id
        };
        store.translationPreferences.unshift(pref);
        await store.persist();
        res.json({ preference: pref });
    }));
    /**
    * 翻译插件元信息：支持的语言列表与渠道列表，供前端下拉框使用。
    */
    app.get("/api/translation/meta", requireAuth, asyncRoute(async (_req, res) => {
        res.json({
            languages: SUPPORTED_LANGUAGES.map((code) => ({ code, name: LANGUAGE_NAMES[code] ?? code })),
            channels: CHANNELS
        });
    }));
}
