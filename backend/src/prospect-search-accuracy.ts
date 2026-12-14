/**
 * 搜客准确性共享逻辑：国家归一化、国家过滤、相关性过滤。
 *
 * 背景（2026-12-14 深挖）：
 * - 国家别名表此前只有约 30 个国家，泰国/阿联酋/菲律宾等目标市场与候选的
 *   ISO 代码（TH/AE/PH）对不上，明确在目标市场的候选被误杀；OpenCorporates
 *   的辖区代码 us_de 也对不上 US。
 * - 排除关键词此前只有采购类数据源在查，网页/公司库/AI 源返回的候选
 *   即使命中排除词也照样入池；产品/行业相关性没有任何落库前过滤，
 *   注册库按名称模糊命中的无关实体直接当候选。
 * - business 字段多处回填查询关键词冒充业务（见 lead-providers），
 *   相关性判断必须把这种「查询回声」剔掉再比对，否则永远假相关。
 *
 * 口径：
 * - 国家未知（空/未知/待核实）不剔除：没证据说它不在目标市场。
 * - 目标为空或含 Global/全球/不限 时不限制国家。
 * - 相关性：产品/行业词与候选文本（公司名/真实业务/描述/证据/域名）
 *   至少命中一个有意义的词；跨语言无法判断时（中文词 vs 英文文本或反之）
 *   不剔除，避免把语言差异误判成不相关；精确标识（LEI/CIK/注册号等）
 *   命中 providerRecordId 时放行。
 * - 排除词是用户明确指令，命中即剔除，不受跨语言放行影响。
 */

// ISO 3166-1 alpha-2 为归一化目标；键为去空格/标点后的小写别名（英文名、
// 常见变体、ISO alpha-3、中文名）。只收外贸搜客常见市场 + 旧表全部条目。
const COUNTRY_ALIASES: Record<string, string> = {
  // 北美
  us: "US", usa: "US", unitedstates: "US", unitedstatesofamerica: "US", america: "US", 美国: "US",
  ca: "CA", can: "CA", canada: "CA", 加拿大: "CA",
  mx: "MX", mex: "MX", mexico: "MX", 墨西哥: "MX",
  // 欧洲
  gb: "GB", gbr: "GB", uk: "GB", unitedkingdom: "GB", greatbritain: "GB", england: "GB", 英国: "GB", 英格兰: "GB",
  ie: "IE", irl: "IE", ireland: "IE", 爱尔兰: "IE",
  de: "DE", deu: "DE", germany: "DE", deutschland: "DE", 德国: "DE",
  fr: "FR", fra: "FR", france: "FR", 法国: "FR",
  it: "IT", ita: "IT", italy: "IT", 意大利: "IT",
  es: "ES", esp: "ES", spain: "ES", 西班牙: "ES",
  pt: "PT", prt: "PT", portugal: "PT", 葡萄牙: "PT",
  nl: "NL", nld: "NL", netherlands: "NL", holland: "NL", 荷兰: "NL",
  be: "BE", bel: "BE", belgium: "BE", 比利时: "BE",
  lu: "LU", luxembourg: "LU", 卢森堡: "LU",
  ch: "CH", che: "CH", switzerland: "CH", 瑞士: "CH",
  at: "AT", aut: "AT", austria: "AT", 奥地利: "AT",
  pl: "PL", pol: "PL", poland: "PL", 波兰: "PL",
  cz: "CZ", cze: "CZ", czechia: "CZ", czechrepublic: "CZ", 捷克: "CZ",
  sk: "SK", slovakia: "SK", 斯洛伐克: "SK",
  hu: "HU", hungary: "HU", 匈牙利: "HU",
  ro: "RO", romania: "RO", 罗马尼亚: "RO",
  bg: "BG", bulgaria: "BG", 保加利亚: "BG",
  gr: "GR", greece: "GR", 希腊: "GR",
  hr: "HR", croatia: "HR", 克罗地亚: "HR",
  si: "SI", slovenia: "SI", 斯洛文尼亚: "SI",
  rs: "RS", serbia: "RS", 塞尔维亚: "RS",
  ua: "UA", ukraine: "UA", 乌克兰: "UA",
  ru: "RU", rus: "RU", russia: "RU", russianfederation: "RU", 俄罗斯: "RU",
  by: "BY", belarus: "BY", 白俄罗斯: "BY",
  se: "SE", swe: "SE", sweden: "SE", 瑞典: "SE",
  no: "NO", norway: "NO", 挪威: "NO",
  dk: "DK", denmark: "DK", 丹麦: "DK",
  fi: "FI", finland: "FI", 芬兰: "FI",
  is: "IS", iceland: "IS", 冰岛: "IS",
  ee: "EE", estonia: "EE", 爱沙尼亚: "EE",
  lv: "LV", latvia: "LV", 拉脱维亚: "LV",
  lt: "LT", lithuania: "LT", 立陶宛: "LT",
  tr: "TR", tur: "TR", turkey: "TR", türkiye: "TR", turkiye: "TR", 土耳其: "TR",
  // 亚洲
  cn: "CN", chn: "CN", china: "CN", 中国: "CN",
  hk: "HK", hongkong: "HK", 中国香港: "HK", 香港: "HK",
  tw: "TW", twn: "TW", taiwan: "TW", 中国台湾: "TW", 台湾: "TW",
  jp: "JP", jpn: "JP", japan: "JP", 日本: "JP",
  kr: "KR", kor: "KR", southkorea: "KR", korea: "KR", korearepublicof: "KR", republicofkorea: "KR", 韩国: "KR",
  kp: "KP", northkorea: "KP", 朝鲜: "KP",
  in: "IN", ind: "IN", india: "IN", 印度: "IN",
  pk: "PK", pakistan: "PK", 巴基斯坦: "PK",
  bd: "BD", bangladesh: "BD", 孟加拉国: "BD", 孟加拉: "BD",
  lk: "LK", srilanka: "LK", 斯里兰卡: "LK",
  np: "NP", nepal: "NP", 尼泊尔: "NP",
  th: "TH", tha: "TH", thailand: "TH", 泰国: "TH",
  vn: "VN", vnm: "VN", vietnam: "VN", vietnamrepublicof: "VN", 越南: "VN",
  my: "MY", mys: "MY", malaysia: "MY", 马来西亚: "MY",
  sg: "SG", sgp: "SG", singapore: "SG", 新加坡: "SG",
  id: "ID", idn: "ID", indonesia: "ID", 印度尼西亚: "ID", 印尼: "ID",
  ph: "PH", phl: "PH", philippines: "PH", 菲律宾: "PH",
  kh: "KH", cambodia: "KH", 柬埔寨: "KH",
  mm: "MM", myanmar: "MM", burma: "MM", 缅甸: "MM",
  la: "LA", laos: "LA", 老挝: "LA",
  bn: "BN", brunei: "BN", 文莱: "BN",
  mn: "MN", mongolia: "MN", 蒙古: "MN",
  kz: "KZ", kazakhstan: "KZ", 哈萨克斯坦: "KZ",
  uz: "UZ", uzbekistan: "UZ", 乌兹别克斯坦: "UZ",
  // 中东
  ae: "AE", are: "AE", uae: "AE", unitedarabemirates: "AE", 阿联酋: "AE", 阿拉伯联合酋长国: "AE",
  sa: "SA", sau: "SA", saudiarabia: "SA", 沙特阿拉伯: "SA", 沙特: "SA",
  qa: "QA", qatar: "QA", 卡塔尔: "QA",
  kw: "KW", kuwait: "KW", 科威特: "KW",
  om: "OM", oman: "OM", 阿曼: "OM",
  bh: "BH", bahrain: "BH", 巴林: "BH",
  il: "IL", israel: "IL", 以色列: "IL",
  jo: "JO", jordan: "JO", 约旦: "JO",
  lb: "LB", lebanon: "LB", 黎巴嫩: "LB",
  iq: "IQ", iraq: "IQ", 伊拉克: "IQ",
  ir: "IR", iran: "IR", iranislamicrepublicof: "IR", 伊朗: "IR",
  eg: "EG", egy: "EG", egypt: "EG", 埃及: "EG",
  // 非洲
  ng: "NG", nga: "NG", nigeria: "NG", 尼日利亚: "NG",
  ke: "KE", kenya: "KE", 肯尼亚: "KE",
  za: "ZA", zaf: "ZA", southafrica: "ZA", 南非: "ZA",
  gh: "GH", ghana: "GH", 加纳: "GH",
  et: "ET", ethiopia: "ET", 埃塞俄比亚: "ET",
  ma: "MA", morocco: "MA", 摩洛哥: "MA",
  dz: "DZ", algeria: "DZ", 阿尔及利亚: "DZ",
  tn: "TN", tunisia: "TN", 突尼斯: "TN",
  tz: "TZ", tanzania: "TZ", 坦桑尼亚: "TZ",
  ug: "UG", uganda: "UG", 乌干达: "UG",
  ao: "AO", angola: "AO", 安哥拉: "AO",
  ci: "CI", cotedivoire: "CI", ivorycoast: "CI", 科特迪瓦: "CI",
  cm: "CM", cameroon: "CM", 喀麦隆: "CM",
  sn: "SN", senegal: "SN", 塞内加尔: "SN",
  // 拉美
  br: "BR", bra: "BR", brazil: "BR", 巴西: "BR",
  ar: "AR", argentina: "AR", 阿根廷: "AR",
  cl: "CL", chile: "CL", 智利: "CL",
  co: "CO", colombia: "CO", 哥伦比亚: "CO",
  pe: "PE", peru: "PE", 秘鲁: "PE",
  ve: "VE", venezuela: "VE", 委内瑞拉: "VE",
  ec: "EC", ecuador: "EC", 厄瓜多尔: "EC",
  bo: "BO", bolivia: "BO", 玻利维亚: "BO",
  py: "PY", paraguay: "PY", 巴拉圭: "PY",
  uy: "UY", uruguay: "UY", 乌拉圭: "UY",
  gt: "GT", guatemala: "GT", 危地马拉: "GT",
  pa: "PA", panama: "PA", 巴拿马: "PA",
  cr: "CR", costarica: "CR", 哥斯达黎加: "CR",
  do: "DO", dominicanrepublic: "DO", 多米尼加: "DO",
  // 大洋洲
  au: "AU", aus: "AU", australia: "AU", 澳大利亚: "AU",
  nz: "NZ", nzl: "NZ", newzealand: "NZ", 新西兰: "NZ"
};

const UNKNOWN_COUNTRY_VALUES = new Set([
  "", "unknown", "未知", "待维护", "待核实", "待人工核实", "na", "none", "null"
]);

function squashCountry(value: string) {
  return value
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[.\s_()\-]+/gu, "")
    .replace(/,/gu, "");
}

/**
 * 把任意来源的国家写法归一成 ISO alpha-2（认不出的原样返回压扁值，
 * 保证同写法仍可比对；未知返回 ""）。
 * 支持 OpenCorporates 辖区代码 us_de / ca_bc（取国家段）。
 */
export function normalizeCountryCode(value: string | null | undefined): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  // 辖区代码：us_de、gb_eng、ca_bc —— 国家段在前且为已知 alpha-2。
  const jurisdiction = /^([a-z]{2})[_-][a-z0-9]{1,4}$/iu.exec(raw);
  if (jurisdiction) {
    const head = jurisdiction[1].toLocaleLowerCase("en-US");
    if (COUNTRY_ALIASES[head] === head.toUpperCase()) return head.toUpperCase();
  }
  const squashed = squashCountry(raw);
  if (UNKNOWN_COUNTRY_VALUES.has(squashed)) return "";
  if (COUNTRY_ALIASES[squashed]) return COUNTRY_ALIASES[squashed];
  if (/^[a-z]{2}$/u.test(squashed)) return squashed.toUpperCase();
  return squashed;
}

export function splitCountryTargets(targetsRaw: string | string[] | null | undefined): string[] {
  return (Array.isArray(targetsRaw) ? targetsRaw : [targetsRaw || ""])
    .flatMap((value) => String(value || "").split(/[,，、/;；|]/u))
    .map((value) => value.trim())
    .filter(Boolean);
}

export interface CountryFilterResult<T> {
  opportunities: T[];
  skipped: Array<{ company: string; reason: string }>;
}

/**
 * 落库前国家过滤：目标明确、候选国家明确且不在目标内 → 剔除并计 skipped。
 * 候选国家未知不剔除；目标为空/全球/不限，或目标全部认不出时不限制
 * （认不出的目标不能拿来误杀，如用户填了城市名）。
 */
export function filterCountryMismatched<T extends { company: string; country?: string }>(
  items: T[],
  targetsRaw: string | string[] | null | undefined
): CountryFilterResult<T> {
  const targetParts = splitCountryTargets(targetsRaw);
  const unrestricted = !targetParts.length
    || targetParts.some((value) => /^(global|worldwide|全球|不限|all)$/iu.test(value));
  // 只认能归一到 alpha-2 的目标；认不出的目标词（如城市）不参与过滤，
  // 否则候选的 TH 永远对不上「曼谷」会被全误杀。
  const targets = new Set(
    targetParts
      .map((value) => normalizeCountryCode(value))
      .filter((value) => /^[A-Z]{2}$/u.test(value))
  );
  if (unrestricted || !targets.size) {
    return { opportunities: items, skipped: [] };
  }
  const opportunities: T[] = [];
  const skipped: Array<{ company: string; reason: string }> = [];
  for (const item of items) {
    const country = normalizeCountryCode(item.country || "");
    if (country && /^[A-Z]{2}$/u.test(country) && !targets.has(country)) {
      skipped.push({
        company: item.company || "未命名候选",
        reason: `国家不符：候选在「${item.country}」，目标市场是「${targetParts.join("、")}」`
      });
      continue;
    }
    opportunities.push(item);
  }
  return { opportunities, skipped };
}

// ---------------------------------------------------------------------------
// 相关性过滤
// ---------------------------------------------------------------------------

export interface RelevanceQuery {
  /** 产品关键词（字符串或数组，逗号分隔均可） */
  productKeywords?: string | string[];
  /** 行业词 */
  industry?: string | string[];
  industries?: string | string[];
  /** 同义词（正式任务 resolvedQuery.synonyms） */
  synonyms?: string | string[];
  /** 排除关键词：命中即剔除 */
  excludeKeywords?: string | string[];
  exclusions?: string | string[];
  /** 排除域名（正式任务 resolvedQuery.exclusionDomains） */
  exclusionDomains?: string[];
}

export interface RelevanceCandidate {
  company: string;
  business?: string;
  description?: string;
  evidenceSummary?: string;
  officialWebsite?: string;
  website?: string;
  providerRecordId?: string;
}

const RELEVANCE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "products", "product", "supplier",
  "suppliers", "company", "companies", "distributor", "distributors",
  "dealer", "dealers", "importer", "importers", "buyer", "buyers",
  "manufacturer", "manufacturers", "wholesale", "wholesaler", "global",
  "international", "solutions", "solution", "services", "service",
  "industry", "industrial", "commercial", "business", "trade", "trading",
  "group", "holdings", "limited", "ltd", "inc", "corp", "llc", "gmbh",
  "find", "finding", "search", "target", "customer", "customers",
  "采购", "采购商", "公司", "客户", "获客", "进口商", "经销商", "代理商",
  "供应商", "制造商", "产品", "目标", "搜索", "寻找", "行业", "贸易"
]);

function splitTerms(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .flatMap((item) => String(item || "").split(/[,，、/;；|]/u))
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 把短语拆成有意义的词：英文词 >=3 字母（或含数字的型号词），中文串 >=2 字。 */
export function relevanceTerms(query: RelevanceQuery): string[] {
  const phrases = [
    ...splitTerms(query.productKeywords),
    ...splitTerms(query.industry),
    ...splitTerms(query.industries),
    ...splitTerms(query.synonyms)
  ];
  const terms = new Set<string>();
  for (const phrase of phrases) {
    const normalized = phrase.normalize("NFKC").toLocaleLowerCase("en-US");
    for (const token of normalized.match(/[\p{L}\p{N}]+/gu) || []) {
      if (RELEVANCE_STOP_WORDS.has(token)) continue;
      const isCjk = /[\u3400-\u9fff]/u.test(token);
      if (isCjk ? token.length >= 2 : token.length >= 3) terms.add(token);
    }
  }
  return [...terms];
}

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function textTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const token of text.normalize("NFKC").toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]+/gu) || []) {
    tokens.add(token);
    tokens.add(stemToken(token));
  }
  return tokens;
}

function domainOf(value: string | undefined): string {
  if (!value) return "";
  try {
    return new URL(/^https?:\/\//iu.test(value) ? value : `https://${value}`)
      .hostname.replace(/^www\./iu, "").toLocaleLowerCase("en-US");
  } catch {
    return "";
  }
}

/**
 * 候选的可判断文本。business 若只是查询关键词的回声（与产品/行业词
 * 拼起来一模一样）不算证据，剔掉——否则每个候选都假相关。
 */
function candidateText(candidate: RelevanceCandidate, query: RelevanceQuery): string {
  const echo = [
    splitTerms(query.productKeywords).join(", "),
    splitTerms(query.industry).join(", "),
    splitTerms(query.industries).join(", ")
  ].map((value) => value.trim().toLocaleLowerCase("en-US")).filter(Boolean);
  const business = (candidate.business || "").trim();
  const businessIsEcho = business
    && echo.includes(business.toLocaleLowerCase("en-US"));
  return [
    candidate.company || "",
    businessIsEcho ? "" : business,
    candidate.description || "",
    candidate.evidenceSummary || "",
    domainOf(candidate.officialWebsite || candidate.website)
  ].filter(Boolean).join(" ");
}

const NON_COMPANY_HINTS = [
  "village in", "town in", "city in", "river in", "mountain in",
  "footballer", "singer-songwriter", "studio album", "species of",
  "genus of", "political party", "football club", "fictional character"
];

export type RelevanceVerdict =
  | { relevant: true }
  | { relevant: false; reason: string };

export function judgeRelevance(
  candidate: RelevanceCandidate,
  query: RelevanceQuery
): RelevanceVerdict {
  const text = candidateText(candidate, query);
  const lowerText = text.normalize("NFKC").toLocaleLowerCase("en-US");

  // 排除域名：用户明确不要的站，命中即剔。
  const domain = domainOf(candidate.officialWebsite || candidate.website);
  if (domain && (query.exclusionDomains || []).some((item) => {
    const excluded = domainOf(item) || String(item || "").trim().toLocaleLowerCase("en-US");
    return excluded && (domain === excluded || domain.endsWith(`.${excluded}`));
  })) {
    return { relevant: false, reason: `命中排除域名：${domain}` };
  }

  // 排除关键词：命中即剔（整词/短语包含，中文按子串）。
  for (const phrase of [...splitTerms(query.excludeKeywords), ...splitTerms(query.exclusions)]) {
    const needle = phrase.normalize("NFKC").trim().toLocaleLowerCase("en-US");
    if (needle && lowerText.includes(needle)) {
      return { relevant: false, reason: `命中排除关键词「${phrase}」` };
    }
  }

  const terms = relevanceTerms(query);
  if (!terms.length) return { relevant: true };

  // 精确标识搜索（LEI/CIK/注册号/型号）：记录 ID 命中即相关。
  const recordId = (candidate.providerRecordId || "").toLocaleLowerCase("en-US");
  if (recordId && terms.some((term) => term.length >= 6 && recordId.includes(term))) {
    return { relevant: true };
  }

  const tokens = textTokens(text);
  const matched = terms.some((term) => {
    if (/[\u3400-\u9fff]/u.test(term)) return lowerText.includes(term);
    if (tokens.has(term) || tokens.has(stemToken(term))) return true;
    // 复合词/域名拼接：pumpworld、northstar-lighting 里的 lighting。
    return [...tokens].some((token) => token.length > term.length && token.includes(term));
  });
  if (matched) return { relevant: true };

  // 跨语言无法判断：中文词 vs 无中文文本、英文词 vs 纯中文文本时不误杀。
  const termsAreCjk = terms.every((term) => /[\u3400-\u9fff]/u.test(term));
  const textHasCjk = /[\u3400-\u9fff]/u.test(text);
  if (termsAreCjk && !textHasCjk) return { relevant: true };
  if (!termsAreCjk && textHasCjk && !/[a-z]/iu.test(text)) return { relevant: true };

  const hint = NON_COMPANY_HINTS.find((item) => lowerText.includes(item));
  return {
    relevant: false,
    reason: hint
      ? `疑似非企业实体（${hint}…），且与产品/行业词无交集`
      : `与产品/行业词（${terms.slice(0, 6).join("、")}）无交集`
  };
}

export function filterIrrelevant<T extends RelevanceCandidate>(
  items: T[],
  query: RelevanceQuery
): { opportunities: T[]; skipped: Array<{ company: string; reason: string }> } {
  const opportunities: T[] = [];
  const skipped: Array<{ company: string; reason: string }> = [];
  for (const item of items) {
    const verdict = judgeRelevance(item, query);
    if (verdict.relevant) {
      opportunities.push(item);
    } else {
      skipped.push({
        company: item.company || "未命名候选",
        reason: `相关性过滤：${verdict.reason}`
      });
    }
  }
  return { opportunities, skipped };
}
