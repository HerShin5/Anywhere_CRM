/**
 * 独立站自动建站 + CRM 对接 API 路由（第四批功能，2026-12-06）。
 *
 * 参考 Kevin 视频 #17（独立站建站 SKILL，前后端生成、上下架、流量监控
 * 与询盘接入 CRM）、#20（独立站开源，直接接入 CRM）：
 * - 管理端：站点 CRUD、模板选择、发布/下架、页面生成、询盘管理、统计
 * - 公开端：访客询盘提交、访客行为上报、订单同步 webhook
 * - 询盘一键转线索（复用 createLeadFromSource，含去重）
 * - 访客行为记录（浏览产品、下载资料、提交询盘/订单）
 *
 * 安全注意（不要破坏已修复漏洞）：
 * - 管理端全部 requireAuth + teamId 隔离；跨租户站点一律 404（不泄露存在性）
 *   （P0-2 / N2 教训：fileIsAdmin 死代码的前车之鉴——本文件每个查询都显式过滤 teamId）。
 * - 公开端不用 CRM 登录，改为站点 publicKey 鉴权 + websiteLeadLimiter 限流
 *   （120/分钟）+ 蜜罐字段 + 严格 zod 校验；publicKey 泄露只影响单个站点。
 * - 访客 IP / 匿名 ID 只存 SHA-256 哈希前缀，不存明文（隐私最小化）。
 * - 页面渲染全部经 escapeHtml（P1-4 存储型 XSS 教训）。
 * - 自定义域名校验禁止 IP 字面量与内网后缀；本文件不做 outbound fetch（无 SSRF 面）。
 * - 询盘转线索复用 createLeadFromSource 的去重逻辑，避免重复建线索。
 */

import type { Express } from "express";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { filterRowsAndMarkDeleted, getStore } from "../store.js";
import {
  asyncRoute,
  createLeadFromSource,
  leadWritableSchema,
  websiteLeadLimiter,
} from "../server-core.js";
import {
  SITE_TEMPLATES,
  escapeHtml,
  generatePagesForSite,
  generateSitePublicKey,
  getSiteTemplate,
  hashVisitorId,
  isValidCustomDomain,
  isValidSlug,
  renderProductPageHtml,
  siteDefaultUrl,
  sitePublicUrl,
  slugifySiteName,
} from "../independent-site-builder.js";
import type {
  IndependentSite,
  SiteInquiry,
  SiteOrderSync,
  SitePage,
  SiteVisit,
} from "../types.js";
import { addDaysToDateKey, shanghaiDateKey, shanghaiToday } from "../local-date.js";

function ensureSiteCollections(store: ReturnType<typeof getStore>) {
  store.independentSites ||= [];
  store.sitePages ||= [];
  store.siteInquiries ||= [];
  store.siteVisits ||= [];
  store.siteOrderSyncs ||= [];
  return store;
}

/** 本团队的站点；跨租户一律返回 undefined（调用方统一 404，不泄露存在性）。 */
function findSiteForTeam(
  store: ReturnType<typeof getStore>,
  teamId: string,
  siteId: string,
) {
  return store.independentSites.find((s) => s.id === siteId && s.teamId === teamId);
}

/** 公开端：按 slug 找站点（不限团队，访客本就公开访问）。 */
function findSiteBySlug(store: ReturnType<typeof getStore>, slug: string) {
  return store.independentSites.find((s) => s.slug === slug);
}

/** 公开端简易限流：同一站点 1 小时内最多 30 条询盘（防垃圾询盘灌库）。 */
const inquiryRateMap = new Map<string, number[]>();
function checkInquiryRate(key: string, limit: number): boolean {
  const now = Date.now();
  const windowStart = now - 60 * 60 * 1000;
  const stamps = (inquiryRateMap.get(key) ?? []).filter((t) => t > windowStart);
  if (stamps.length >= limit) return false;
  stamps.push(now);
  inquiryRateMap.set(key, stamps);
  // 顺手清过期键，防长期运行内存只涨不落。
  if (inquiryRateMap.size > 5000) {
    for (const [k, v] of inquiryRateMap) {
      if (!v.some((t) => t > windowStart)) inquiryRateMap.delete(k);
    }
  }
  return true;
}

const siteCreateSchema = z.object({
  name: z.string().trim().min(1, "站点名称不能为空").max(100),
  slug: z.string().trim().max(60).optional(),
  customDomain: z.string().trim().max(253).default(""),
  template: z.enum(["classic", "modern", "minimal"]).default("classic"),
  language: z.enum(["EN", "ZH"]).default("EN"),
  description: z.string().trim().max(2000).default(""),
  contactEmail: z.string().trim().email("联系邮箱格式不正确").max(200),
  whatsapp: z.string().trim().max(50).default(""),
  productIds: z.array(z.string().trim().max(100)).max(200).default([]),
  inquiryEnabled: z.boolean().default(true),
  analyticsEnabled: z.boolean().default(true),
});

const siteUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  customDomain: z.string().trim().max(253).optional(),
  template: z.enum(["classic", "modern", "minimal"]).optional(),
  language: z.enum(["EN", "ZH"]).optional(),
  description: z.string().trim().max(2000).optional(),
  contactEmail: z.string().trim().email("联系邮箱格式不正确").max(200).optional(),
  whatsapp: z.string().trim().max(50).optional(),
  productIds: z.array(z.string().trim().max(100)).max(200).optional(),
  inquiryEnabled: z.boolean().optional(),
  analyticsEnabled: z.boolean().optional(),
});

/** 从产品档案取站点关联产品（只取本团队的，防跨租户引用）。 */
function productsForSite(store: ReturnType<typeof getStore>, site: IndependentSite) {
  const wanted = new Set(site.productIds);
  return store.products.filter((p) => wanted.has(p.id) && p.teamId === site.teamId);
}

/** 发布/重新生成页面：删旧快照，按当前产品重新生成。 */
function regeneratePages(
  store: ReturnType<typeof getStore>,
  site: IndependentSite,
): SitePage[] {
  const now = new Date().toISOString();
  store.sitePages = filterRowsAndMarkDeleted(store, "site_pages", store.sitePages, (p) => p.siteId !== site.id);
  const generated = generatePagesForSite(
    site.name,
    site.description,
    site.language,
    productsForSite(store, site),
  );
  const pages: SitePage[] = generated.map((g) => ({
    id: `spg_${randomUUID()}`,
    siteId: site.id,
    productId: g.productId,
    kind: g.kind,
    title: g.title,
    seoTitle: g.seoTitle,
    seoDescription: g.seoDescription,
    bodyText: g.bodyText,
    keywords: g.keywords,
    teamId: site.teamId,
    createdAt: now,
    updatedAt: now,
  }));
  store.sitePages.push(...pages);
  return pages;
}

function sitePublicView(site: IndependentSite) {
  // P0-1 FIX (2026-12-06): Previously publicKey was stripped (undefined), so the
  // site owner could never obtain the key needed for the public inquiry form,
  // and every public inquiry failed 403. The key is a per-site publishable key
  // (meant to be embedded in public HTML); all call sites here are behind
  // requireAuth + teamId checks, so returning it to the owning team is correct.
  // A leaked key only affects this single site.
  return {
    ...site,
    defaultUrl: siteDefaultUrl(site.slug),
    publicUrl: sitePublicUrl(site),
  };
}

export function registerIndependentSiteRoutes(app: Express) {
  // ---- 模板列表 ----
  app.get("/api/independent-sites/templates", requireAuth, asyncRoute(async (_req, res) => {
    res.json({ templates: SITE_TEMPLATES });
  }));

  // ---- 创建站点 ----
  app.post("/api/independent-sites", requireAuth, asyncRoute(async (req, res) => {
    const parsed = siteCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "参数校验失败",
        errors: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const body = parsed.data;
    const store = ensureSiteCollections(getStore());
    const slug = body.slug ? body.slug.toLowerCase() : slugifySiteName(body.name);
    if (!isValidSlug(slug)) {
      res.status(400).json({ message: "slug 只允许小写字母、数字、连字符，且首尾必须是字母或数字" });
      return;
    }
    if (store.independentSites.some((s) => s.slug === slug)) {
      res.status(409).json({ message: "该 slug 已被占用，请换一个" });
      return;
    }
    if (body.customDomain && !isValidCustomDomain(body.customDomain)) {
      res.status(400).json({ message: "自定义域名格式不正确（不支持 IP 与内网域名）" });
      return;
    }
    // 关联产品只保留本团队的，防止跨租户引用他人产品。
    const validProductIds = body.productIds.filter((id) =>
      store.products.some((p) => p.id === id && p.teamId === req.user!.teamId),
    );
    const now = new Date().toISOString();
    const site: IndependentSite = {
      id: `site_${randomUUID()}`,
      name: body.name,
      slug,
      customDomain: body.customDomain.toLowerCase(),
      template: body.template,
      language: body.language,
      description: body.description,
      contactEmail: body.contactEmail,
      whatsapp: body.whatsapp,
      status: "draft",
      productIds: validProductIds,
      publicKey: generateSitePublicKey(),
      webhookSecret: `whsec_${randomBytes(32).toString("hex")}`,
      inquiryEnabled: body.inquiryEnabled,
      analyticsEnabled: body.analyticsEnabled,
      ownerId: req.user!.id,
      teamId: req.user!.teamId,
      createdAt: now,
      updatedAt: now,
    };
    store.independentSites.unshift(site);
    await getStore().persist();
    res.status(201).json({ site: sitePublicView(site) });
  }));

  // ---- 站点列表（本团队） ----
  app.get("/api/independent-sites", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const sites = store.independentSites
      .filter((s) => s.teamId === req.user!.teamId)
      .filter((s) => !status || s.status === status)
      .map((s) => ({
        ...sitePublicView(s),
        pageCount: store.sitePages.filter((p) => p.siteId === s.id).length,
        inquiryCount: store.siteInquiries.filter((i) => i.siteId === s.id).length,
      }));
    res.json({ sites, total: sites.length });
  }));

  // ---- 站点详情 ----
  app.get("/api/independent-sites/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    res.json({
      site: sitePublicView(site),
      pages: store.sitePages.filter((p) => p.siteId === site.id),
    });
  }));

  // ---- 更新站点 ----
  app.patch("/api/independent-sites/:id", requireAuth, asyncRoute(async (req, res) => {
    const parsed = siteUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "参数校验失败",
        errors: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const body = parsed.data;
    if (body.customDomain !== undefined && body.customDomain && !isValidCustomDomain(body.customDomain)) {
      res.status(400).json({ message: "自定义域名格式不正确（不支持 IP 与内网域名）" });
      return;
    }
    if (body.name !== undefined) site.name = body.name;
    if (body.customDomain !== undefined) site.customDomain = body.customDomain.toLowerCase();
    if (body.template !== undefined) site.template = body.template;
    if (body.language !== undefined) site.language = body.language;
    if (body.description !== undefined) site.description = body.description;
    if (body.contactEmail !== undefined) site.contactEmail = body.contactEmail;
    if (body.whatsapp !== undefined) site.whatsapp = body.whatsapp;
    if (body.productIds !== undefined) {
      site.productIds = body.productIds.filter((id) =>
        store.products.some((p) => p.id === id && p.teamId === req.user!.teamId),
      );
    }
    if (body.inquiryEnabled !== undefined) site.inquiryEnabled = body.inquiryEnabled;
    if (body.analyticsEnabled !== undefined) site.analyticsEnabled = body.analyticsEnabled;
    site.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ site: sitePublicView(site) });
  }));

  // ---- 删除站点（级联删除页面、询盘、访客、订单同步记录） ----
  app.delete("/api/independent-sites/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    // 级联删光子集合必须显式登记，否则空集合护栏拦下、重启复活。
    store.independentSites = filterRowsAndMarkDeleted(store, "independent_sites", store.independentSites, (s) => s.id !== site.id);
    store.sitePages = filterRowsAndMarkDeleted(store, "site_pages", store.sitePages, (p) => p.siteId !== site.id);
    store.siteInquiries = filterRowsAndMarkDeleted(store, "site_inquiries", store.siteInquiries, (i) => i.siteId !== site.id);
    store.siteVisits = filterRowsAndMarkDeleted(store, "site_visits", store.siteVisits, (v) => v.siteId !== site.id);
    store.siteOrderSyncs = filterRowsAndMarkDeleted(store, "site_order_syncs", store.siteOrderSyncs, (o) => o.siteId !== site.id);
    await getStore().persist();
    res.json({ success: true, deletedSiteId: site.id });
  }));

  // ---- 发布：重新生成页面快照并上线 ----
  app.post("/api/independent-sites/:id/publish", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const pages = regeneratePages(store, site);
    site.status = "published";
    site.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ site: sitePublicView(site), pageCount: pages.length });
  }));

  // ---- 下架 ----
  app.post("/api/independent-sites/:id/unpublish", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    site.status = "unpublished";
    site.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ site: sitePublicView(site) });
  }));

  // ---- 页面列表 ----
  app.get("/api/independent-sites/:id/pages", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    res.json({ pages: store.sitePages.filter((p) => p.siteId === site.id) });
  }));

  // ---- 管理员预览：渲染产品页 HTML（内容全部转义） ----
  app.get("/api/independent-sites/:id/render/:pageId", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const page = store.sitePages.find((p) => p.id === req.params.pageId && p.siteId === site.id);
    if (!page) {
      res.status(404).json({ message: "页面不存在" });
      return;
    }
    const template = getSiteTemplate(site.template) ?? SITE_TEMPLATES[0];
    if (page.kind !== "product" || !page.productId) {
      // 非产品页返回纯文本摘要（不拼接 HTML，避免未转义内容）。
      res.type("text/plain").send(
        `${page.title}\n\n${page.bodyText}\n\n${sitePublicUrl(site)}`,
      );
      return;
    }
    const product = store.products.find((p) => p.id === page.productId && p.teamId === site.teamId);
    if (!product) {
      res.status(404).json({ message: "关联产品不存在" });
      return;
    }
    const html = renderProductPageHtml({
      siteName: site.name,
      template,
      page,
      product,
      contactEmail: site.contactEmail,
      whatsapp: site.whatsapp,
      inquiryEndpoint: `/api/public/sites/${site.slug}/inquiry`,
      sitePublicKey: site.publicKey,
    });
    res.type("text/html").send(html);
  }));

  // ---- 询盘列表 ----
  app.get("/api/independent-sites/:id/inquiries", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const inquiries = store.siteInquiries
      .filter((i) => i.siteId === site.id)
      .filter((i) => !status || i.status === status)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ inquiries, total: inquiries.length });
  }));

  // ---- 询盘改状态 ----
  app.patch("/api/independent-sites/:id/inquiries/:inquiryId", requireAuth, asyncRoute(async (req, res) => {
    const parsed = z.object({
      status: z.enum(["new", "contacted", "converted", "ignored"]),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: "参数校验失败" });
      return;
    }
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const inquiry = store.siteInquiries.find(
      (i) => i.id === req.params.inquiryId && i.siteId === site.id,
    );
    if (!inquiry) {
      res.status(404).json({ message: "询盘不存在" });
      return;
    }
    inquiry.status = parsed.data.status;
    inquiry.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ inquiry });
  }));

  // ---- 询盘一键转线索（复用 createLeadFromSource，含去重） ----
  app.post("/api/independent-sites/:id/inquiries/:inquiryId/convert", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const inquiry = store.siteInquiries.find(
      (i) => i.id === req.params.inquiryId && i.siteId === site.id,
    );
    if (!inquiry) {
      res.status(404).json({ message: "询盘不存在" });
      return;
    }
    if (inquiry.convertedLeadId) {
      const lead = store.leads.find((l) => l.id === inquiry.convertedLeadId);
      res.json({ lead, duplicate: true, inquiry });
      return;
    }
    const { lead, duplicate } = createLeadFromSource(req.user!, leadWritableSchema.parse({
      company: inquiry.company || inquiry.name,
      contact: inquiry.name,
      country: inquiry.country,
      email: inquiry.email,
      phone: inquiry.phone,
      source: "独立站询盘",
      intent: "中",
      stage: "新线索",
      inquiryContent: inquiry.message,
      sourceType: "inbound",
      sourceChannel: "independent-site",
      sourceCampaign: site.slug,
      externalId: inquiry.id,
      sourceUrl: sitePublicUrl(site),
    }));
    inquiry.convertedLeadId = lead.id;
    inquiry.status = "converted";
    inquiry.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ lead, duplicate, inquiry });
  }));

  // ---- 站点统计：访问、询盘、转化、热门产品 ----
  app.get("/api/independent-sites/:id/stats", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const visits = store.siteVisits.filter((v) => v.siteId === site.id);
    const inquiries = store.siteInquiries.filter((i) => i.siteId === site.id);
    const byAction: Record<string, number> = {};
    for (const v of visits) byAction[v.action] = (byAction[v.action] ?? 0) + 1;
    const productViews: Record<string, number> = {};
    for (const v of visits) {
      if (v.action === "product_view" && v.productId) {
        productViews[v.productId] = (productViews[v.productId] ?? 0) + 1;
      }
    }
    const topProducts = Object.entries(productViews)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([productId, views]) => {
        const product = store.products.find((p) => p.id === productId);
        return { productId, views, name: product ? product.nameEn : productId };
      });
    const converted = inquiries.filter((i) => i.status === "converted").length;
    // 最近 7 天每日询盘数
    const byDay: Record<string, number> = {};
    for (let d = 6; d >= 0; d--) {
      const day = addDaysToDateKey(shanghaiToday(), -d);
      byDay[day] = 0;
    }
    for (const i of inquiries) {
      const day = shanghaiDateKey(i.createdAt);
      if (day in byDay) byDay[day] += 1;
    }
    res.json({
      siteId: site.id,
      status: site.status,
      totalVisits: visits.length,
      byAction,
      totalInquiries: inquiries.length,
      converted,
      conversionRate: inquiries.length ? Number((converted / inquiries.length).toFixed(4)) : 0,
      topProducts,
      inquiriesByDay: byDay,
      orderSyncs: store.siteOrderSyncs.filter((o) => o.siteId === site.id).length,
    });
  }));

  // ---- 生成/轮换订单同步 HMAC 密钥（仅本团队；旧站点无密钥时靠这个补） ----
  app.post("/api/independent-sites/:id/webhook-secret", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    site.webhookSecret = `whsec_${randomBytes(32).toString("hex")}`;
    site.updatedAt = new Date().toISOString();
    await getStore().persist();
    res.json({ webhookSecret: site.webhookSecret });
  }));

  // ---- 订单同步记录列表 ----
  app.get("/api/independent-sites/:id/order-syncs", requireAuth, asyncRoute(async (req, res) => {
    const store = ensureSiteCollections(getStore());
    const site = findSiteForTeam(store, req.user!.teamId, req.params.id);
    if (!site) {
      res.status(404).json({ message: "站点不存在" });
      return;
    }
    const syncs = store.siteOrderSyncs
      .filter((o) => o.siteId === site.id)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ orderSyncs: syncs, total: syncs.length });
  }));

  // ================= 公开端（访客访问，无 CRM 登录） =================
  // 鉴权：站点 publicKey（body.siteKey），只影响单个站点；限流 websiteLeadLimiter。

  const inquirySchema = z.object({
    siteKey: z.string().trim().min(1, "缺少站点密钥"),
    name: z.string().trim().min(1, "姓名不能为空").max(100),
    company: z.string().trim().max(200).default(""),
    email: z.string().trim().email("邮箱格式不正确").max(200),
    phone: z.string().trim().max(50).default(""),
    country: z.string().trim().max(100).default(""),
    productId: z.string().trim().max(100).default(""),
    message: z.string().trim().min(1, "询盘内容不能为空").max(5000),
    // P0-1 FIX (2026-12-06): The inquiry form posts as
    // application/x-www-form-urlencoded, so quantity arrives as a string
    // ("5"). z.number() rejected it and every form submission failed 400.
    // z.coerce.number() accepts both "5" and 5.
    quantity: z.coerce.number().int().min(1).max(1000000).default(1),
    /** 蜜罐字段：正常访客留空，机器人填了就静默丢弃。 */
    website: z.string().max(200).default(""),
  });

  // ---- 访客提交询盘 ----
  app.post("/api/public/sites/:slug/inquiry", websiteLeadLimiter, asyncRoute(async (req, res) => {
    const parsed = inquirySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "参数校验失败",
        errors: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const body = parsed.data;
    // 蜜罐：机器人填了 website 字段，直接返回成功但不入库（不告诉对方被识别）。
    if (body.website.trim()) {
      res.json({ success: true });
      return;
    }
    const store = ensureSiteCollections(getStore());
    const site = findSiteBySlug(store, req.params.slug);
    if (!site || site.status !== "published" || !site.inquiryEnabled) {
      res.status(404).json({ message: "站点不存在或询盘未开启" });
      return;
    }
    const keyBuf = Buffer.from(body.siteKey);
    const expectedBuf = Buffer.from(site.publicKey);
    if (keyBuf.length !== expectedBuf.length || !timingSafeEqual(keyBuf, expectedBuf)) {
      res.status(403).json({ message: "站点密钥不正确" });
      return;
    }
    // 防滥用：单站点 30 条/小时之外，同一 IP 对同一站点最多 10 条/小时，
    // 免得一个刷子把站点配额占满、真访客反而被限。IP 只存哈希进内存键。
    if (!checkInquiryRate(`site:${site.id}`, 30)
      || !checkInquiryRate(`ip:${site.id}:${hashVisitorId(req.ip ?? "")}`, 10)) {
      res.status(429).json({ message: "该站点询盘过于频繁，请稍后再试" });
      return;
    }
    // 重复抑制：同一邮箱+同一内容 1 小时内重复提交（连点/脚本重放）只算一条，
    // 直接回成功不重复建线索、不重复通知。
    const dupSince = Date.now() - 60 * 60 * 1000;
    const duplicate = store.siteInquiries.find((i) => i.siteId === site.id
      && i.email.toLowerCase() === body.email.toLowerCase()
      && i.message === body.message
      && Date.parse(i.createdAt) > dupSince);
    if (duplicate) {
      res.status(201).json({ success: true, inquiryId: duplicate.id, duplicate: true });
      return;
    }
    // 咨询的产品必须属于本站点，防止用他人产品 ID 探测。
    if (body.productId && !site.productIds.includes(body.productId)) {
      res.status(400).json({ message: "咨询的产品不属于本站点" });
      return;
    }
    const now = new Date().toISOString();
    const inquiry: SiteInquiry = {
      id: `sinq_${randomUUID()}`,
      siteId: site.id,
      name: body.name,
      company: body.company,
      email: body.email,
      phone: body.phone,
      country: body.country,
      productId: body.productId,
      message: body.message,
      quantity: body.quantity,
      status: "new",
      convertedLeadId: "",
      visitorHash: hashVisitorId(`${req.ip ?? ""}|${req.headers["user-agent"] ?? ""}|${site.id}`),
      teamId: site.teamId,
      createdAt: now,
      updatedAt: now,
    };
    store.siteInquiries.unshift(inquiry);
    // 询盘自动进 CRM：建线索（去重）+ 站内通知站点负责人，不再等人工点转化。
    const owner = store.users.find((u) => u.id === site.ownerId && u.teamId === site.teamId);
    if (owner) {
      try {
        const { lead } = createLeadFromSource(
          { id: owner.id, teamId: owner.teamId, role: owner.role, name: owner.name, email: owner.email } as never,
          leadWritableSchema.parse({
            company: inquiry.company || inquiry.name, contact: inquiry.name, country: inquiry.country,
            email: inquiry.email, phone: inquiry.phone, source: "独立站询盘", intent: "中", stage: "新线索",
            inquiryContent: inquiry.message, sourceType: "inbound", sourceChannel: "independent-site",
            sourceCampaign: site.slug, externalId: inquiry.id, sourceUrl: sitePublicUrl(site),
          }),
        );
        inquiry.convertedLeadId = lead.id; inquiry.status = "converted";
        store.internalMessages.unshift({
          id: `msg_${randomUUID()}`, threadId: `thread_${randomUUID()}`, senderId: owner.id,
          recipientId: owner.id, teamId: site.teamId, type: "system",
          subject: `独立站新询盘：${inquiry.company || inquiry.name}`,
          content: `${inquiry.name}（${inquiry.email}）从「${site.name}」提交询盘，已自动建线索。内容：${inquiry.message.slice(0, 500)}`,
          relatedType: "lead", relatedId: lead.id, readAt: "", createdAt: now, updatedAt: now,
        });
      } catch { /* 建线索失败不挡询盘落库，仍可在询盘列表手动转化 */ }
    }
    if (site.analyticsEnabled) {
      store.siteVisits.unshift({
        id: `svis_${randomUUID()}`,
        siteId: site.id,
        action: "inquiry_submit",
        productId: body.productId,
        path: `/inquiry`,
        visitorHash: inquiry.visitorHash,
        country: body.country,
        inquiryId: inquiry.id,
        teamId: site.teamId,
        createdAt: now,
      });
    }
    await getStore().persist();
    res.status(201).json({ success: true, inquiryId: inquiry.id });
  }));

  const visitSchema = z.object({
    siteKey: z.string().trim().min(1, "缺少站点密钥"),
    action: z.enum(["page_view", "product_view", "download"]),
    productId: z.string().trim().max(100).default(""),
    path: z.string().trim().max(500).default("/"),
    visitorId: z.string().trim().max(100).default(""),
    country: z.string().trim().max(100).default(""),
  });

  // ---- 访客行为上报（浏览产品 / 下载资料 / 页面访问） ----
  app.post("/api/public/sites/:slug/visit", websiteLeadLimiter, asyncRoute(async (req, res) => {
    const parsed = visitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "参数校验失败",
        errors: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const body = parsed.data;
    const store = ensureSiteCollections(getStore());
    const site = findSiteBySlug(store, req.params.slug);
    if (!site || site.status !== "published" || !site.analyticsEnabled) {
      res.status(404).json({ message: "站点不存在或统计未开启" });
      return;
    }
    if (body.siteKey !== site.publicKey) {
      res.status(403).json({ message: "站点密钥不正确" });
      return;
    }
    if (body.productId && !site.productIds.includes(body.productId)) {
      res.status(400).json({ message: "产品不属于本站点" });
      return;
    }
    // path 只允许站内相对路径，防日志注入与开放重定向探测。
    if (!body.path.startsWith("/")) {
      res.status(400).json({ message: "path 必须是站内相对路径" });
      return;
    }
    const visit: SiteVisit = {
      id: `svis_${randomUUID()}`,
      siteId: site.id,
      action: body.action,
      productId: body.productId,
      path: body.path,
      visitorHash: hashVisitorId(`${body.visitorId || req.ip || ""}|${site.id}`),
      country: body.country,
      inquiryId: "",
      teamId: site.teamId,
      createdAt: new Date().toISOString(),
    };
    store.siteVisits.unshift(visit);
    // 访客行为量大，只保留最近 5000 条/站，避免内存无限增长。
    const siteVisits = store.siteVisits.filter((v) => v.siteId === site.id);
    if (siteVisits.length > 5000) {
      const keep = new Set(siteVisits.slice(0, 5000).map((v) => v.id));
      store.siteVisits = filterRowsAndMarkDeleted(store, "site_visits", store.siteVisits, (v) => v.siteId !== site.id || keep.has(v.id));
    }
    await getStore().persist();
    res.json({ success: true });
  }));

  const orderSyncSchema = z.object({
    siteKey: z.string().trim().min(1, "缺少站点密钥"),
    externalOrderId: z.string().trim().min(1, "订单号不能为空").max(100),
    buyerCompany: z.string().trim().max(200).default(""),
    buyerEmail: z.string().trim().email("买家邮箱格式不正确").max(200),
    buyerName: z.string().trim().max(100).default(""),
    buyerCountry: z.string().trim().max(100).default(""),
    amount: z.number().nonnegative().max(100000000),
    currency: z.string().trim().max(10).default("USD"),
  });

  // ---- 独立站订单同步 webhook：订单进入 CRM 同步记录，并为新买家建线索 ----
  app.post("/api/public/sites/:slug/order-sync", websiteLeadLimiter, asyncRoute(async (req, res) => {
    const parsed = orderSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        message: "参数校验失败",
        errors: parsed.error.issues.map((i) => i.message),
      });
      return;
    }
    const body = parsed.data;
    const store = ensureSiteCollections(getStore());
    const site = findSiteBySlug(store, req.params.slug);
    if (!site || site.status !== "published") {
      res.status(404).json({ message: "站点不存在或未发布" });
      return;
    }
    if (body.siteKey !== site.publicKey) {
      res.status(403).json({ message: "站点密钥不正确" });
      return;
    }
    // publicKey 嵌在公开页面里、人人可得，不能证明订单是真的。
    // 订单同步是服务端对服务端：必须用 webhookSecret 对
    // `${timestamp}.${externalOrderId}.${buyerEmail}.${amount}.${currency}` 做 HMAC-SHA256，
    // 时间戳 5 分钟窗口防重放。无密钥的旧站点一律拒绝，先调 rotate 接口生成。
    const timestamp = String(req.headers["x-site-timestamp"] || "");
    const signature = String(req.headers["x-site-signature"] || "");
    const ts = Number(timestamp);
    if (!site.webhookSecret || !Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300 || !signature) {
      res.status(403).json({ message: "订单同步签名缺失或已过期" });
      return;
    }
    const expected = createHmac("sha256", site.webhookSecret)
      .update(`${timestamp}.${body.externalOrderId}.${body.buyerEmail}.${body.amount}.${body.currency}`)
      .digest("hex");
    const sigBuf = Buffer.from(signature, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      res.status(403).json({ message: "订单同步签名不正确" });
      return;
    }
    // 幂等：同一站点 + 同一外部订单号只同步一次。
    const existing = store.siteOrderSyncs.find(
      (o) => o.siteId === site.id && o.externalOrderId === body.externalOrderId,
    );
    if (existing) {
      res.json({ success: true, duplicate: true, sync: existing });
      return;
    }
    const now = new Date().toISOString();
    const sync: SiteOrderSync = {
      id: `sord_${randomUUID()}`,
      siteId: site.id,
      externalOrderId: body.externalOrderId,
      orderId: "",
      buyerCompany: body.buyerCompany,
      buyerEmail: body.buyerEmail,
      amount: body.amount,
      currency: body.currency,
      status: "pending",
      errorMessage: "",
      teamId: site.teamId,
      createdAt: now,
      updatedAt: now,
    };
    // 买家建线索：用站点负责人的身份建（ownerId），去重键 externalOrderId，
    // 同一订单重复推送不会重复建线索；owner 不存在时只留同步记录待人工处理。
    const owner = store.users.find((u) => u.id === site.ownerId);
    if (owner) {
      try {
        const { lead } = createLeadFromSource(
          {
            id: owner.id,
            name: owner.name,
            email: owner.email,
            role: owner.role,
            teamId: site.teamId,
            avatar: owner.avatar,
            authVersion: owner.authVersion ?? 1,
          },
          leadWritableSchema.parse({
            company: body.buyerCompany || body.buyerName || body.buyerEmail,
            contact: body.buyerName,
            country: body.buyerCountry,
            email: body.buyerEmail,
            source: "独立站订单",
            intent: "高",
            stage: "已下单",
            inquiryContent: `独立站订单 ${body.externalOrderId}，金额 ${body.currency} ${body.amount}`,
            sourceType: "inbound",
            sourceChannel: "independent-site-order",
            sourceCampaign: site.slug,
            externalId: `order:${body.externalOrderId}`,
            sourceUrl: sitePublicUrl(site),
          }),
        );
        sync.status = "synced";
        sync.orderId = lead.id;
      } catch (err) {
        sync.status = "failed";
        sync.errorMessage = err instanceof Error ? err.message.slice(0, 500) : "建线索失败";
      }
    } else {
      sync.status = "failed";
      sync.errorMessage = "站点负责人不存在，待人工处理";
    }
    store.siteOrderSyncs.unshift(sync);
    await getStore().persist();
    res.status(201).json({ success: true, sync });
  }));
}
