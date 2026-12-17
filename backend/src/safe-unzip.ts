/**
 * 安全解压辅助函数 - 防止解压炸弹攻击
 *
 * P2-17 FIX (2026-12-06): fflate.unzipSync 无解压后大小上限，
 * 攻击者上传高度压缩的 zip（几 MB 压出数 GB），服务端在内存中全量解压，
 * 导致内存耗尽、服务不可用。
 *
 * 2026-12-17 复核补强：旧实现是「先全量解压、后查大小」——查到超限时
 * 内存已经被炸弹占满，检查形同虚设。现改三道闸，任一触发即拒绝，
 * 且内存占用始终被上限封顶：
 *  1. 解压前扫中央目录（central directory）声明的展开大小与条目数，
 *     诚实标注的炸弹在 inflate 之前就被拒，不耗 CPU 不占内存；
 *  2. 流式解压（fflate Unzip）逐块累计，单文件/总大小一超限立即
 *     terminate 该条目并丢弃已收数据——中央目录撒谎（声明小、实际
 *     展开大）也封得住，内存最多到上限为止；
 *  3. 条目数上限，防海量小文件条目把内存/CPU 耗在条目处理上。
 * 单文件上限 64 MB，总计上限 256 MB，条目上限 10000。
 */

import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

export const SAFE_UNZIP_MAX_FILE_SIZE = 64 * 1024 * 1024; // 单文件 64 MB
export const SAFE_UNZIP_MAX_TOTAL_SIZE = 256 * 1024 * 1024; // 总计 256 MB
export const SAFE_UNZIP_MAX_COMPRESSED_SIZE = 32 * 1024 * 1024; // 压缩包本身 32 MB
export const SAFE_UNZIP_MAX_ENTRIES = 10_000; // 条目数上限

export class SafeUnzipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafeUnzipError";
  }
}

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/**
 * 第一道闸：只读中央目录声明值，不解压。
 * 解析不了（无 EOCD/结构异常）就返回，让流式解压去报错，不在这里误杀。
 * ZIP64 哨兵值（0xFFFFFFFF）一律按超限拒绝：本系统上限 256 MB，
 * 真需要 ZIP64 的包必然超限。
 */
function precheckCentralDirectory(
  data: Uint8Array,
  limits: { maxFileSize: number; maxTotalSize: number; maxEntries: number }
): number | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // EOCD 在文件尾，注释最长 65535 字节，从尾部往前找签名 0x06054b50
  const minPos = Math.max(0, data.length - 22 - 65_535);
  let eocd = -1;
  for (let pos = data.length - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocd = pos;
      break;
    }
  }
  if (eocd < 0) return null;
  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new SafeUnzipError("压缩包过大：ZIP64 规模超过系统解压上限，可能是解压炸弹");
  }
  if (entryCount > limits.maxEntries) {
    throw new SafeUnzipError(
      `压缩包条目过多：${entryCount} 个，超过上限 ${limits.maxEntries} 个`
    );
  }
  if (cdOffset + cdSize > data.length) return null; // 结构对不上，交给流式解压报错
  let pos = cdOffset;
  let declaredTotal = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (pos + 46 > data.length || view.getUint32(pos, true) !== 0x02014b50) return null;
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    if (uncompressedSize === 0xffffffff) {
      throw new SafeUnzipError("压缩包过大：单个文件为 ZIP64 规模，超过系统解压上限，可能是解压炸弹");
    }
    if (uncompressedSize > limits.maxFileSize) {
      throw new SafeUnzipError(
        `解压后单个文件过大：声明展开 ${mb(uncompressedSize)} MB，超过上限 ${mb(limits.maxFileSize)} MB`
      );
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > limits.maxTotalSize) {
      throw new SafeUnzipError(
        `解压后总大小过大：声明展开已超过 ${mb(limits.maxTotalSize)} MB 上限，可能是解压炸弹`
      );
    }
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entryCount;
}

/**
 * 安全解压：压缩包大小、中央目录声明、流式累计三道闸，
 * 展开大小超限在占满内存之前就被拒绝。
 *
 * @param data 压缩包数据
 * @param options 可选的大小上限
 * @returns 解压后的文件映射
 * @throws SafeUnzipError 如果超过大小上限或解压失败
 */
export function safeUnzipSync(
  data: Uint8Array,
  options: {
    maxFileSize?: number;
    maxTotalSize?: number;
    maxCompressedSize?: number;
    maxEntries?: number;
  } = {}
): Record<string, Uint8Array> {
  const maxFileSize = options.maxFileSize ?? SAFE_UNZIP_MAX_FILE_SIZE;
  const maxTotalSize = options.maxTotalSize ?? SAFE_UNZIP_MAX_TOTAL_SIZE;
  const maxCompressedSize = options.maxCompressedSize ?? SAFE_UNZIP_MAX_COMPRESSED_SIZE;
  const maxEntries = options.maxEntries ?? SAFE_UNZIP_MAX_ENTRIES;

  if (data.length > maxCompressedSize) {
    throw new SafeUnzipError(
      `压缩包过大：${mb(data.length)} MB，超过上限 ${mb(maxCompressedSize)} MB`
    );
  }

  const declaredEntries = precheckCentralDirectory(data, { maxFileSize, maxTotalSize, maxEntries });

  // 第二、三道闸：流式解压逐块累计。超限时记录失败、terminate 条目、
  // 丢弃数据，push 返回后统一抛错（回调里直接 throw 会被 fflate 吞成
  // 内部 TypeError，拿不到原错误）。
  const files: Record<string, Uint8Array> = {};
  let entryCount = 0;
  let completedCount = 0;
  let totalSize = 0;
  let failure: SafeUnzipError | null = null;

  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (file) => {
    entryCount += 1;
    if (failure) return;
    if (entryCount > maxEntries) {
      failure = new SafeUnzipError(`压缩包条目过多：超过上限 ${maxEntries} 个`);
      file.terminate();
      return;
    }
    if (file.originalSize !== undefined && file.originalSize > maxFileSize) {
      failure = new SafeUnzipError(
        `解压后单个文件过大：${file.name} 为 ${mb(file.originalSize)} MB，超过上限 ${mb(maxFileSize)} MB`
      );
      file.terminate();
      return;
    }
    const chunks: Uint8Array[] = [];
    let fileSize = 0;
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) {
        failure = new SafeUnzipError(`解压失败：${error.message}`);
        return;
      }
      fileSize += chunk.length;
      totalSize += chunk.length;
      if (fileSize > maxFileSize) {
        failure = new SafeUnzipError(
          `解压后单个文件过大：${file.name} 超过上限 ${mb(maxFileSize)} MB，可能是解压炸弹`
        );
        chunks.length = 0;
        file.terminate();
        return;
      }
      if (totalSize > maxTotalSize) {
        failure = new SafeUnzipError(
          `解压后总大小过大：已超过 ${mb(maxTotalSize)} MB 上限，可能是解压炸弹`
        );
        chunks.length = 0;
        file.terminate();
        return;
      }
      if (chunk.length) chunks.push(chunk);
      if (final) {
        completedCount += 1;
        if (chunks.length === 1) {
          files[file.name] = chunks[0]!;
        } else {
          const merged = new Uint8Array(fileSize);
          let offset = 0;
          for (const part of chunks) {
            merged.set(part, offset);
            offset += part.length;
          }
          files[file.name] = merged;
        }
      }
    };
    try {
      file.start();
    } catch (error) {
      failure ??= new SafeUnzipError(
        `解压失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  try {
    unzip.push(data, true);
  } catch (error) {
    if (failure) throw failure;
    throw new SafeUnzipError(`解压失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (failure) throw failure;
  // 流式解压对坏包/截断包是静默少给文件，不像 unzipSync 直接抛错；
  // 这里补完整性校验，避免调用方把残缺内容当成功。
  if (entryCount === 0 && declaredEntries !== 0) {
    throw new SafeUnzipError("解压失败：不是有效的压缩包");
  }
  if (completedCount < entryCount) {
    throw new SafeUnzipError("解压失败：压缩包不完整或已损坏");
  }
  return files;
}
