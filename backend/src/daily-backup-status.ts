import { readFile } from "node:fs/promises";

export interface DailyBackupStatus {
  configured: boolean;
  completedAt: string | null;
  fileName: string | null;
  fileSize: number | null;
  retentionDays: number | null;
  schedule: string | null;
  error: string;
}

const EMPTY: DailyBackupStatus = {
  configured: false,
  completedAt: null,
  fileName: null,
  fileSize: null,
  retentionDays: null,
  schedule: null,
  error: ""
};

/**
 * 每日备份由服务器 cron 执行，备份本体留在仅 root 可读的目录里。
 * 后端只读一份元数据状态文件（完成时间/文件名/大小），不挂载备份本体，
 * 避免应用被攻破时连明文备份一起读走。
 */
export async function readDailyBackupStatus(
  filePath = process.env.DAILY_BACKUP_STATUS_FILE?.trim() || "",
  now = Date.now()
): Promise<DailyBackupStatus> {
  if (!filePath) return EMPTY;
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { ...EMPTY, configured: true };
    return { ...EMPTY, configured: true, error: "每日备份状态文件读不到" };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const completedAt = typeof parsed.completedAt === "string" ? parsed.completedAt : "";
    const completedMs = Date.parse(completedAt);
    const fileName = typeof parsed.fileName === "string" ? parsed.fileName : "";
    const fileSize = typeof parsed.fileSize === "number" ? parsed.fileSize : NaN;
    const retentionDays = typeof parsed.retentionDays === "number" ? parsed.retentionDays : NaN;
    if (
      !Number.isFinite(completedMs) ||
      completedMs > now + 5 * 60_000 ||
      !/^db-\d{8}-\d{6}\.sql\.gz$/u.test(fileName) ||
      !Number.isSafeInteger(fileSize) ||
      fileSize <= 0 ||
      !Number.isInteger(retentionDays) ||
      retentionDays < 1 ||
      retentionDays > 365
    ) {
      return { ...EMPTY, configured: true, error: "每日备份状态文件内容不完整" };
    }
    return {
      configured: true,
      completedAt: new Date(completedMs).toISOString(),
      fileName,
      fileSize,
      retentionDays,
      schedule: typeof parsed.schedule === "string" && parsed.schedule.length <= 80 ? parsed.schedule : null,
      error: ""
    };
  } catch {
    return { ...EMPTY, configured: true, error: "每日备份状态文件内容不完整" };
  }
}
