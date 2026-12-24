/**
 * Google Maps 获客 Provider
 *
 * 集成 gosom/google-maps-scraper (8,640 Stars, MIT)
 * GitHub: https://github.com/gosom/google-maps-scraper
 *
 * 功能：
 * - 输入关键词 + 地区，搜索 Google Maps 上的商家
 * - 提取：公司名、地址、电话、网站、评分、评论数、营业时间、经纬度
 * - 通过 Docker 运行 Go 二进制程序，输出 JSONL 格式
 * - 解析结果，返回结构化数据，供自动搜客功能调用
 *
 * 安全注意：
 * - 关键词和地区经过严格校验，防止命令注入
 * - Docker 容器使用 --rm，运行后自动删除
 * - 输出文件在临时目录，处理完即删除
 * - 不执行用户提供的任意命令，只运行固定的 scraper 命令
 * - 搜索结果按 teamId 隔离（调用方负责）
 *
 * 使用方法：
 * - 需安装 Docker
 * - 首次运行会下载 gosom/google-maps-scraper 镜像
 * - 搜索时遵守 Google 服务条款，控制搜索频率
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// ============================================================
// 类型定义
// ============================================================

/** Google Maps 商家数据（对应 gosom 输出的 JSONL 字段） */
export interface GoogleMapsBusiness {
  /** 公司名 */
  title: string;
  /** 业务类别，如：Auto Parts Store, Restaurant */
  category: string;
  /** 地址 */
  address: string;
  /** 完整地址（街道、城市、邮编、州、国家） */
  completeAddress?: {
    street?: string;
    city?: string;
    postalCode?: string;
    state?: string;
    country?: string;
  };
  /** 营业时间 */
  openHours?: string;
  /** 网站 */
  website?: string;
  /** 电话 */
  phone?: string;
  /** 评分（0-5） */
  reviewRating?: number;
  /** 评论数 */
  reviewCount?: number;
  /** 纬度 */
  latitude?: number;
  /** 经度 */
  longitude?: number;
  /** 营业状态 */
  status?: string;
  /** 业务描述 */
  descriptions?: string;
  /** Google Maps 链接 */
  link?: string;
  /** 邮箱（需 -email 参数） */
  emails?: string[];
  /** 时区 */
  timezone?: string;
  /** 价格区间 */
  priceRange?: string;
}

/** 搜索请求参数 */
export interface GoogleMapsSearchInput {
  /** 关键词，如：auto parts distributor */
  query: string;
  /** 地区，如：Dubai, UAE */
  region: string;
  /** 最大结果数（1-100） */
  limit?: number;
  /** 是否提取邮箱（会显著增加耗时） */
  extractEmail?: boolean;
  /** 语言代码，默认 en */
  lang?: string;
}

/** 搜索结果 */
export interface GoogleMapsSearchResult {
  /** 搜索到的商家列表 */
  businesses: GoogleMapsBusiness[];
  /** 总数 */
  total: number;
  /** 查询字符串 */
  query: string;
  /** 耗时（毫秒） */
  durationMs: number;
}

// ============================================================
// 输入校验
// ============================================================

/**
 * 校验搜索查询，防止命令注入
 * 只允许字母、数字、空格、连字符、逗号、句点
 */
function validateQuery(query: string): void {
  if (!query || query.trim().length === 0) {
    throw new Error("搜索关键词不能为空");
  }
  if (query.length > 200) {
    throw new Error("搜索关键词过长（最多 200 字符）");
  }
  // 禁止 shell 特殊字符：$ ` \ ; | & < > ( ) { } [ ] * ? ~ # ! 等
  // 只允许：字母、数字、空格、连字符、下划线、逗号、句点、斜杠
  if (!/^[a-zA-Z0-9\s\-_,\.\/]+$/.test(query)) {
    throw new Error("搜索关键词包含非法字符");
  }
}

function validateRegion(region: string): void {
  if (!region || region.trim().length === 0) {
    throw new Error("地区不能为空");
  }
  if (region.length > 100) {
    throw new Error("地区过长（最多 100 字符）");
  }
  if (!/^[a-zA-Z0-9\s\-_,\.\/]+$/.test(region)) {
    throw new Error("地区包含非法字符");
  }
}

// ============================================================
// Scraper 执行
// ============================================================

/**
 * 通过 Docker 运行 gosom/google-maps-scraper
 *
 * 命令：
 * docker run --rm \
 *   -v <tmpdir>:/queries:ro \
 *   -v <tmpdir>:/out \
 *   gosom/google-maps-scraper \
 *   -input /queries/queries.txt \
 *   -results /out/results.jsonl \
 *   -json \
 *   -depth 1 \
 *   [-email]
 *
 * 安全：
 * - 使用 execFile（非 shell），参数数组传递，防止注入
 * - 临时目录随机生成，用完即删除
 * - Docker --rm，容器运行后自动删除
 * - 超时 5 分钟，防止挂起
 */
export async function searchGoogleMaps(
  input: GoogleMapsSearchInput
): Promise<GoogleMapsSearchResult> {
  const startTime = Date.now();
  const query = `${input.query} in ${input.region}`;
  validateQuery(input.query);
  validateRegion(input.region);

  const limit = Math.min(100, Math.max(1, input.limit || 20));
  const extractEmail = input.extractEmail === true;
  const lang = input.lang || "en";

  // 创建临时目录
  const workDir = await mkdtemp(join(tmpdir(), "gmaps-"));
  const queriesFile = join(workDir, "queries.txt");
  const resultsFile = join(workDir, "results.jsonl");

  try {
    // 写入查询文件（每行一个查询）
    await writeFile(queriesFile, `${query}\n`, "utf-8");

    // 优先用镜像内 gosom 二进制直跑（2026-12-24：backend 容器里没有 docker，
    // 旧 docker run 路径在生产一直跑不了）；本机开发没装二进制才回退 docker。
    const scraperArgs = [
      "-input", queriesFile,
      "-results", resultsFile,
      "-json",
      "-depth", "1",
      "-lang", lang,
      "-exit-on-inactivity", "3m",
      ...(extractEmail ? ["-email"] : []),
      // 服务器直连 Google 不通时配 GMAPS_PROXY（http://user:pass@host:port）走代理。
      ...(process.env.GMAPS_PROXY?.trim() ? ["-proxies", process.env.GMAPS_PROXY.trim()] : []),
    ];
    const bin = process.env.GMAPS_SCRAPER_BIN || "google-maps-scraper";
    try {
      await execFileAsync(bin, scraperArgs, {
        timeout: 5 * 60 * 1000, maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, DISABLE_TELEMETRY: "1", HOME: "/opt/gmaps-home", PLAYWRIGHT_BROWSERS_PATH: "/opt/browsers", SCRAPEMATE_SKIP_PLAYWRIGHT_BROWSER_INSTALL: "1" },
      });
    } catch (binErr) {
      if (!(binErr instanceof Error) || !binErr.message.includes("ENOENT")) throw binErr;
      await execFileAsync("docker", [
        "run", "--rm", "-v", `${workDir}:/work:rw`, "gosom/google-maps-scraper",
        "-input", "/work/queries.txt", "-results", "/work/results.jsonl",
        "-json", "-depth", "1", "-lang", lang, "-exit-on-inactivity", "2m",
        ...(extractEmail ? ["-email"] : []),
      ], { timeout: 5 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 });
    }

    // 读取结果文件
    let content: string;
    try {
      content = await readFile(resultsFile, "utf-8");
    } catch {
      // 结果文件不存在，说明没有找到商家
      return {
        businesses: [],
        total: 0,
        query,
        durationMs: Date.now() - startTime
      };
    }

    // 解析 JSONL（每行一个 JSON 对象）
    const businesses: GoogleMapsBusiness[] = [];
    const lines = content.split("\n").filter((line) => line.trim().length > 0);

    for (const line of lines) {
      try {
        const raw = JSON.parse(line) as Record<string, unknown>;
        const business = parseBusiness(raw);
        if (business.title) {
          businesses.push(business);
        }
      } catch {
        // 跳过无法解析的行
        continue;
      }
      if (businesses.length >= limit) break;
    }

    return {
      businesses,
      total: businesses.length,
      query,
      durationMs: Date.now() - startTime
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "未知错误";
    // Docker 未安装或镜像下载失败
    if (message.includes("docker") || message.includes("ENOENT")) {
      throw new Error("Google 地图找商家未开通：gosom 二进制和 Docker 都不可用");
    }
    if (message.includes("timeout")) {
      throw new Error("搜索超时（5 分钟），请减少搜索范围或稍后重试");
    }
    throw new Error(`Google Maps 搜索失败：${message}`);
  } finally {
    // 清理临时目录
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 解析 gosom 输出的原始 JSON 对象为 GoogleMapsBusiness
 */
function parseBusiness(raw: Record<string, unknown>): GoogleMapsBusiness {
  const getString = (key: string): string | undefined => {
    const val = raw[key];
    return typeof val === "string" && val.length > 0 ? val : undefined;
  };
  const getNumber = (key: string): number | undefined => {
    const val = raw[key];
    if (typeof val === "number") return val;
    if (typeof val === "string") {
      const num = parseFloat(val);
      return Number.isFinite(num) ? num : undefined;
    }
    return undefined;
  };

  // complete_address 可能是对象或字符串
  let completeAddress: GoogleMapsBusiness["completeAddress"];
  const rawAddr = raw.complete_address;
  if (rawAddr && typeof rawAddr === "object" && !Array.isArray(rawAddr)) {
    const addr = rawAddr as Record<string, unknown>;
    completeAddress = {
      street: typeof addr.street === "string" ? addr.street : undefined,
      city: typeof addr.city === "string" ? addr.city : undefined,
      postalCode: typeof addr.postal_code === "string" ? addr.postal_code : undefined,
      state: typeof addr.state === "string" ? addr.state : undefined,
      country: typeof addr.country === "string" ? addr.country : undefined
    };
  }

  // emails 可能是数组
  let emails: string[] | undefined;
  if (Array.isArray(raw.emails)) {
    emails = raw.emails.filter((e): e is string => typeof e === "string");
    if (emails.length === 0) emails = undefined;
  }

  return {
    title: getString("title") || "",
    category: getString("category") || "",
    address: getString("address") || "",
    completeAddress,
    openHours: getString("open_hours"),
    website: getString("website"),
    phone: getString("phone"),
    reviewRating: getNumber("review_rating"),
    reviewCount: getNumber("review_count"),
    latitude: getNumber("latitude"),
    longitude: getNumber("longitude"),
    status: getString("status"),
    descriptions: getString("descriptions"),
    link: getString("link"),
    emails,
    timezone: getString("timezone"),
    priceRange: getString("price_range")
  };
}

// ============================================================
// 转换为 CRM 候选格式
// ============================================================

/**
 * 将 Google Maps 商家转换为自动搜客候选格式
 * 供 auto-search-service 使用
 */
export function toAutoSearchCandidate(business: GoogleMapsBusiness): {
  companyName: string;
  website?: string;
  country?: string;
  region?: string;
  industry?: string;
  contactEmail?: string;
  contactPhone?: string;
  sourceUrl?: string;
} {
  return {
    companyName: business.title,
    website: business.website,
    country: business.completeAddress?.country,
    region: business.completeAddress?.city || business.completeAddress?.state,
    industry: business.category,
    contactEmail: business.emails?.[0],
    contactPhone: business.phone,
    sourceUrl: business.link
  };
}

/**
 * 检查 Docker 是否可用
 */
export async function checkDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["--version"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}
