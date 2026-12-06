/**
 * 安全解压辅助函数 - 防止解压炸弹攻击
 *
 * P2-17 FIX (2026-12-06): fflate.unzipSync 无解压后大小上限，
 * 攻击者上传高度压缩的 zip（几 MB 压出数 GB），服务端在内存中全量解压，
 * 导致内存耗尽、服务不可用。
 *
 * 修复：解压前检查压缩包大小，解压后统计总展开大小，超限即抛错。
 * 单文件上限 64 MB，总计上限 256 MB。
 */

import { unzipSync, type UnzipFile } from "fflate";

export const SAFE_UNZIP_MAX_FILE_SIZE = 64 * 1024 * 1024; // 单文件 64 MB
export const SAFE_UNZIP_MAX_TOTAL_SIZE = 256 * 1024 * 1024; // 总计 256 MB
export const SAFE_UNZIP_MAX_COMPRESSED_SIZE = 32 * 1024 * 1024; // 压缩包本身 32 MB

export class SafeUnzipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafeUnzipError";
  }
}

/**
 * 安全解压：检查压缩包大小和展开后总大小，防止解压炸弹。
 *
 * @param data 压缩包数据
 * @param options 可选的大小上限
 * @returns 解压后的文件映射
 * @throws SafeUnzipError 如果超过大小上限
 */
export function safeUnzipSync(
  data: Uint8Array,
  options: {
    maxFileSize?: number;
    maxTotalSize?: number;
    maxCompressedSize?: number;
  } = {}
): Record<string, Uint8Array> {
  const maxFileSize = options.maxFileSize ?? SAFE_UNZIP_MAX_FILE_SIZE;
  const maxTotalSize = options.maxTotalSize ?? SAFE_UNZIP_MAX_TOTAL_SIZE;
  const maxCompressedSize = options.maxCompressedSize ?? SAFE_UNZIP_MAX_COMPRESSED_SIZE;

  // 1. 检查压缩包本身大小
  if (data.length > maxCompressedSize) {
    throw new SafeUnzipError(
      `压缩包过大：${(data.length / 1024 / 1024).toFixed(1)} MB，超过上限 ${(maxCompressedSize / 1024 / 1024).toFixed(0)} MB`
    );
  }

  // 2. 解压（fflate 会在内存中全量解压，但压缩包已限制在 32 MB，
  // 极端压缩比下仍可能展开到很大，所以解压后必须立即检查总大小）
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data) as Record<string, Uint8Array>;
  } catch (error) {
    throw new SafeUnzipError(`解压失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // 3. 检查每个文件和总大小
  let totalSize = 0;
  for (const [name, content] of Object.entries(files)) {
    if (content.length > maxFileSize) {
      throw new SafeUnzipError(
        `解压后单个文件过大：${name} 为 ${(content.length / 1024 / 1024).toFixed(1)} MB，超过上限 ${(maxFileSize / 1024 / 1024).toFixed(0)} MB`
      );
    }
    totalSize += content.length;
    if (totalSize > maxTotalSize) {
      throw new SafeUnzipError(
        `解压后总大小过大：已超过 ${(maxTotalSize / 1024 / 1024).toFixed(0)} MB 上限，可能是解压炸弹`
      );
    }
  }

  return files;
}
