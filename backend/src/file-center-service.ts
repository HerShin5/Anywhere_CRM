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
import type { SessionUser } from "./types.js";
import {
  deleteModuleRecord,
  persistModuleRecord,
  registerModuleStateLoader
} from "./module-state-persistence.js";

// ============================================================
// 类型定义
// ============================================================

export type FileCategory =
  | "contract"      // 合同
  | "quotation"     // 报价单
  | "product"       // 产品资料
  | "customer"      // 客户文件
  | "invoice"       // 发票
  | "shipping"      // 物流单据
  | "certificate"   // 证书资质
  | "other";        // 其他

export const FILE_CATEGORY_LABELS: Record<FileCategory, string> = {
  contract: "合同",
  quotation: "报价单",
  product: "产品资料",
  customer: "客户文件",
  invoice: "发票",
  shipping: "物流单据",
  certificate: "证书资质",
  other: "其他",
};

export interface FileCenterCategory {
  id: string;
  teamId: string;
  name: string;
  category: FileCategory;
  description?: string;
  color?: string;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FileVersion {
  id: string;
  fileId: string;
  version: number;
  /** 存储键 */
  storageKey: string;
  size: number;
  uploadedBy: string;
  uploadedByName?: string;
  comment?: string;
  createdAt: string;
}

export interface FileLink {
  id: string;
  fileId: string;
  teamId: string;
  /** 关联类型：customer | lead | deal | order */
  linkType: "customer" | "lead" | "deal" | "order";
  linkId: string;
  linkName?: string;
  createdBy: string;
  createdAt: string;
}

export interface FileCenterStats {
  totalFiles: number;
  /** 分类数：已定义分类（自定义分类表）与文件实际占用分类的并集。
   * 只数 byCategory 时，新加的空分类不进顶部计数（1214 复查残留：新增后仍显 0）。 */
  categoryCount: number;
  totalSize: number;
  byCategory: Array<{ category: FileCategory; label: string; count: number; size: number }>;
  byVisibility: Array<{ visibility: string; count: number }>;
  recentUploads: number; // 最近 7 天
}

// ============================================================
// 内存存储（后续迁移到 MySQL）
// ============================================================

const categories = new Map<string, FileCenterCategory>();
const versions = new Map<string, FileVersion[]>(); // fileId -> versions
const links = new Map<string, FileLink[]>(); // fileId -> links

// 止血第 1 件：分类/版本/关联 write-through 落库，重启按 fileId 重新分组灌回。
const FILE_CATEGORIES = "file_center_categories";
const FILE_VERSIONS = "file_center_versions";
const FILE_LINKS = "file_center_links";

registerModuleStateLoader("file-center", async (load) => {
  for (const record of await load(FILE_CATEGORIES)) {
    const cat = record.payload as unknown as FileCenterCategory;
    if (cat?.id) categories.set(cat.id, cat);
  }
  for (const record of await load(FILE_VERSIONS)) {
    const version = record.payload as unknown as FileVersion;
    if (!version?.id || !version.fileId) continue;
    const list = versions.get(version.fileId) ?? [];
    if (!list.some((item) => item.id === version.id)) list.push(version);
    list.sort((a, b) => a.version - b.version);
    versions.set(version.fileId, list);
  }
  for (const record of await load(FILE_LINKS)) {
    const link = record.payload as unknown as FileLink;
    if (!link?.id || !link.fileId) continue;
    const list = links.get(link.fileId) ?? [];
    if (!list.some((item) => item.id === link.id)) list.push(link);
    links.set(link.fileId, list);
  }
});

// ============================================================
// 分类管理
// ============================================================

export const fileCategorySchema = z.object({
  name: z.string().trim().min(1).max(50),
  category: z.enum(["contract", "quotation", "product", "customer", "invoice", "shipping", "certificate", "other"]),
  description: z.string().max(200).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

export function createFileCategory(
  input: z.infer<typeof fileCategorySchema>,
  user: SessionUser
): FileCenterCategory {
  const now = new Date().toISOString();
  const cat: FileCenterCategory = {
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
  persistModuleRecord(FILE_CATEGORIES, cat.id, cat.teamId,
    cat as unknown as Record<string, unknown>);
  return cat;
}

export function listFileCategories(teamId: string): FileCenterCategory[] {
  return [...categories.values()]
    .filter((c) => c.teamId === teamId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getFileCategory(id: string, teamId: string): FileCenterCategory | undefined {
  const cat = categories.get(id);
  if (!cat || cat.teamId !== teamId) return undefined;
  return cat;
}

export function deleteFileCategory(id: string, teamId: string): boolean {
  const cat = categories.get(id);
  if (!cat || cat.teamId !== teamId) return false;
  const deleted = categories.delete(id);
  if (deleted) deleteModuleRecord(FILE_CATEGORIES, id);
  return deleted;
}

// ============================================================
// 版本管理
// ============================================================

export function addFileVersion(
  fileId: string,
  input: { storageKey: string; size: number; comment?: string },
  user: SessionUser
): FileVersion {
  const list = versions.get(fileId) ?? [];
  const version: FileVersion = {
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
  persistModuleRecord(FILE_VERSIONS, version.id, user.teamId,
    version as unknown as Record<string, unknown>);
  return version;
}

export function listFileVersions(fileId: string, teamId: string): FileVersion[] {
  // teamId 校验由调用方在文件访问层完成
  void teamId;
  return [...(versions.get(fileId) ?? [])].sort((a, b) => b.version - a.version);
}

export function getLatestVersion(fileId: string): FileVersion | undefined {
  const list = versions.get(fileId) ?? [];
  return list[list.length - 1];
}

// ============================================================
// 关联管理
// ============================================================

/**
 * 文件真实 ID 是 file_<24位十六进制>（file-storage.ts createFileRecord），
 * 此前只认 uuid，建关联永远校验失败（审计批次B #8）。同时兼容历史 uuid 格式。
 */
export const fileIdSchema = z.string().regex(
  /^(?:file_[0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu,
  "fileId 格式无效"
);

export const fileLinkSchema = z.object({
  fileId: fileIdSchema,
  linkType: z.enum(["customer", "lead", "deal", "order"]),
  linkId: z.string().min(1).max(100),
  linkName: z.string().max(200).optional(),
});

export function linkFileToEntity(
  input: z.infer<typeof fileLinkSchema>,
  user: SessionUser
): FileLink {
  const link: FileLink = {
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
    persistModuleRecord(FILE_LINKS, link.id, link.teamId,
      link as unknown as Record<string, unknown>);
  }
  return link;
}

export function listFileLinks(fileId: string, teamId: string): FileLink[] {
  const list = links.get(fileId) ?? [];
  return list.filter((l) => l.teamId === teamId);
}

export function listEntityFiles(
  linkType: "customer" | "lead" | "deal" | "order",
  linkId: string,
  teamId: string
): FileLink[] {
  const result: FileLink[] = [];
  for (const list of links.values()) {
    for (const l of list) {
      if (l.linkType === linkType && l.linkId === linkId && l.teamId === teamId) {
        result.push(l);
      }
    }
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function unlinkFile(fileId: string, linkId: string, teamId: string): boolean {
  const list = links.get(fileId);
  if (!list) return false;
  const idx = list.findIndex((l) => l.id === linkId && l.teamId === teamId);
  if (idx === -1) return false;
  const [removed] = list.splice(idx, 1);
  if (removed) deleteModuleRecord(FILE_LINKS, removed.id);
  return true;
}

// ============================================================
// 统计
// ============================================================

export function computeFileCenterStats(
  files: Array<{ category?: string; visibility?: string; size?: number; createdAt?: string }>,
  teamId: string
): FileCenterStats {
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

  const byCategoryMap = new Map<FileCategory, { count: number; size: number }>();
  const byVisibilityMap = new Map<string, number>();
  let totalSize = 0;
  let recentUploads = 0;

  for (const f of files) {
    const cat = (f.category as FileCategory) || "other";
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

  const definedCategories = listFileCategories(teamId);
  const categoryKeys = new Set<string>([
    ...definedCategories.map((c) => `defined:${c.id}`),
    // 文件占用的分类类型若已有同类型自定义分类，不重复计数；没有才补一位。
    ...[...byCategoryMap.keys()]
      .filter((cat) => !definedCategories.some((c) => c.category === cat))
      .map((cat) => `file:${cat}`),
  ]);
  return {
    totalFiles: files.length,
    categoryCount: categoryKeys.size,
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
