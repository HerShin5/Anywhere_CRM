/**
 * 产品自动上架 SKILL
 *
 * 参考 Kevin 视频 #29：产品自动上架，把获客到发开发信做到一个界面
 *
 * 功能：
 * - 产品信息自动生成标题、描述、关键词
 * - 一键上架到多个平台（MIC、阿里巴巴、1688 等）
 * - 生成多语言版本（中文、英文）
 * - SEO 优化标题和描述
 */

export interface ProductListingInput {
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  price: number;
  currency: string;
  descriptionZh?: string;
  descriptionEn?: string;
  tags?: string[];
  specifications?: Record<string, string>;
}

export interface ProductListingOutput {
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  keywordsZh: string[];
  keywordsEn: string[];
  seoTitle: string;
  seoDescription: string;
}

export interface ListingPlatform {
  id: string;
  name: string;
  nameZh: string;
  supported: boolean;
  requiresAuth: boolean;
}

export const LISTING_PLATFORMS: ListingPlatform[] = [
  { id: "mic", name: "Made-in-China", nameZh: "中国制造网", supported: true, requiresAuth: true },
  { id: "alibaba", name: "Alibaba", nameZh: "阿里巴巴国际站", supported: true, requiresAuth: true },
  { id: "1688", name: "1688", nameZh: "阿里巴巴1688", supported: true, requiresAuth: true },
  { id: "globalsources", name: "Global Sources", nameZh: "环球资源", supported: false, requiresAuth: true },
  { id: "dhgate", name: "DHgate", nameZh: "敦煌网", supported: false, requiresAuth: true },
];

/**
 * 生成产品标题
 * 规则：品牌 + 型号 + 核心关键词 + 材质/特性
 */
export function generateProductTitle(input: ProductListingInput): { titleZh: string; titleEn: string } {
  const { nameZh, nameEn, model, category } = input;

  // 中文标题：型号 + 产品名 + 类别
  const titleZh = model ? `${model} ${nameZh} ${category}` : `${nameZh} ${category}`;

  // 英文标题：Product Name + Model + Category
  const titleEn = model ? `${nameEn} ${model} - ${category}` : `${nameEn} - ${category}`;

  return { titleZh, titleEn };
}

/**
 * 生成产品描述
 * 规则：产品介绍 + 规格参数 + 适用场景 + 优势卖点
 */
export function generateProductDescription(input: ProductListingInput): { descriptionZh: string; descriptionEn: string } {
  const { nameZh, nameEn, model, category, descriptionZh, descriptionEn, specifications } = input;

  let descZh = descriptionZh || `${nameZh}，型号 ${model}，适用于 ${category}。`;
  let descEn = descriptionEn || `${nameEn}, Model ${model}, suitable for ${category}.`;

  // 追加规格参数
  if (specifications && Object.keys(specifications).length > 0) {
    const specZh = Object.entries(specifications)
      .map(([key, value]) => `${key}：${value}`)
      .join('，');
    const specEn = Object.entries(specifications)
      .map(([key, value]) => `${key}: ${value}`)
      .join(', ');
    descZh += ` 规格参数：${specZh}。`;
    descEn += ` Specifications: ${specEn}.`;
  }

  // 追加卖点
  descZh += ' 厂家直供，品质保证，支持定制，欢迎询价。';
  descEn += ' Factory direct supply, quality guaranteed, customization supported, welcome to inquire.';

  return { descriptionZh: descZh, descriptionEn: descEn };
}

/**
 * 生成关键词
 * 规则：产品名 + 型号 + 类别 + 同义词 + 应用场景
 */
export function generateProductKeywords(input: ProductListingInput): { keywordsZh: string[]; keywordsEn: string[] } {
  const { nameZh, nameEn, model, category, tags } = input;

  const keywordsZh = new Set<string>();
  const keywordsEn = new Set<string>();

  // 基础关键词
  keywordsZh.add(nameZh);
  keywordsEn.add(nameEn);
  if (model) {
    keywordsZh.add(model);
    keywordsEn.add(model);
  }
  keywordsZh.add(category);
  keywordsEn.add(category);

  // 用户标签
  if (tags) {
    for (const tag of tags) {
      keywordsZh.add(tag);
      keywordsEn.add(tag);
    }
  }

  // 组合关键词
  if (model) {
    keywordsZh.add(`${nameZh} ${model}`);
    keywordsEn.add(`${nameEn} ${model}`);
  }
  keywordsZh.add(`${category}厂家`);
  keywordsZh.add(`${category}供应商`);
  keywordsZh.add(`${category}批发`);
  keywordsEn.add(`${category} manufacturer`);
  keywordsEn.add(`${category} supplier`);
  keywordsEn.add(`${category} wholesale`);

  return {
    keywordsZh: Array.from(keywordsZh).slice(0, 10),
    keywordsEn: Array.from(keywordsEn).slice(0, 10),
  };
}

/**
 * 生成 SEO 标题和描述
 */
export function generateSeoMeta(input: ProductListingInput): { seoTitle: string; seoDescription: string } {
  const { titleZh, titleEn } = generateProductTitle(input);
  const { descriptionZh } = generateProductDescription(input);

  // SEO 标题：不超过 60 字符
  const seoTitle = `${titleEn} | Factory Direct`.slice(0, 60);

  // SEO 描述：不超过 160 字符
  const seoDescription = descriptionZh.slice(0, 160);

  return { seoTitle, seoDescription };
}

/**
 * 一键生成完整上架信息
 */
export function generateProductListing(input: ProductListingInput): ProductListingOutput {
  const { titleZh, titleEn } = generateProductTitle(input);
  const { descriptionZh, descriptionEn } = generateProductDescription(input);
  const { keywordsZh, keywordsEn } = generateProductKeywords(input);
  const { seoTitle, seoDescription } = generateSeoMeta(input);

  return {
    titleZh,
    titleEn,
    descriptionZh,
    descriptionEn,
    keywordsZh,
    keywordsEn,
    seoTitle,
    seoDescription,
  };
}

/**
 * 验证上架信息完整性
 */
export function validateListing(input: ProductListingInput): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!input.nameZh?.trim()) errors.push('中文产品名不能为空');
  if (!input.nameEn?.trim()) errors.push('英文产品名不能为空');
  if (!input.category?.trim()) errors.push('产品类别不能为空');
  if (!input.price || input.price <= 0) errors.push('产品价格必须大于 0');
  if (!input.currency?.trim()) errors.push('货币单位不能为空');

  return { valid: errors.length === 0, errors };
}
