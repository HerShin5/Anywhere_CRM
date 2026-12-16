/**
 * 独立站自动建站 SKILL（第四批功能，2026-12-06）。
 *
 * 参考 Kevin 视频 #17（独立站自动建站 SKILL，前后端生成、上下架、流量监控
 * 与询盘接入 CRM）、#20（独立站开源，可直接接入 CRM）：
 * - 产品信息自动生成独立站页面（标题、描述、关键词、SEO）
 * - 模板选择：classic / modern / minimal
 * - 询盘表单提交后自动进入 CRM（线索）
 * - 访客行为记录（浏览产品、下载资料、提交询盘/订单）
 *
 * 安全注意（不要破坏已修复漏洞）：
 * - 所有页面渲染内容必须经 escapeHtml 转义后输出，禁止拼接原始 HTML
 *   （P1-4 存储型 XSS 教训；CSP 已开启，但转义是第一道防线）。
 * - 自定义域名只允许合法主机名格式，禁止 IP 字面量与内网域名。
 * - slug 只允许小写字母、数字、连字符，防止路径遍历与注入。
 * - 本文件不做任何 outbound fetch，不读用户提供的 URL（SSRF 防护）。
 */

import { randomBytes, createHash } from "node:crypto";
import type { IndependentSiteTemplate, Product, SitePage } from "./types.js";
import { generateProductListing } from "./product-auto-listing.js";

/** 站点模板定义 */
export interface SiteTemplate {
  id: IndependentSiteTemplate;
  name: string;
  nameZh: string;
  description: string;
  /** 主色（十六进制） */
  primaryColor: string;
  /** 是否显示产品价格 */
  showPrice: boolean;
  /** 每页产品数上限 */
  productsPerPage: number;
}

export const SITE_TEMPLATES: SiteTemplate[] = [
  {
    id: "classic",
    name: "Classic",
    nameZh: "经典商务",
    description: "传统外贸站布局：顶部导航 + 产品网格 + 联系表单，适合 B2B 询盘。",
    primaryColor: "#1a56db",
    showPrice: true,
    productsPerPage: 12,
  },
  {
    id: "modern",
    name: "Modern",
    nameZh: "现代简约",
    description: "大图 + 卡片式产品展示，移动端优先，适合年轻买家。",
    primaryColor: "#0d9488",
    showPrice: true,
    productsPerPage: 9,
  },
  {
    id: "minimal",
    name: "Minimal",
    nameZh: "极简目录",
    description: "纯产品目录，无多余装饰，加载快，适合做产品手册站。",
    primaryColor: "#374151",
    showPrice: false,
    productsPerPage: 20,
  },
];

export function getSiteTemplate(id: string): SiteTemplate | undefined {
  return SITE_TEMPLATES.find((t) => t.id === id);
}

/** HTML 转义：页面渲染前对所有用户/产品内容转义，防止存储型 XSS。 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 生成站点 slug：只保留小写字母、数字、连字符。
 * 非法字符转连字符，连续连字符合并，首尾连字符去掉。
 */
export function slugifySiteName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug.slice(0, 60) || "site";
}

/** 校验 slug 格式（创建/更新时用 zod 之外的二次校验）。 */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/.test(slug);
}

/**
 * 校验自定义域名：合法主机名格式，禁止 IP 字面量、localhost 与内网后缀。
 * 域名只用于展示与跳转，不做 DNS 解析或 fetch（无 SSRF 面）。
 */
export function isValidCustomDomain(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(domain)) return false; // 禁 IP 字面量
  const lower = domain.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost") || lower.endsWith(".local")
    || lower.endsWith(".internal") || lower.endsWith(".lan")) return false;
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(lower);
}

/** 生成站点公开密钥：询盘/访客上报/订单同步接口的鉴权凭证。 */
export function generateSitePublicKey(): string {
  return `sk_${randomBytes(24).toString("hex")}`;
}

/** 访客标识哈希：访客 Cookie 匿名 ID 或 IP 经 SHA-256 哈希后取前 16 位，不存明文。 */
export function hashVisitorId(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

/** 站点默认访问地址（未绑定自定义域名时）。 */
export function siteDefaultUrl(slug: string): string {
  return `https://${slug}.sites.anywhere.local`;
}

/** 站点实际访问地址（优先自定义域名）。 */
export function sitePublicUrl(site: { slug: string; customDomain: string }): string {
  return site.customDomain ? `https://${site.customDomain}` : siteDefaultUrl(site.slug);
}

export interface GeneratedSitePage {
  kind: SitePage["kind"];
  productId: string;
  title: string;
  seoTitle: string;
  seoDescription: string;
  bodyText: string;
  keywords: string[];
}

/**
 * 从产品档案生成独立站页面（快照）。
 * 标题/描述/关键词复用产品自动上架的生成器（Batch 2），保证口径一致；
 * 正文只存纯文本，渲染层负责转义，杜绝原始 HTML 进入页面。
 */
export function generatePagesForSite(
  siteName: string,
  siteDescription: string,
  language: "EN" | "ZH",
  products: Product[],
): GeneratedSitePage[] {
  const pages: GeneratedSitePage[] = [];
  const isEn = language === "EN";

  // 首页
  pages.push({
    kind: "home",
    productId: "",
    title: siteName,
    seoTitle: `${siteName} | ${isEn ? "Wholesale Supplier" : "批发供应商"}`,
    seoDescription: (siteDescription || siteName).slice(0, 160),
    bodyText: siteDescription || siteName,
    keywords: products.flatMap((p) => [p.nameEn, p.model]).filter(Boolean).slice(0, 10),
  });

  // 产品页：每个产品一页
  for (const product of products) {
    const listing = generateProductListing({
      nameZh: product.nameZh,
      nameEn: product.nameEn,
      model: product.model,
      category: product.category,
      price: product.price,
      currency: product.currency,
      descriptionZh: product.descriptionZh,
      descriptionEn: product.descriptionEn,
      tags: product.tags,
      specifications: product.hsCode ? { "HS Code": product.hsCode } : undefined,
    });
    const title = isEn ? listing.titleEn : listing.titleZh;
    const description = isEn ? listing.descriptionEn : listing.descriptionZh;
    const keywords = isEn ? listing.keywordsEn : listing.keywordsZh;
    pages.push({
      kind: "product",
      productId: product.id,
      title,
      seoTitle: listing.seoTitle,
      seoDescription: listing.seoDescription,
      bodyText: description,
      keywords,
    });
  }

  // 关于页
  pages.push({
    kind: "about",
    productId: "",
    title: isEn ? `About ${siteName}` : `关于${siteName}`,
    seoTitle: isEn ? `About Us | ${siteName}` : `关于我们 | ${siteName}`,
    seoDescription: (siteDescription || siteName).slice(0, 160),
    bodyText: siteDescription || siteName,
    keywords: [],
  });

  // 联系页
  pages.push({
    kind: "contact",
    productId: "",
    title: isEn ? "Contact Us" : "联系我们",
    seoTitle: isEn ? `Contact Us | ${siteName}` : `联系我们 | ${siteName}`,
    seoDescription: isEn
      ? `Send an inquiry to ${siteName}. We reply within 24 hours.`
      : `向${siteName}发送询盘，我们会在 24 小时内回复。`,
    bodyText: siteDescription || siteName,
    keywords: [],
  });

  return pages;
}

/**
 * 渲染产品页为完整 HTML（服务端直出，供站点访客访问）。
 * 所有动态内容都经 escapeHtml，模板本身不含任何用户输入拼接。
 */
export function renderProductPageHtml(opts: {
  siteName: string;
  template: SiteTemplate;
  page: GeneratedSitePage;
  product: Product;
  contactEmail: string;
  whatsapp: string;
  inquiryEndpoint: string;
  sitePublicKey: string;
}): string {
  // P0-1 FIX (2026-12-06): sitePublicKey was accepted in opts but never
  // destructured, so the rendered form had no siteKey field and every
  // submission failed 403 ("缺少站点密钥").
  const { siteName, template, page, product, contactEmail, whatsapp, inquiryEndpoint, sitePublicKey } = opts;
  const esc = escapeHtml;
  const priceLine = template.showPrice
    ? `<p class="price">${esc(product.currency)} ${esc(String(product.price))} / ${esc(product.unit || "pc")}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.seoTitle)}</title>
<meta name="description" content="${esc(page.seoDescription)}">
<meta name="keywords" content="${esc(page.keywords.join(", "))}">
<style>body{font-family:system-ui,sans-serif;max-width:800px;margin:0 auto;padding:24px;color:#111}h1{font-size:28px}.price{font-size:20px;font-weight:700;color:${esc(template.primaryColor)}}.tag{display:inline-block;background:#f3f4f6;border-radius:4px;padding:2px 8px;margin:2px;font-size:12px}form{margin-top:24px;display:grid;gap:8px}input,textarea{padding:8px;border:1px solid #d1d5db;border-radius:4px}button{background:${esc(template.primaryColor)};color:#fff;border:0;padding:10px;border-radius:4px;cursor:pointer}</style>
</head>
<body>
<h1>${esc(page.title)}</h1>
<p><strong>${esc(product.model ? `Model: ${product.model}` : "")}</strong></p>
${priceLine}
<p>${esc(page.bodyText)}</p>
<p>${product.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</p>
<p>Contact: <a href="mailto:${esc(contactEmail)}">${esc(contactEmail)}</a>${whatsapp ? ` | WhatsApp: ${esc(whatsapp)}` : ""}</p>
<h2>Send Inquiry</h2>
<form method="post" action="${esc(inquiryEndpoint)}">
<input type="hidden" name="siteKey" value="${esc(sitePublicKey)}">
<input type="hidden" name="productId" value="${esc(product.id)}">
<input name="name" placeholder="Your name" required maxlength="100">
<input name="company" placeholder="Company" maxlength="200">
<input name="email" type="email" placeholder="Email" required maxlength="200">
<input name="phone" placeholder="Phone / WhatsApp" maxlength="50">
<input name="country" placeholder="Country" maxlength="100">
<input name="quantity" type="number" min="1" max="1000000" placeholder="Quantity">
<textarea name="message" placeholder="Your inquiry" required maxlength="5000"></textarea>
<button type="submit">Send Inquiry</button>
</form>
<p><a href="/">${esc(siteName)}</a></p>
</body>
</html>`;
}
