/**
 * 产品自动上架 API 路由
 *
 * 参考 Kevin 视频 #29：产品自动上架 SKILL
 */
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { generateProductListing, validateListing, LISTING_PLATFORMS, } from "../product-auto-listing.js";
const listingInputSchema = z.object({
    nameZh: z.string().trim().min(1, "中文产品名不能为空").max(200),
    nameEn: z.string().trim().min(1, "英文产品名不能为空").max(200),
    model: z.string().trim().max(100).default(""),
    category: z.string().trim().min(1, "产品类别不能为空").max(100),
    price: z.number().positive("价格必须大于 0"),
    currency: z.string().trim().min(1).max(10).default("USD"),
    descriptionZh: z.string().trim().max(5000).optional(),
    descriptionEn: z.string().trim().max(5000).optional(),
    tags: z.array(z.string().trim().max(50)).max(20).optional(),
    specifications: z.record(z.string(), z.string()).optional(),
});
export function registerProductListingRoutes(app) {
    // 获取支持的上架平台列表
    app.get("/api/product-listing/platforms", requireAuth, asyncRoute(async (req, res) => {
        res.json({ platforms: LISTING_PLATFORMS });
    }));
    // 生成产品上架信息（标题、描述、关键词）
    app.post("/api/product-listing/generate", requireAuth, asyncRoute(async (req, res) => {
        const parsed = listingInputSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                message: "参数校验失败",
                errors: parsed.error.issues.map((i) => i.message),
            });
            return;
        }
        const input = parsed.data;
        const validation = validateListing(input);
        if (!validation.valid) {
            res.status(400).json({ message: "验证失败", errors: validation.errors });
            return;
        }
        const listing = generateProductListing(input);
        res.json({
            success: true,
            listing,
            input: {
                nameZh: input.nameZh,
                nameEn: input.nameEn,
                model: input.model,
                category: input.category,
                price: input.price,
                currency: input.currency,
            },
        });
    }));
    // 批量生成多个产品的上架信息
    app.post("/api/product-listing/batch-generate", requireAuth, asyncRoute(async (req, res) => {
        const items = req.body?.items;
        if (!Array.isArray(items) || items.length === 0) {
            res.status(400).json({ message: "items 必须是非空数组" });
            return;
        }
        if (items.length > 50) {
            res.status(400).json({ message: "一次最多生成 50 个产品" });
            return;
        }
        const results = [];
        const errors = [];
        for (let i = 0; i < items.length; i++) {
            const parsed = listingInputSchema.safeParse(items[i]);
            if (!parsed.success) {
                errors.push({ index: i, errors: parsed.error.issues.map((e) => e.message) });
                continue;
            }
            const listing = generateProductListing(parsed.data);
            results.push({ index: i, listing });
        }
        res.json({ success: true, results, errors, total: items.length, succeeded: results.length });
    }));
}
