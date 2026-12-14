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
  skipped: SkippedCandidate[];
}

/**
 * 落库前国家过滤：目标明确、候选国家明确且不在目标内 → 剔除并计 skipped。
 * 候选国家未知不剔除；目标为空/全球/不限，或目标全部认不出时不限制
 * （认不出的目标不能拿来误杀，如用户填了城市名）。
 */
export function filterCountryMismatched<T extends { company: string; country?: string; source?: string }>(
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
  const skipped: SkippedCandidate[] = [];
  for (const item of items) {
    const country = normalizeCountryCode(item.country || "");
    if (country && /^[A-Z]{2}$/u.test(country) && !targets.has(country)) {
      skipped.push({
        company: item.company || "未命名候选",
        reason: `国家不符：候选在「${item.country}」，目标市场是「${targetParts.join("、")}」`,
        source: item.source,
        category: "country"
      });
      continue;
    }
    opportunities.push(item);
  }
  return { opportunities, skipped };
}

// ---------------------------------------------------------------------------
// 相关性过滤 + 分源过滤原因
// ---------------------------------------------------------------------------
//
// 2026-12-14 复查残留（搜德国越野车改装件经销商，混入 Taiwan 贸协 /
// Instagram / Scribd）真因审计：
// 1. 跨语言一刀切放行：中文产品词 vs 英文候选文本（或英文词 vs 纯中文
//    文本）此前直接判相关，等于中文搜客时相关性过滤整体失效，任何源
//    返回的无关项都漏放。现改为中英德等常用贸易词表扩展后再判断；
//    词表覆盖不到的语言（日/韩/俄/阿等脚本）仍放行不误杀。
// 2. 平台/文档站/贸促机构没有共享拦截：网页源黑名单缺 instagram/scribd
//    等，AI/Lfind/CLI/正式管道/Google Places 更是完全没查，平台页被
//    当公司入池。现 judgeRelevance 对所有路径统一拦截（用户明确搜该
//    平台本身时除外）。
// 3. 查询回声只认整串相等：Google Places 用「、」拼行业词回填 business
//    就绕过，AI 把查询词复述成 business/description 也假相关。现按
//    词级子集判断回声（business/description/evidence 分别查）。
// 4. 只填目标描述（goal）不填产品词时 terms 为空、全部放行。现从
//    goal 抽词（去掉国家/客户类型/动词）参与判断。
// 5. 单个弱词命中即相关：road/vehicle/auto 这类泛词让无关实体蹭过。
//    现要求强词命中、或至少两个弱词、或查询本身全是弱词。

export type SkipCategory =
  | "country"
  | "relevance"
  | "excluded"
  | "deduplicated"
  | "existing"
  | "truncated"
  | "invalid"
  | "no_contact";

export interface SkippedCandidate {
  company: string;
  reason: string;
  /** 候选来自哪个数据源（分源原因归属） */
  source?: string;
  category?: SkipCategory;
}

/** 单个数据源一次搜索的分源账：count 原始 = 入池 + 各类剔除（可对账）。 */
export interface SourceFilterStats {
  id: string;
  name: string;
  /** 原始返回数 */
  count: number;
  /** 最终入池数（按主来源归属；多源合并的候选只记主来源，其余源记去重） */
  retainedCount: number;
  deduplicatedCount: number;
  countryFilteredCount: number;
  relevanceFilteredCount: number;
  existingFilteredCount: number;
  truncatedCount: number;
  invalidCount: number;
  /** 被剔示例（每源最多保留 8 条，带原因） */
  skippedReasons: Array<{ company: string; reason: string; category: SkipCategory }>;
  status?: string;
  error?: string;
  errorCode?: string;
  retryable?: boolean;
  retryAfterAt?: string | null;
  nextCursor?: string | null;
  usage?: string;
}

export function emptySourceFilterStats(id: string, name: string, count = 0): SourceFilterStats {
  return {
    id,
    name,
    count,
    retainedCount: 0,
    deduplicatedCount: 0,
    countryFilteredCount: 0,
    relevanceFilteredCount: 0,
    existingFilteredCount: 0,
    truncatedCount: 0,
    invalidCount: 0,
    skippedReasons: []
  };
}

const SKIP_COUNT_FIELD: Record<SkipCategory, keyof SourceFilterStats | null> = {
  country: "countryFilteredCount",
  relevance: "relevanceFilteredCount",
  excluded: "relevanceFilteredCount",
  deduplicated: "deduplicatedCount",
  existing: "existingFilteredCount",
  truncated: "truncatedCount",
  invalid: "invalidCount",
  no_contact: "invalidCount"
};

/** 把一条剔除记到对应数据源的分源账上（计数 + 原因示例）。 */
export function recordSourceSkip(
  statsById: Map<string, SourceFilterStats>,
  source: string | undefined,
  category: SkipCategory,
  company: string,
  reason: string
) {
  if (!source) return;
  const stat = statsById.get(source);
  if (!stat) return;
  const field = SKIP_COUNT_FIELD[category];
  if (field) (stat[field] as number) += 1;
  if (stat.skippedReasons.length < 8) {
    stat.skippedReasons.push({ company: company || "未命名候选", reason, category });
  }
}

export interface RelevanceQuery {
  /** 产品关键词（字符串或数组，逗号分隔均可） */
  productKeywords?: string | string[];
  /** 行业词 */
  industry?: string | string[];
  industries?: string | string[];
  /** 同义词（正式任务 resolvedQuery.synonyms） */
  synonyms?: string | string[];
  /** 目标描述：没填产品词时从这里抽词判断，不再全部放行 */
  goal?: string;
  /** 客户类型：判断政府/协会类实体是否正是要找的 */
  customerTypes?: string | string[];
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
  source?: string;
}

const RELEVANCE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "in", "on", "at", "of", "to", "ai", "products", "product", "supplier",
  "suppliers", "company", "companies", "distributor", "distributors",
  "dealer", "dealers", "importer", "importers", "buyer", "buyers",
  "manufacturer", "manufacturers", "wholesale", "wholesaler", "global",
  "international", "solutions", "solution", "services", "service",
  "industry", "industrial", "commercial", "business", "trade", "trading",
  "group", "holdings", "limited", "ltd", "inc", "corp", "llc", "gmbh",
  "find", "finding", "search", "target", "customer", "customers",
  "looking", "need", "want", "best", "top", "list", "near", "local",
  "reseller", "retailer", "stockist", "vendor", "partner", "partners",
  "agent", "agents", "representative", "channel", "market", "markets",
  "händler", "handler", "vertrieb", "lieferant", "einkauf",
  "采购", "采购商", "公司", "客户", "获客", "进口商", "经销商", "代理商",
  "供应商", "制造商", "产品", "目标", "搜索", "寻找", "行业", "贸易",
  "找", "寻找", "需要", "想要", "批发商", "零售商", "商家", "厂家",
  "工厂", "企业", "市场", "地区", "国家", "海外", "国外"
]);

// 国家名不是产品相关性证据：候选文本里有 Germany 不能证明它卖越野件。
const COUNTRY_STOP_WORDS = new Set(
  Object.keys(COUNTRY_ALIASES).filter((key) => key.length >= 3)
);

function splitTerms(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .flatMap((item) => String(item || "").split(/[,，、/;；|]/u))
    .map((item) => item.trim())
    .filter(Boolean);
}

function isCjkTerm(term: string) {
  return /[\u3400-\u9fff]/u.test(term);
}

/**
 * 跨语言同义词组（中/英/德为主，少量西/法）：中文搜客能判断英文/德文
 * 候选，英文搜客能判断中文候选，不再一刀切放行。只收外贸常见产品词；
 * 覆盖不到的词仍走「无法判断不误杀」。
 */
const SYNONYM_GROUPS: string[][] = [
  ["越野", "offroad", "off-road", "geländewagen", "gelaendewagen", "4x4", "allrad"],
  ["改装", "改装件", "tuning", "umbau", "modification"],
  ["配件", "accessories", "accessory", "parts", "zubehör", "zubehoer", "ersatzteile", "accesorios"],
  ["汽车", "车辆", "auto", "automotive", "vehicle", "car", "kfz", "fahrzeug", "automóvil"],
  ["零部件", "parts", "ersatzteile", "autoteile", "repuestos"],
  ["轮胎", "tire", "tyre", "reifen", "neumáticos"],
  ["轮毂", "wheel", "felge", "felgen"],
  ["悬挂", "减震", "suspension", "stoßdämpfer", "fahrwerk"],
  ["保险杠", "bumper", "stoßstange"],
  ["绞盘", "winch", "seilwinde"],
  ["车灯", "照明", "lighting", "lamp", "leuchte", "beleuchtung"],
  ["灯具", "灯饰", "light", "lights", "led"],
  ["泵", "水泵", "pump", "pumpe", "bomba"],
  ["阀门", "valve", "ventil", "válvula"],
  ["管道", "管件", "pipe", "pipeline", "rohr"],
  ["轴承", "bearing", "kugellager", "wälzlager"],
  ["电机", "马达", "motor", "engine"],
  ["电缆", "电线", "cable", "kabel"],
  ["传感器", "sensor", "sensoren"],
  ["仪器", "仪表", "instrument", "meter", "messgerät"],
  ["机械", "设备", "machinery", "machine", "maschinen", "equipment"],
  ["太阳能", "光伏", "solar", "photovoltaic", "photovoltaik"],
  ["电池", "battery", "batterie", "akku", "batería"],
  ["电子", "electronics", "electronic", "elektronik"],
  ["电器", "appliance", "appliances", "hausgeräte"],
  ["家具", "furniture", "möbel"],
  ["纺织", "面料", "textile", "fabric", "textil", "stoff"],
  ["服装", "garment", "clothing", "apparel", "bekleidung"],
  ["鞋", "shoes", "footwear", "schuhe"],
  ["玩具", "toy", "toys", "spielzeug"],
  ["包装", "packaging", "verpackung"],
  ["塑料", "plastic", "kunststoff"],
  ["钢铁", "钢材", "steel", "stahl"],
  ["铝", "aluminium", "aluminum"],
  ["化工", "化学", "chemical", "chemie"],
  ["医疗", "medical", "medizin", "medizintechnik"],
  ["食品", "food", "lebensmittel"],
  ["农业", "农机", "agriculture", "agricultural", "landwirtschaft"],
  ["建筑", "建材", "construction", "building", "bau"],
  ["五金", "工具", "hardware", "tools", "werkzeug"],
  ["水处理", "water treatment", "wasseraufbereitung"],
  ["空调", "制冷", "air conditioning", "hvac", "klima", "kühlung"],
  ["家具用品", "家居", "home", "household", "haushalt"],
  ["户外", "outdoor", "camping"],
  ["运动", "sports", "sport"],
  ["美容", "化妆品", "beauty", "cosmetics", "kosmetik"],
  ["珠宝", "首饰", "jewelry", "jewellery", "schmuck"],
  ["手表", "watch", "watches", "uhren"],
  ["眼镜", "eyewear", "glasses", "brillen"],
  ["箱包", "bag", "bags", "luggage", "taschen"],
  ["宠物", "pet", "pets", "haustier"],
  ["婴儿", "母婴", "baby", "infant"],
  ["办公", "office", "büro"],
  ["安防", "监控", "security", "surveillance", "sicherheit"],
  ["消防", "fire", "feuerwehr", "brandschutz"],
  ["船舶", "marine", "ship", "schiff"],
  ["航空", "aviation", "aerospace", "luftfahrt"],
  ["铁路", "railway", "rail", "bahn"],
  ["新能源", "充电", "charging", "charger", "ladegerät", "wallbox"],
  ["储能", "energy storage", "energiespeicher"],
  ["半导体", "芯片", "semiconductor", "chip", "halbleiter"],
  ["机器人", "robot", "robotics", "roboter"],
  ["无人机", "drone", "drohne"],
  ["印刷", "printing", "druck"],
  ["造纸", "纸品", "paper", "papier"],
  ["木材", "木制品", "wood", "wooden", "holz"],
  ["玻璃", "glass", "glas"],
  ["陶瓷", "ceramic", "keramik"],
  ["皮革", "leather", "leder"],
  ["橡胶", "rubber", "gummi"],
  ["涂料", "油漆", "paint", "coating", "farbe", "lack"]
];

// 单独命中不足以证明相关的泛词：要么再命中一个，要么查询本身全是泛词。
const WEAK_TERMS = new Set([
  "vehicle", "vehicles", "auto", "automotive", "car", "cars", "road",
  "parts", "part", "accessories", "accessory", "equipment", "system",
  "systems", "technology", "technologies", "tools", "hardware",
  "supplies", "supply", "materials", "material", "components",
  "component", "devices", "device", "energy", "power", "water",
  "construction", "building", "home", "outdoor", "sports", "sport",
  "health", "food", "machine", "machinery", "light", "lights",
  "汽车", "车辆", "配件", "设备", "机械", "工具", "五金", "家居",
  "户外", "运动", "食品", "建筑", "建材", "电子", "电器"
]);

const ZH_DICTIONARY_WORDS = [
  ...new Set(SYNONYM_GROUPS.flatMap((group) => group.filter(isCjkTerm)))
].sort((a, b) => b.length - a.length);

function goalTerms(goal: string | undefined): string[] {
  const text = String(goal || "").normalize("NFKC").toLocaleLowerCase("en-US");
  if (!text.trim()) return [];
  const terms = new Set<string>();
  for (const token of text.match(/[a-z][a-z0-9-]*/gu) || []) {
    if (token.length < 3) continue;
    if (RELEVANCE_STOP_WORDS.has(token) || COUNTRY_STOP_WORDS.has(token)) continue;
    terms.add(token);
  }
  // 中文目标句：先认词典词，再把国家/客户类型/动词剥掉，剩余整块当词。
  for (const word of ZH_DICTIONARY_WORDS) {
    if (text.includes(word)) terms.add(word);
  }
  let rest = text.replace(/[a-z0-9\s,，、/;；|.-]+/gu, " ");
  for (const stop of [...RELEVANCE_STOP_WORDS, ...COUNTRY_STOP_WORDS]) {
    if (isCjkTerm(stop)) rest = rest.split(stop).join(" ");
  }
  for (const chunk of rest.split(/\s+/u)) {
    const cleaned = chunk.replace(/[^\u3400-\u9fff]/gu, "");
    if (cleaned.length >= 2 && cleaned.length <= 12) terms.add(cleaned);
  }
  return [...terms];
}

/** 把短语拆成有意义的词：英文词 >=3 字母，中文串 >=2 字；含 goal 抽词。 */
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
    // 连字符复合词整体保留（off-road -> 越野的同义词组靠整词命中，
    // 拆成 off/road 后既扩不了词、road 单独命中还是泛词）。
    for (const compound of normalized.match(/[a-z]+(?:-[a-z]+)+/gu) || []) {
      terms.add(compound);
    }
    for (const token of normalized.match(/[\p{L}\p{N}]+/gu) || []) {
      if (RELEVANCE_STOP_WORDS.has(token) || COUNTRY_STOP_WORDS.has(token)) continue;
      if (isCjkTerm(token)) {
        if (token.length >= 2) terms.add(token);
        // 中文复合词拆词典词：越野车改装件 -> 越野 + 改装件，
        // 候选写「越野改装配件」也能对上，不要求整串一模一样。
        for (const word of ZH_DICTIONARY_WORDS) {
          if (word !== token && token.includes(word)) terms.add(word);
        }
      } else if (token.length >= 3) {
        terms.add(token);
      }
    }
  }
  // 产品/行业词为空时才用 goal 抽词，避免目标句里的杂词稀释明确条件。
  if (!terms.size) {
    for (const term of goalTerms(query.goal)) terms.add(term);
  }
  return [...terms];
}

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 3 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

/** 基础词 + 跨语言同义词扩展（判断用；原因展示仍用基础词）。 */
function expandedTerms(baseTerms: string[]): string[] {
  const expanded = new Set(baseTerms);
  for (const term of baseTerms) {
    for (const group of SYNONYM_GROUPS) {
      const hit = group.some((mate) =>
        mate === term
        || stemToken(mate) === stemToken(term)
        || (isCjkTerm(mate) && isCjkTerm(term) && (term.includes(mate) || mate.includes(term)))
      );
      if (hit) for (const mate of group) expanded.add(mate);
    }
  }
  return [...expanded];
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

// 平台/文档站/目录站/贸促机构不是买家公司：任何来源返回都拦截。
// 用户明确搜该平台本身（如产品词含 instagram）时不拦对应平台。
const NON_COMPANY_DOMAINS = [
  "instagram.com", "facebook.com", "fb.com", "linkedin.com",
  "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be",
  "pinterest.com", "snapchat.com", "threads.net", "reddit.com",
  "quora.com", "scribd.com", "slideshare.net", "issuu.com",
  "slideserve.com", "vdocuments.net", "documen.site", "everand.com",
  "wikipedia.org", "wikidata.org", "zhihu.com", "weibo.com",
  "xiaohongshu.com", "baidu.com", "amazon.com", "alibaba.com",
  "aliexpress.com", "ebay.com", "etsy.com", "indeed.com",
  "glassdoor.com", "ziprecruiter.com", "crunchbase.com",
  "zoominfo.com", "dnb.com", "thomasnet.com", "europages.com",
  "europages.de", "kompass.com", "wlw.de", "firmenwissen.de",
  "taitra.org.tw", "taiwantrade.com", "jetro.go.jp", "kotra.or.kr",
  "trade.gov", "export.gov", "gtai.de", "businessfrance.fr",
  "austrade.gov.au", "ccpit.org"
];

const NON_COMPANY_NAME_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /^(instagram|scribd|facebook|linkedin|tiktok|youtube|pinterest|twitter|reddit|quora|slideshare|issuu|europages|kompass|thomasnet|crunchbase|zoominfo)\b/iu, label: "平台/目录站" },
  { pattern: /贸协|贸促会|外贸协会|贸易发展局|贸易促进|进出口商会|商会$/u, label: "贸促/商会机构" },
  { pattern: /\b(trade council|trade promotion|export promotion|chamber of commerce|trade development (board|council|agency))\b/iu, label: "贸促/商会机构" }
];

function nonCompanyVerdict(
  candidate: RelevanceCandidate,
  query: RelevanceQuery,
  baseTerms: string[]
): { reason: string } | null {
  const customerText = splitTerms(query.customerTypes).join(" ");
  const wantsAssociation = /协会|商会|贸协|association|chamber|trade promotion/iu.test(customerText);
  const domain = domainOf(candidate.officialWebsite || candidate.website);
  if (domain) {
    for (const blocked of NON_COMPANY_DOMAINS) {
      if (domain === blocked || domain.endsWith(`.${blocked}`)) {
        const platformToken = blocked.split(".")[0];
        if (baseTerms.some((term) => term === platformToken)) return null;
        if (wantsAssociation && /taitra|taiwantrade|jetro|kotra|trade\.gov|export\.gov|gtai|businessfrance|austrade|ccpit/u.test(blocked)) return null;
        return { reason: `平台/目录/贸促站点不是买家公司（${domain}）` };
      }
    }
  }
  const company = (candidate.company || "").trim();
  for (const { pattern, label } of NON_COMPANY_NAME_PATTERNS) {
    if (!pattern.test(company)) continue;
    if (label.includes("贸促") && wantsAssociation) return null;
    const platformToken = company.toLocaleLowerCase("en-US").match(/^[a-z]+/u)?.[0] || "";
    if (platformToken && baseTerms.some((term) => term === platformToken)) return null;
    return { reason: `${label}不是买家公司（${company}）` };
  }
  return null;
}

const GENERIC_PLACEHOLDER_WORDS = new Set([
  "待核实", "待维护", "待人工核实", "生成", "待业务员核实", "法人实体", "公开实体", "注册实体",
  "地图企业候选", "公开来源候选", "候选", "业务", "实体", "企业",
  "unknown", "candidate", "entity", "company"
]);

/**
 * 字段是不是查询回声/占位文本：有意义的词全部来自查询词、国家、
 * 客户类型泛词或占位词时，不算相关性证据。
 * 例：business="off-road accessories distributor"（AI 复述查询）、
 * business="汽车配件、改装"（Google Places 拿行业词回填）。
 */
function isEchoField(field: string, baseTerms: string[]): boolean {
  const text = field.trim().toLocaleLowerCase("en-US");
  if (!text) return true;
  const baseStems = new Set(baseTerms.flatMap((term) => [term, stemToken(term)]));
  const latinTokens = text.match(/[a-z][a-z0-9-]*/gu) || [];
  const meaningfulLatin = latinTokens.filter((token) =>
    !RELEVANCE_STOP_WORDS.has(token)
    && !COUNTRY_STOP_WORDS.has(token)
    && !GENERIC_PLACEHOLDER_WORDS.has(token)
  );
  let rest = text;
  for (const term of [...baseTerms].sort((a, b) => b.length - a.length)) {
    if (isCjkTerm(term)) rest = rest.split(term).join(" ");
  }
  for (const stop of [...RELEVANCE_STOP_WORDS, ...COUNTRY_STOP_WORDS, ...GENERIC_PLACEHOLDER_WORDS]) {
    if (isCjkTerm(stop)) rest = rest.split(stop).join(" ");
  }
  const restCjk = rest.replace(/[^\u3400-\u9fff]/gu, "");
  const latinIsEcho = meaningfulLatin.every((token) =>
    baseStems.has(token) || baseStems.has(stemToken(token))
  );
  // 字段里只要有查询之外的真实词（英文或中文），就不是回声。
  return latinIsEcho && restCjk.length === 0;
}

function candidateText(candidate: RelevanceCandidate, baseTerms: string[]): string {
  const keep = (field: string | undefined) => {
    const value = (field || "").trim();
    return value && !isEchoField(value, baseTerms) ? value : "";
  };
  return [
    candidate.company || "",
    keep(candidate.business),
    keep(candidate.description),
    keep(candidate.evidenceSummary),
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
  | { relevant: false; reason: string; category: SkipCategory };

export function judgeRelevance(
  candidate: RelevanceCandidate,
  query: RelevanceQuery
): RelevanceVerdict {
  const baseTerms = relevanceTerms(query);

  // 平台/贸促拦截对所有路径生效，哪怕没填产品词。
  const nonCompany = nonCompanyVerdict(candidate, query, baseTerms);
  if (nonCompany) {
    return { relevant: false, reason: nonCompany.reason, category: "relevance" };
  }

  const text = candidateText(candidate, baseTerms);
  const lowerText = text.normalize("NFKC").toLocaleLowerCase("en-US");

  // 排除域名：用户明确不要的站，命中即剔。
  const domain = domainOf(candidate.officialWebsite || candidate.website);
  if (domain && (query.exclusionDomains || []).some((item) => {
    const excluded = domainOf(item) || String(item || "").trim().toLocaleLowerCase("en-US");
    return excluded && (domain === excluded || domain.endsWith(`.${excluded}`));
  })) {
    return { relevant: false, reason: `命中排除域名：${domain}`, category: "excluded" };
  }

  // 排除关键词：命中即剔（整词/短语包含，中文按子串）。
  for (const phrase of [...splitTerms(query.excludeKeywords), ...splitTerms(query.exclusions)]) {
    const needle = phrase.normalize("NFKC").trim().toLocaleLowerCase("en-US");
    if (needle && lowerText.includes(needle)) {
      return { relevant: false, reason: `命中排除关键词「${phrase}」`, category: "excluded" };
    }
  }

  if (!baseTerms.length) return { relevant: true };

  // 精确标识搜索（LEI/CIK/注册号/型号）：记录 ID 命中即相关。
  const recordId = (candidate.providerRecordId || "").toLocaleLowerCase("en-US");
  if (recordId && baseTerms.some((term) => term.length >= 6 && recordId.includes(term))) {
    return { relevant: true };
  }

  const terms = expandedTerms(baseTerms);
  const tokens = textTokens(text);
  const matchedTerms = terms.filter((term) => {
    if (isCjkTerm(term)) return lowerText.includes(term);
    if (tokens.has(term) || tokens.has(stemToken(term))) return true;
    // 复合词/域名拼接：pumpworld、geländewagenzubehör 里的 zubehör。
    return [...tokens].some((token) => token.length > term.length && token.includes(term));
  });
  const strongMatched = matchedTerms.some((term) => !WEAK_TERMS.has(term));
  const allTermsWeak = terms.every((term) => WEAK_TERMS.has(term));
  if (strongMatched || matchedTerms.length >= 2 || (allTermsWeak && matchedTerms.length >= 1)) {
    // 无网址 + 标题无关拦截：网页搜索的文章标题（如「双路并行各显其能」）
    // 本身与产品词无交集、又没有官网域名佐证时，仅凭摘要/证据里蹭到
    // 查询词不能入池——摘要提到产品词不等于这家「公司」卖这个。
    // 例外：结构化 business 字段本身是非回声的真实业务描述且含强词
    // （注册库候选常无官网、公司名也不带产品词，靠业务字段证明）。
    // 但 business 与 description/evidenceSummary 是同一段文章摘要时
    // 不算证明——摘要蹭词不等于这家公司真做这行（web 搜索源曾把
    // snippet 填进 business，正是文章标题漏放的路径）。
    if (!domain) {
      const title = (candidate.company || "").normalize("NFKC").toLocaleLowerCase("en-US");
      const titleTokens = textTokens(title);
      const titleMatched = terms.some((term) =>
        isCjkTerm(term)
          ? title.includes(term)
          : titleTokens.has(term) || titleTokens.has(stemToken(term))
            || [...titleTokens].some((token) => token.length > term.length && token.includes(term))
      );
      const business = (candidate.business || "").trim();
      const normalizeField = (value: string | undefined) =>
        (value || "").trim().normalize("NFKC").toLocaleLowerCase("en-US");
      const businessIsSummaryCopy = Boolean(business) && [
        candidate.description,
        candidate.evidenceSummary
      ].some((field) => {
        const other = normalizeField(field);
        const own = normalizeField(business);
        return Boolean(other) && (other === own || other.startsWith(own) || own.startsWith(other));
      });
      const businessProves = Boolean(business)
        && !businessIsSummaryCopy
        && !isEchoField(business, baseTerms)
        && terms.some((term) => !WEAK_TERMS.has(term) && (
          isCjkTerm(term)
            ? business.normalize("NFKC").toLocaleLowerCase("en-US").includes(term)
            : textTokens(business).has(term) || textTokens(business).has(stemToken(term))
        ));
      const titleOtherScript = /[\u3040-\u30ff\uac00-\ud7af]/u.test(title)
        || (/[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/u.test(title)
          && !/[a-z\u3400-\u9fff]/iu.test(title));
      if (!titleMatched && !businessProves && !titleOtherScript) {
        return {
          relevant: false,
          reason: `无网址且标题「${candidate.company || "未命名"}」与产品/行业词（${baseTerms.slice(0, 6).join("、")}）无交集，摘要蹭词不算相关`,
          category: "relevance"
        };
      }
    }
    return { relevant: true };
  }

  // 词表覆盖不到的脚本（日/韩/俄/阿/泰等）无法判断，不误杀；
  // 中英德候选已能用扩展词表判断，不再整片放行。
  const hasKanaOrHangul = /[\u3040-\u30ff\uac00-\ud7af]/u.test(text);
  const hasOtherScript = /[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/u.test(text);
  const hasJudgedScript = /[a-z\u3400-\u9fff]/iu.test(text);
  // 日文含汉字但带假名，仍属无法判断；韩/俄/阿/泰同理。
  if (hasKanaOrHangul || (hasOtherScript && !hasJudgedScript)) return { relevant: true };
  const termsOtherScript = baseTerms.every((term) =>
    /[\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/u.test(term)
  );
  if (termsOtherScript) return { relevant: true };

  const hint = NON_COMPANY_HINTS.find((item) => lowerText.includes(item));
  return {
    relevant: false,
    reason: hint
      ? `疑似非企业实体（${hint}…），且与产品/行业词无交集`
      : matchedTerms.length
        ? `只命中泛词「${matchedTerms.join("、")}」，不足以证明与「${baseTerms.slice(0, 6).join("、")}」相关`
        : `与产品/行业词（${baseTerms.slice(0, 6).join("、")}）无交集`,
    category: "relevance"
  };
}

export function filterIrrelevant<T extends RelevanceCandidate>(
  items: T[],
  query: RelevanceQuery
): { opportunities: T[]; skipped: SkippedCandidate[] } {
  const opportunities: T[] = [];
  const skipped: SkippedCandidate[] = [];
  for (const item of items) {
    const verdict = judgeRelevance(item, query);
    if (verdict.relevant) {
      opportunities.push(item);
    } else {
      skipped.push({
        company: item.company || "未命名候选",
        reason: `相关性过滤：${verdict.reason}`,
        source: item.source,
        category: verdict.category
      });
    }
  }
  return { opportunities, skipped };
}
