/**
 * 搜客清单质量标注：历史候选里混着「文章标题当公司 / 国家未知 / 无联系方式」，
 * 不回溯删除，只在展示层标清问题并可按质量筛选，认领前也能提醒。
 * 判定口径与后端 lead-providers 的文章标题识别保持一致（保守：宁可少标，
 * 不把真公司标成文章）。
 */
export interface ProspectQualityInput {
  company: string;
  country?: string;
  website?: string;
  contact?: string;
  contactInfo?: string;
}

export interface ProspectQuality {
  /** 疑似文章标题而非公司名 */
  articleLike: boolean;
  /** 国家未知/待核实 */
  countryUnknown: boolean;
  /** 没有可用联系方式（空或占位词） */
  noContact: boolean;
  /** 问题标签（人话），空数组 = 信息完整 */
  issues: string[];
  /** 可直接联系：有联系方式且不像文章标题 */
  contactable: boolean;
}

const ARTICLE_TITLE_PATTERN = /^(how|what|why|when|where|which|who|top\s*\d+|\d+\s+(best|top|ways|tips|reasons|things))\b|\b(how to|guide|tips|trends|market (report|analysis|size|overview)|industry (report|analysis|news)|press release|case study|white ?paper|ranking|ranked|best .{0,40} in 20\d\d)\b|[?？]\s*$|如何|怎么|为什么|是什么|十大|排名|排行榜|指南|攻略|盘点|趋势|市场(分析|报告|规模)|行业(报告|分析|资讯|新闻)|新闻|资讯|案例分享/iu;
const ARTICLE_PATH_PATTERN = /\/(blog|blogs|news|article|articles|post|posts|story|stories|press|press-release|magazine|guide|guides|how-to|insights?|resources?|whitepapers?|case-stud(?:y|ies)|20\d\d\/\d{1,2})(\/|$)/iu;
const COMPANY_SUFFIX_PATTERN = /\b(gmbh|ag|kg|ltd\.?|limited|inc\.?|llc|corp\.?|company|group|holdings|s\.?a\.?|s\.?r\.?l\.?|b\.?v\.?|pty|pvt|sdn\.?\s*bhd\.?|fz-?llc|fze)\b|有限公司|集团|株式会社/iu;
const UNKNOWN_VALUES = new Set(["", "未知", "待核实", "待维护", "待人工核实", "unknown", "n/a", "na", "none", "-"]);

function isUnknown(value?: string): boolean {
  return UNKNOWN_VALUES.has((value || "").trim().toLocaleLowerCase("en-US"));
}

export function assessProspectQuality(input: ProspectQualityInput): ProspectQuality {
  const company = (input.company || "").trim();
  const words = company.split(/\s+/u).filter(Boolean);
  const hasCompanySuffix = COMPANY_SUFFIX_PATTERN.test(company);
  let pathname = "";
  try {
    const raw = (input.website || "").trim();
    if (raw) pathname = new URL(/^https?:\/\//iu.test(raw) ? raw : `https://${raw}`).pathname;
  } catch { pathname = ""; }
  // 带公司后缀的长名字（如全称公司）不标文章；其余命中文章句式/长句/文章路径才标。
  const articleLike = !hasCompanySuffix && Boolean(company) && (
    ARTICLE_TITLE_PATTERN.test(company)
    || words.length > 8
    || company.length > 60
    || (ARTICLE_PATH_PATTERN.test(pathname) && (words.length > 4 || company.length > 24))
  );
  const countryUnknown = isUnknown(input.country);
  const noContact = isUnknown(input.contactInfo) && isUnknown(input.contact);
  const issues: string[] = [];
  if (articleLike) issues.push("疑似文章标题");
  if (countryUnknown) issues.push("国家未知");
  if (noContact) issues.push("无联系方式");
  return {
    articleLike,
    countryUnknown,
    noContact,
    issues,
    contactable: !articleLike && !noContact,
  };
}
