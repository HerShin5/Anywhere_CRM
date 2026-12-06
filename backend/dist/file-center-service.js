/**
 * 文件中心服务 (File Center Service)
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #8：文件中心上线，沉淀数字资产
 *
 * 功能：
 * - 文件分类管理（合同、报价单、产品资料、客户文件等）
 * - 文件全文搜索（按名称、标签、关联客户）
 * - 文件与客户、商机、线索关联
 * - 文件版本管理（上传新版本保留历史）
 * - 文件统计看板（按分类、按团队、存储占用）
 *
 * 安全注意：
 * - 所有文件操作按 teamId 隔离
 * - 文件访问经 evaluateFileAccess 校验
 * - 分类/标签只能由本团队管理
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
export const FILE_CATEGORY_LABELS = {
    contract: "合同",
    quotation: "报价单",
    product: "产品资料",
    customer: "客户文件",
    invoice: "发票",
    shipping: "物流单据",
    certificate: "证书资质",
    other: "其他",
};
// ============================================================
// 内存存储（后续迁移到 MySQL）
// ============================================================
const categories = new Map();
const versions = new Map(); // fileId -> versions
const links = new Map(); // fileId -> links
// ============================================================
// 分类管理
// ============================================================
export const fileCategorySchema = z.object({
    name: z.string().trim().min(1).max(50),
    category: z.enum(["contract", "quotation", "product", "customer", "invoice", "shipping", "certificate", "other"]),
    description: z.string().max(200).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});
export function createFileCategory(input, user) {
    const now = new Date().toISOString();
    const cat = {
        id: randomUUID(),
        teamId: user.teamId,
        name: input.name,
        category: input.category,
        description: input.description,
        color: input.color,
        fileCount: 0,
        createdAt: now,
        updatedAt: now,
    };
    categories.set(cat.id, cat);
    return cat;
}
export function listFileCategories(teamId) {
    return [...categories.values()]
        .filter((c) => c.teamId === teamId)
        .sort((a, b) => a.name.localeCompare(b.name));
}
export function getFileCategory(id, teamId) {
    const cat = categories.get(id);
    if (!cat || cat.teamId !== teamId)
        return undefined;
    return cat;
}
export function deleteFileCategory(id, teamId) {
    const cat = categories.get(id);
    if (!cat || cat.teamId !== teamId)
        return false;
    return categories.delete(id);
}
// ============================================================
// 版本管理
// ============================================================
export function addFileVersion(fileId, input, user) {
    const list = versions.get(fileId) ?? [];
    const version = {
        id: randomUUID(),
        fileId,
        version: list.length + 1,
        storageKey: input.storageKey,
        size: input.size,
        uploadedBy: user.id,
        uploadedByName: user.name,
        comment: input.comment,
        createdAt: new Date().toISOString(),
    };
    list.push(version);
    versions.set(fileId, list);
    return version;
}
export function listFileVersions(fileId, teamId) {
    // teamId 校验由调用方在文件访问层完成
    void teamId;
    return [...(versions.get(fileId) ?? [])].sort((a, b) => b.version - a.version);
}
export function getLatestVersion(fileId) {
    const list = versions.get(fileId) ?? [];
    return list[list.length - 1];
}
// ============================================================
// 关联管理
// ============================================================
export const fileLinkSchema = z.object({
    fileId: z.string().uuid(),
    linkType: z.enum(["customer", "lead", "deal", "order"]),
    linkId: z.string().min(1).max(100),
    linkName: z.string().max(200).optional(),
});
export function linkFileToEntity(input, user) {
    const link = {
        id: randomUUID(),
        fileId: input.fileId,
        teamId: user.teamId,
        linkType: input.linkType,
        linkId: input.linkId,
        linkName: input.linkName,
        createdBy: user.id,
        createdAt: new Date().toISOString(),
    };
    const list = links.get(input.fileId) ?? [];
    // 去重：同一文件同一实体只关联一次
    if (!list.some((l) => l.linkType === input.linkType && l.linkId === input.linkId)) {
        list.push(link);
        links.set(input.fileId, list);
    }
    return link;
}
export function listFileLinks(fileId, teamId) {
    const list = links.get(fileId) ?? [];
    return list.filter((l) => l.teamId === teamId);
}
export function listEntityFiles(linkType, linkId, teamId) {
    const result = [];
    for (const list of links.values()) {
        for (const l of list) {
            if (l.linkType === linkType && l.linkId === linkId && l.teamId === teamId) {
                result.push(l);
            }
        }
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function unlinkFile(fileId, linkId, teamId) {
    const list = links.get(fileId);
    if (!list)
        return false;
    const idx = list.findIndex((l) => l.id === linkId && l.teamId === teamId);
    if (idx === -1)
        return false;
    list.splice(idx, 1);
    return true;
}
// ============================================================
// 统计
// ============================================================
export function computeFileCenterStats(files, teamId) {
    void teamId;
    const now = Date.now();
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    const byCategoryMap = new Map();
    const byVisibilityMap = new Map();
    let totalSize = 0;
    let recentUploads = 0;
    for (const f of files) {
        const cat = f.category || "other";
        const entry = byCategoryMap.get(cat) ?? { count: 0, size: 0 };
        entry.count += 1;
        entry.size += f.size ?? 0;
        byCategoryMap.set(cat, entry);
        const vis = f.visibility ?? "inherit";
        byVisibilityMap.set(vis, (byVisibilityMap.get(vis) ?? 0) + 1);
        totalSize += f.size ?? 0;
        if (f.createdAt && new Date(f.createdAt).getTime() > sevenDaysAgo) {
            recentUploads += 1;
        }
    }
    return {
        totalFiles: files.length,
        totalSize,
        byCategory: [...byCategoryMap.entries()].map(([category, v]) => ({
            category,
            label: FILE_CATEGORY_LABELS[category],
            count: v.count,
            size: v.size,
        })),
        byVisibility: [...byVisibilityMap.entries()].map(([visibility, count]) => ({ visibility, count })),
        recentUploads,
    };
}
