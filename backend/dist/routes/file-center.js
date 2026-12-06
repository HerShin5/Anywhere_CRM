/**
 * 文件中心 API 路由
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #8：文件中心上线，沉淀数字资产
 *
 * API：
 * - GET /api/file-center/categories - 分类列表
 * - POST /api/file-center/categories - 创建分类
 * - DELETE /api/file-center/categories/:id - 删除分类
 * - GET /api/file-center/files/:id/versions - 文件版本列表
 * - POST /api/file-center/files/:id/versions - 添加新版本
 * - GET /api/file-center/files/:id/links - 文件关联列表
 * - POST /api/file-center/files/:id/links - 关联到客户/商机
 * - DELETE /api/file-center/files/:id/links/:linkId - 取消关联
 * - GET /api/file-center/entities/:type/:id/files - 实体关联文件
 * - GET /api/file-center/stats - 文件统计
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离
 * - 文件访问经 evaluateFileAccess 校验（调用方）
 */
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import { fileCategorySchema, fileLinkSchema, createFileCategory, listFileCategories, deleteFileCategory, listFileVersions, addFileVersion, linkFileToEntity, listFileLinks, listEntityFiles, unlinkFile, computeFileCenterStats, FILE_CATEGORY_LABELS, } from "../file-center-service.js";
export function registerFileCenterRoutes(app) {
    // 分类列表
    app.get("/api/file-center/categories", requireAuth, asyncRoute(async (req, res) => {
        const list = listFileCategories(req.user.teamId);
        res.json({ ok: true, categories: list, labels: FILE_CATEGORY_LABELS });
    }));
    // 创建分类
    app.post("/api/file-center/categories", requireAuth, asyncRoute(async (req, res) => {
        const parsed = fileCategorySchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "分类无效", errors: parsed.error.issues });
            return;
        }
        const cat = createFileCategory(parsed.data, req.user);
        res.status(201).json({ ok: true, category: cat });
    }));
    // 删除分类
    app.delete("/api/file-center/categories/:id", requireAuth, asyncRoute(async (req, res) => {
        const ok = deleteFileCategory(req.params["id"], req.user.teamId);
        if (!ok) {
            res.status(404).json({ ok: false, message: "分类不存在" });
            return;
        }
        res.json({ ok: true });
    }));
    // 文件版本列表
    app.get("/api/file-center/files/:id/versions", requireAuth, asyncRoute(async (req, res) => {
        const list = listFileVersions(req.params["id"], req.user.teamId);
        res.json({ ok: true, versions: list });
    }));
    // 添加新版本
    app.post("/api/file-center/files/:id/versions", requireAuth, asyncRoute(async (req, res) => {
        const schema = z.object({
            storageKey: z.string().min(1).max(500),
            size: z.number().int().min(0).max(1024 * 1024 * 1024),
            comment: z.string().max(500).optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
            return;
        }
        const version = addFileVersion(req.params["id"], parsed.data, req.user);
        res.status(201).json({ ok: true, version });
    }));
    // 文件关联列表
    app.get("/api/file-center/files/:id/links", requireAuth, asyncRoute(async (req, res) => {
        const list = listFileLinks(req.params["id"], req.user.teamId);
        res.json({ ok: true, links: list });
    }));
    // 关联到客户/商机/线索/订单
    app.post("/api/file-center/files/:id/links", requireAuth, asyncRoute(async (req, res) => {
        const parsed = fileLinkSchema.safeParse({ ...req.body, fileId: req.params["id"] });
        if (!parsed.success) {
            res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
            return;
        }
        const link = linkFileToEntity(parsed.data, req.user);
        res.status(201).json({ ok: true, link });
    }));
    // 取消关联
    app.delete("/api/file-center/files/:id/links/:linkId", requireAuth, asyncRoute(async (req, res) => {
        const ok = unlinkFile(req.params["id"], req.params["linkId"], req.user.teamId);
        if (!ok) {
            res.status(404).json({ ok: false, message: "关联不存在" });
            return;
        }
        res.json({ ok: true });
    }));
    // 实体关联文件（如某客户的所有文件）
    app.get("/api/file-center/entities/:type/:id/files", requireAuth, asyncRoute(async (req, res) => {
        const type = req.params["type"];
        if (!["customer", "lead", "deal", "order"].includes(type)) {
            res.status(400).json({ ok: false, message: "实体类型无效" });
            return;
        }
        const list = listEntityFiles(type, req.params["id"], req.user.teamId);
        res.json({ ok: true, files: list });
    }));
    // 文件统计
    app.get("/api/file-center/stats", requireAuth, asyncRoute(async (req, res) => {
        const store = getStore();
        const teamId = req.user.teamId;
        // 从 store 的文件元数据计算（实际文件列表由 file-storage 提供）
        const files = store.files ?? [];
        const teamFiles = files.filter((f) => f.teamId === teamId);
        const stats = computeFileCenterStats(teamFiles, teamId);
        res.json({ ok: true, stats });
    }));
}
