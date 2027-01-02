/**
 * 自动流获客工具对接（2026-12-24 大哥批准五件）：
 * - 邮箱验证 reacherhq/check-if-email-exists CLI（镜像内 /usr/local/bin/check_if_email_exists）
 * - JS 爬取 unclecode/crawl4ai（venv 内，AsyncWebCrawler 渲染后转 markdown 抽公司/联系方式）
 * - Exa 找客户（api.exa.ai，需 EXA_API_KEY，未配明说未开通不假装）
 * Maps 商家在 google-maps-provider.ts（gosom 二进制装进镜像，不再靠 docker）。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { assertPublicHttpUrl } from "./outbound-security.js";
import type { ScrapeResult } from "./scrapling.js";

const execFileAsync = promisify(execFile);

export type EmailVerifyStatus = "safe" | "risky" | "invalid" | "unknown";

/** reacher 输出 is_reachable: safe|risky|invalid|unknown。工具缺失/超时回 unknown，不误杀。 */
export async function verifyEmail(email: string): Promise<{ status: EmailVerifyStatus; detail: string }> {
  const clean = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return { status: "invalid", detail: "邮箱格式不对" };
  const bin = process.env.REACHER_BIN || "check_if_email_exists";
  try {
    const { stdout } = await execFileAsync(bin, [clean], { timeout: 30_000, maxBuffer: 1024 * 1024 });
    const parsed = JSON.parse(stdout) as { is_reachable?: string };
    const s = parsed.is_reachable;
    if (s === "safe" || s === "risky" || s === "invalid" || s === "unknown") {
      return { status: s, detail: `reacher 验证：${s}` };
    }
    return { status: "unknown", detail: "reacher 返回无法识别" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("ENOENT")) return { status: "unknown", detail: "邮箱验证工具未安装（未开通）" };
    return { status: "unknown", detail: "邮箱验证没跑通（可能出站 25 端口不通）" };
  }
}

const CRAWL4AI_SCRIPT = `
import asyncio, json, re, sys
async def main():
    url = sys.argv[1]
    from crawl4ai import AsyncWebCrawler, BrowserConfig, CacheMode, CrawlerRunConfig
    async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
        result = await crawler.arun(url=url, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS))
    md = result.markdown
    text = md.raw_markdown if hasattr(md, "raw_markdown") else str(md or "")
    title = ""
    m = re.search(r"^#\\s+(.+)$", text, re.M)
    if m: title = m.group(1).strip()[:200]
    emails = sorted(set(re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", text)))[:20]
    phones = sorted(set(re.findall(r"\\+?\\d[\\d\\s\\-()]{7,}\\d", text)))[:20]
    links = []
    raw_links = getattr(result, "links", {}) or {}
    for group in ("external", "internal"):
        for item in raw_links.get(group, []) or []:
            href = item.get("href") if isinstance(item, dict) else str(item)
            if href and href.startswith("http"): links.append(href)
    headings = [h.strip()[:200] for h in re.findall(r"^#{1,3}\\s+(.+)$", text, re.M)][:50]
    print(json.dumps({"title": title, "emails": emails, "phones": phones,
                      "links": links[:50], "headings": headings,
                      "success": bool(getattr(result, "success", True))}))
asyncio.run(main())
`;

/** crawl4ai JS 渲染抓取，输出与 scrapling 同形 ScrapeResult，复用 candidatesFromScrape。 */
export async function crawl4aiScrape(url: string, limit: number): Promise<ScrapeResult> {
  const started = Date.now();
  await assertPublicHttpUrl(url, { allowPlaceholder: true });
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("python3", ["-c", CRAWL4AI_SCRIPT, url], {
      timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, HOME: process.env.HOME || "/tmp" },
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("No module named 'crawl4ai'")) throw new Error("Crawl4AI 未安装（未开通）");
    throw new Error(`Crawl4AI 抓取失败：${msg.slice(0, 200)}`);
  }
  const data = JSON.parse(stdout.trim().split("\n").pop() || "{}") as {
    title?: string; emails?: string[]; phones?: string[]; links?: string[]; headings?: string[];
  };
  const headings = (data.headings || []).filter((h) => h && h !== data.title);
  return {
    url,
    title: data.title || "",
    description: "",
    emails: data.emails || [],
    phones: data.phones || [],
    links: data.links || [],
    matches: {
      company: headings.slice(0, limit).map((h) => ({
        text: h, href: "", emails: data.emails || [], phones: data.phones || [],
      })),
    },
    durationMs: Date.now() - started,
  };
}

export interface ExaCompany { title: string; url: string; summary: string }

/** Exa 语义找公司。没配 EXA_API_KEY 直接报未开通，不编结果。 */
export async function exaSearchCompanies(query: string, limit: number, apiKey?: string): Promise<ExaCompany[]> {
  const key = apiKey?.trim() || process.env.EXA_API_KEY?.trim();
  if (!key) throw new Error("Exa 未开通：还没配 Key，超管去「AI 配置 → 联网搜索（Exa）」填好后自动流 Exa 源才能跑");
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify({ query, type: "auto", category: "company", numResults: Math.min(25, limit),
      contents: { summary: true } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Exa 搜索失败（HTTP ${res.status}）`);
  const data = await res.json() as { results?: Array<{ title?: string; url?: string; summary?: string }> };
  return (data.results || []).filter((r) => r.title && r.url)
    .map((r) => ({ title: r.title!, url: r.url!, summary: r.summary || "" }));
}

export interface ExaWebResult { title: string; url: string; summary: string; publishedDate: string }

/** Exa 通用联网调研（国家风险/客户背调）。没配 EXA_API_KEY 明说未开通，不编结果。 */
export async function exaSearchWeb(query: string, limit: number, apiKey?: string): Promise<ExaWebResult[]> {
  const key = apiKey?.trim() || process.env.EXA_API_KEY?.trim();
  if (!key) throw new Error("联网调研未开通：还没配 Key，超管去「AI 配置 → 联网搜索（Exa）」填好后自动开通");
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify({ query, type: "auto", numResults: Math.min(10, limit),
      contents: { summary: true } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Exa 联网搜索失败（HTTP ${res.status}）`);
  const data = await res.json() as { results?: Array<{ title?: string; url?: string; summary?: string; publishedDate?: string }> };
  return (data.results || []).filter((r) => r.title && r.url)
    .map((r) => ({ title: r.title!, url: r.url!, summary: r.summary || "", publishedDate: r.publishedDate || "" }));
}
export function exaConfigured(apiKey?: string): boolean { return Boolean(apiKey?.trim() || process.env.EXA_API_KEY?.trim()); }
