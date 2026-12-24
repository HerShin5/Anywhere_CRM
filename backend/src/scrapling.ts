import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { getAppSetting, setAppSetting } from "./app-settings.js";
import { assertPublicHttpUrl } from "./outbound-security.js";
import { safePythonPath } from "./executable-allowlist.js";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Scrapling 集成（2026-12-07，大哥要求：把 Scrapling 装进 CRM，搜客直接在
// CRM 里抓网页，抓回来的公司/联系方式自动进线索库去重）。
//
// Scrapling：Python 网页爬虫框架（10.8 万 Star，BSD-3），
// GitHub：https://github.com/D4Vinci/Scrapling
// 能力：快速 HTTP 请求、隐身浏览器（Playwright）、JS 渲染、
// Cloudflare Turnstile 绕过、代理轮换、MCP server、Agent Skill。
//
// 接法：后端通过 execFile 调本机 python3 执行一段驱动脚本（不经过 shell，
// 参数走文件，不拼命令字符串，防命令注入）。驱动脚本用 Scrapling 的
// Fetcher（默认）或 StealthyFetcher（useStealth=true，JS 渲染/反爬）抓页，
// 按 CSS 选择器抽字段，输出 JSON。
//
// 未安装时：各接口明确报 501「Scrapling 未安装」，附 pip 安装命令，
// 不假装抓到数据。生产 backend 镜像已装（2026-12-24，Dockerfile.backend：
// venv 里 scrapling[fetchers]==0.5.2 + patchright Chromium，
// /usr/local/bin/python3 指向 venv）；本机开发需自装：
// pip install "scrapling[fetchers]==0.5.2" 后再 patchright install chromium。
// ---------------------------------------------------------------------------

export interface ScraplingConfig {
  enabled: boolean;
  /** Python 解释器路径，默认 python3 */
  pythonPath: string;
  /** 默认是否用隐身浏览器（JS 渲染/反爬） */
  useStealth: boolean;
  /** 单次抓取最多返回条数 */
  maxItems: number;
}

export interface ScrapeSelector {
  /** 字段名，只允许字母数字 _ - */
  name: string;
  /** CSS 选择器 */
  css: string;
}

export interface ScrapeItem {
  /** 命中的文本（去空白、截断） */
  text: string;
  /** 该元素里的链接 */
  href: string;
  /** 该元素文本里的邮箱 */
  emails: string[];
  /** 该元素文本里的电话 */
  phones: string[];
}

export interface ScrapeResult {
  url: string;
  title: string;
  description: string;
  /** 全页邮箱（去重） */
  emails: string[];
  /** 全页电话（去重） */
  phones: string[];
  /** 全页链接（去重，上限 50） */
  links: string[];
  /** 按选择器分组的命中 */
  matches: Record<string, ScrapeItem[]>;
  durationMs: number;
}

function scraplingConfigKey(teamId: string): string {
  return `scrapling_config:${teamId}`;
}

export async function getScraplingConfig(teamId: string): Promise<ScraplingConfig> {
  const raw = await getAppSetting(scraplingConfigKey(teamId));
  const fallback: ScraplingConfig = { enabled: true, pythonPath: "python3", useStealth: false, maxItems: 20 };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ScraplingConfig>;
    return {
      enabled: parsed.enabled !== false,
      pythonPath: safePythonPath(parsed.pythonPath),
      useStealth: parsed.useStealth === true,
      maxItems: Number.isFinite(parsed.maxItems) ? Math.min(100, Math.max(1, Math.floor(parsed.maxItems as number))) : 20
    };
  } catch {
    return fallback;
  }
}

export async function saveScraplingConfig(teamId: string, config: ScraplingConfig): Promise<void> {
  await setAppSetting(scraplingConfigKey(teamId), JSON.stringify({ ...config, pythonPath: safePythonPath(config.pythonPath) }));
}

export class ScraplingNotAvailableError extends Error {
  constructor() {
    super("Scrapling 未安装：请在服务器上执行 pip install scrapling curl_cffi patchright browserforge（实测 0.5.2 光装 scrapling 不够，curl_cffi / patchright / browserforge 需另装；隐身模式另需 playwright install chromium），装好后重试");
    this.name = "ScraplingNotAvailableError";
  }
}

/** 探活：python 里能否 import scrapling。 */
export async function checkScraplingAvailable(pythonPath = "python3"): Promise<boolean> {
  try {
    await execFileAsync(safePythonPath(pythonPath), ["-c", "import scrapling"], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

const SELECTOR_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function validateSelectors(selectors: unknown): ScrapeSelector[] {
  if (selectors === undefined || selectors === null) return [];
  if (!Array.isArray(selectors)) throw new Error("selectors 须为数组（每项 {name, css}）");
  if (selectors.length > 10) throw new Error("选择器最多 10 个");
  return (selectors as Array<Record<string, unknown>>).map((item) => {
    const name = String(item.name || "").trim();
    const css = String(item.css || "").trim();
    if (!SELECTOR_NAME_RE.test(name)) throw new Error(`选择器名称不合法：${name || "(空)"}（只允许字母数字 _ -，1-40 字符）`);
    if (!css || css.length > 200 || /[\r\n;]/.test(css)) {
      throw new Error(`选择器 CSS 不合法：${name}（1-200 字符，不含换行与分号）`);
    }
    return { name, css };
  });
}

/**
 * Scrapling 驱动脚本：由后端写进临时目录、execFile 执行、用完即删。
 * 只读 stdin 外的配置文件（argv[1]），结果打 stdout（单行 JSON）。
 * 失败时打 stderr 并以非零码退出，后端把 stderr 第一行转成报错。
 */
const DRIVER_SCRIPT = `
import json, re, sys

def fail(message):
    print(json.dumps({"ok": False, "error": message}), file=sys.stderr)
    sys.exit(1)

try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        cfg = json.load(f)
except Exception as exc:
    fail(f"读配置失败：{exc}")

url = cfg.get("url", "")
selectors = cfg.get("selectors", [])
use_stealth = bool(cfg.get("useStealth"))
limit = int(cfg.get("limit", 20))

try:
    if use_stealth:
        from scrapling.fetchers import StealthyFetcher
        # 0.5.2 口径：StealthyFetcher.fetch 是类方法，headless/timeout 直接传
        # （后端镜像钉 scrapling[fetchers]==0.5.2，见 Dockerfile.backend）
        page = StealthyFetcher.fetch(url, headless=True, timeout=60000)
    else:
        from scrapling.fetchers import Fetcher
        page = Fetcher.get(url, timeout=30000)
except ImportError:
    fail("Scrapling 未安装：pip install scrapling")
except Exception as exc:
    fail(f"抓取失败：{exc}")

EMAIL_RE = re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}", re.I)
PHONE_RE = re.compile(r"\\+?[0-9][0-9\\s().-]{6,17}[0-9]")

def clean(text, limit_chars=500):
    text = re.sub(r"\\s+", " ", (text or "")).strip()
    return text[:limit_chars]

def contacts(text):
    emails = sorted(set(e.lower() for e in EMAIL_RE.findall(text or "")))[:20]
    phones = sorted(set(p.strip() for p in PHONE_RE.findall(text or "")))[:20]
    return emails, phones

title = ""
try:
    title = clean(page.css("title::text").get() or "", 200)
except Exception:
    pass
description = ""
try:
    description = clean(page.css('meta[name="description"]::attr(content)').get() or "", 500)
except Exception:
    pass

body_text = ""
try:
    # 用 "body ::text"（带空格）取全部后代文本节点。旧写法 "body::text" 只取
    # body 的直接子文本，基本是空串，邮箱电话永远抽不到。
    body_text = " ".join(t for t in page.css("body ::text").getall() if t and t.strip())
except Exception:
    body_text = ""
# 原始 HTML 也要扫邮箱：很多站把邮箱放在 JSON-LD / mailto 链接里，可见文本里没有
# （比如 ARB 的邮箱只在 JSON-LD 的 ContactPoint 里）。
html_text = ""
try:
    html_text = page.html_content or ""
except Exception:
    html_text = ""
emails, _ = contacts(body_text + " " + html_text)
# 电话：可见文本 + JSON-LD 的 telephone 字段。HTML 全扫误报太多（日期/版本号/ID
# 都会被电话正则命中），所以电话不直接扫 HTML。
_, phones = contacts(body_text)
try:
    for m in re.finditer(r'"telephone"\\s*:\\s*"([^"]+)"', html_text):
        phones.append(m.group(1).strip())
except Exception:
    pass
phones = sorted(set(
    p for p in phones
    if p and not (p.isdigit() and len(p) > 11)  # 纯数字超长串是时间戳/ID，不是电话
))[:20]

links = []
try:
    for href in page.css("a::attr(href)").getall()[:200]:
        href = (href or "").strip()
        if href.startswith("http"):
            links.append(href)
    links = sorted(set(links))[:50]
except Exception:
    pass

matches = {}
for sel in selectors:
    name = sel.get("name", "")
    css = sel.get("css", "")
    items = []
    try:
        for el in page.css(css)[:limit]:
            text = clean(el.css("::text").getall()[0] if el.css("::text").getall() else "")
            if not text:
                try:
                    text = clean(" ".join(el.css("::text").getall()))
                except Exception:
                    text = ""
            href = ""
            try:
                href = (el.css("a::attr(href)").get() or el.css("::attr(href)").get() or "").strip()
            except Exception:
                href = ""
            e, p = contacts(text)
            if text:
                items.append({"text": text, "href": href, "emails": e, "phones": p})
    except Exception as exc:
        matches[name] = []
        print(json.dumps({"ok": False, "error": f"选择器 {name} 执行失败：{exc}"}), file=sys.stderr)
        sys.exit(1)
    matches[name] = items

out = {
    "ok": True,
    "title": title,
    "description": description,
    "emails": emails,
    "phones": phones,
    "links": links,
    "matches": matches,
}
print(json.dumps(out, ensure_ascii=False))
`;

export interface ScrapeInput {
  url: string;
  selectors?: ScrapeSelector[];
  useStealth?: boolean;
  limit?: number;
}

/**
 * 抓一个公开网页：SSRF 校验（只允许公网 HTTP/HTTPS）→ 驱动脚本抓取 →
 * 解析 JSON。Scrapling 未安装或抓取失败时抛错，调用方转 501/502。
 */
export async function scrapeUrl(teamId: string, input: ScrapeInput): Promise<ScrapeResult> {
  const config = await getScraplingConfig(teamId);
  if (!config.enabled) throw new Error("Scrapling 未启用：请先在设置里启用");
  const url = input.url.trim();
  // SSRF：只允许公网地址，内网/localhost/云元数据一律拒绝。
  // 抓公开网页允许 example.com 等保留域名（有真实页面，常拿来验证爬虫通不通；
  // 2026-12-24 实测：自动流规则抓 example.com 被占位拦截、候选 0 且失败不露面）。
  await assertPublicHttpUrl(url, { allowPlaceholder: true });
  const selectors = validateSelectors(input.selectors ?? []);
  const limit = Math.min(config.maxItems, Math.max(1, input.limit ?? config.maxItems));
  const useStealth = input.useStealth ?? config.useStealth;

  if (!(await checkScraplingAvailable(config.pythonPath))) throw new ScraplingNotAvailableError();

  const startTime = Date.now();
  const workDir = await mkdtemp(join(tmpdir(), "scrapling-"));
  const configPath = join(workDir, "job.json");
  const driverPath = join(workDir, "driver.py");
  try {
    await writeFile(configPath, JSON.stringify({ url, selectors, useStealth, limit }), "utf-8");
    await writeFile(driverPath, DRIVER_SCRIPT, "utf-8");
    const { stdout } = await execFileAsync(safePythonPath(config.pythonPath), [driverPath, configPath], {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024
    });
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (parsed.ok !== true) throw new Error(String(parsed.error || "抓取失败"));
    return {
      url,
      title: String(parsed.title || ""),
      description: String(parsed.description || ""),
      emails: (parsed.emails as string[]) || [],
      phones: (parsed.phones as string[]) || [],
      links: (parsed.links as string[]) || [],
      matches: (parsed.matches as Record<string, ScrapeItem[]>) || {},
      durationMs: Date.now() - startTime
    };
  } catch (error) {
    if (error instanceof ScraplingNotAvailableError) throw error;
    const message = error instanceof Error ? error.message : "抓取失败";
    if (message.includes("Scrapling 未安装")) throw new ScraplingNotAvailableError();
    if (/timed out|timeout/i.test(message)) throw new Error("抓取超时（120 秒），目标站响应太慢或需隐身模式");
    throw new Error(`Scrapling 抓取失败：${message.split("\n")[0].slice(0, 300)}`);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** 从抓取结果里拼候选线索：每条选择器命中取首行当公司名，附邮箱/电话；无命中时用页面标题兜底。 */
export function candidatesFromScrape(
  result: ScrapeResult,
  country: string
): Array<{ company: string; contact: string; email: string; phone: string; website: string }> {
  const seen = new Set<string>();
  const candidates: Array<{ company: string; contact: string; email: string; phone: string; website: string }> = [];
  const push = (company: string, email: string, phone: string, website = result.url) => {
    const name = company.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name || name.length < 2) return;
    const key = `${name.toLowerCase()}|${country.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ company: name, contact: "", email, phone, website });
  };
  for (const items of Object.values(result.matches)) {
    for (const item of items) {
      // 命中文本首行通常是公司/产品名，取首行当公司名。
      const firstLine = item.text.split(/[|\-–—·•]/)[0].trim();
      // 命中元素带链接时用它当公司网址（名录页每家公司常链到自己官网），没有才用抓取页。
      push(firstLine, item.emails[0] || "", item.phones[0] || "", item.href || result.url);
    }
  }
  if (candidates.length === 0 && result.title) {
    push(result.title, result.emails[0] || "", result.phones[0] || "");
  }
  return candidates.slice(0, 50);
}

/** 抓取结果的 externalId：同一 URL + 同一公司跨运行去重用。 */
export function scraplingExternalId(url: string, company: string): string {
  return `scrapling:${createHash("sha256").update(`${url}\n${company.toLowerCase()}`).digest("hex").slice(0, 24)}`;
}
