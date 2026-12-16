import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { createGzip } from "node:zlib";
import mysql, { type Pool } from "mysql2/promise";
import { MysqlDataImportError } from "./mysql-data-import.js";
import { schemaEnsureEnabled } from "./schema-ensure.js";
import { shanghaiWallDateTimeToIso } from "./local-date.js";

export type DatabaseBackupStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "expired";

export interface DatabaseMaintenanceEvent {
  id: string;
  at: string;
  level: "info" | "success" | "warning" | "error";
  stage: string;
  table: string;
  message: string;
}

export interface DatabaseBackupTableStat {
  status: "pending" | "running" | "completed" | "failed";
  rows: number;
  bytes: number;
}

export interface DatabaseBackupJob {
  id: string;
  actorId: string;
  status: DatabaseBackupStatus;
  phase: string;
  currentTable: string;
  totalTables: number;
  processedTables: number;
  estimatedRows: number;
  fileName: string;
  fileSize: number;
  fileSha256: string;
  /** true = 文件是 GPG 公钥加密的 .sql.gz.gpg；false = 明文 .sql.gz（未配置公钥）。 */
  encrypted: boolean;
  /** 加密所用公钥指纹；未加密为空串。 */
  encryptionRecipient: string;
  errorMessage: string;
  tableStats: Record<string, DatabaseBackupTableStat>;
  events: DatabaseMaintenanceEvent[];
  createdAt: string;
  completedAt: string;
}

const INTERNAL_TABLES = new Set([
  "anywhere_data_import_jobs",
  "anywhere_database_backup_jobs",
  "anywhere_schema_migrations"
]);
const activeBackups = new Map<string, { cancelled: boolean; child?: ChildProcess; gpgChild?: ChildProcess }>();

function booleanEnv(value: string | undefined, fallback = false) {
  if (value === undefined || value.trim() === "") return fallback;
  return /^(?:1|true|yes|on)$/iu.test(value.trim());
}

function integerEnv(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

export function mysqlLocalBackupConfig() {
  const enabled = booleanEnv(process.env.MYSQL_LOCAL_BACKUP_ENABLED, false);
  const directory = resolve(process.cwd(), process.env.MYSQL_LOCAL_BACKUP_DIR?.trim() || "../backups/database");
  const retentionDays = integerEnv(process.env.MYSQL_LOCAL_BACKUP_RETENTION_DAYS, 7, 0, 3650);
  return { enabled, directory, retentionDays };
}

export interface BackupGpgConfig {
  /** armored 公钥文本（来自 BACKUP_GPG_PUBLIC_KEY 或 BACKUP_GPG_PUBLIC_KEY_PATH 文件）。 */
  publicKeyArmored: string;
  source: "env" | "file";
  gpgBin: string;
}

/**
 * 备份加密配置（2026-12-11）。配置了公钥就必须加密成功才算备份成功（fail-closed，
 * 绝不静默退回明文）；没配置时行为与旧版一致（明文 .sql.gz），但 job 明示未加密。
 * BACKUP_GPG_PUBLIC_KEY_PATH 显式设为空串 = 主动关闭加密（覆盖镜像内默认公钥路径）。
 */
export async function backupGpgConfig(): Promise<BackupGpgConfig | null> {
  const gpgBin = process.env.BACKUP_GPG_BIN?.trim() || "gpg";
  const inline = process.env.BACKUP_GPG_PUBLIC_KEY?.trim();
  if (inline) {
    // env 里常把换行写成字面 \n，这里还原。
    return { publicKeyArmored: inline.replace(/\\n/gu, "\n"), source: "env", gpgBin };
  }
  const pathValue = process.env.BACKUP_GPG_PUBLIC_KEY_PATH;
  if (pathValue === undefined || pathValue.trim() === "") return null;
  const path = resolve(process.cwd(), pathValue.trim());
  let publicKeyArmored: string;
  try {
    publicKeyArmored = await readFile(path, "utf8");
  } catch {
    throw new Error(`备份加密公钥文件读不到：${path}（已配置 BACKUP_GPG_PUBLIC_KEY_PATH，拒绝生成明文备份）`);
  }
  if (!publicKeyArmored.includes("BEGIN PGP PUBLIC KEY BLOCK")) {
    throw new Error(`备份加密公钥文件不是 PGP 公钥：${path}（拒绝生成明文备份）`);
  }
  return { publicKeyArmored, source: "file", gpgBin };
}

function runGpgCapture(gpgBin: string, args: string[], input?: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(gpgBin, args, { env: env || process.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4_000); });
    child.once("error", (error) => rejectRun(new Error(`无法运行 gpg（${gpgBin}）：${error.message}。后端镜像需装 gnupg 包`)));
    child.once("close", (code) => {
      if (code === 0) resolveRun(stdout);
      else rejectRun(new Error(`gpg 执行失败（退出码 ${code ?? "-"}）：${stderr.trim() || "无错误输出"}`));
    });
    child.stdin.end(input ?? "");
  });
}

/** 从 armored 公钥解析主指纹，并确认带加密子钥；解析不了就抛错（fail-closed）。 */
export async function backupGpgRecipientFingerprint(config: BackupGpgConfig): Promise<string> {
  const listing = await runGpgCapture(config.gpgBin, ["--batch", "--with-colons", "--show-keys"], config.publicKeyArmored);
  let fingerprint = "";
  let hasEncryptionKey = false;
  for (const line of listing.split("\n")) {
    const fields = line.split(":");
    if (fields[0] === "fpr" && !fingerprint) fingerprint = fields[9] || "";
    // pub/sub 行第 12 字段是能力字母，含 e = 可加密。
    if ((fields[0] === "pub" || fields[0] === "sub") && (fields[11] || "").includes("e")) hasEncryptionKey = true;
  }
  if (!/^[0-9A-Fa-f]{40}$/u.test(fingerprint)) throw new Error("备份加密公钥解析不出指纹，拒绝生成明文备份");
  if (!hasEncryptionKey) throw new Error("备份加密公钥没有加密子钥（需要 cv25519/rsa 加密子钥），拒绝生成明文备份");
  return fingerprint.toUpperCase();
}

export interface BackupEncryptionSink {
  /** 把 gzip 流 pipe 进这里；明文只在内存管道里，不落盘。 */
  stdin: NodeJS.WritableStream;
  recipientFingerprint: string;
  /** 等加密文件写完；gpg 失败时 reject。 */
  done: Promise<void>;
  kill: () => void;
  cleanup: () => Promise<void>;
}

/**
 * 启动流式 GPG 加密：input(gzip) -> gpg --encrypt -> outputPath(.sql.gz.gpg.partial)。
 * 公钥导入一次性临时 GNUPGHOME（0700，用完删除），服务器上不保存任何私钥。
 */
export async function startBackupEncryption(
  config: BackupGpgConfig,
  outputPath: string,
  onChild?: (child: ChildProcess) => void
): Promise<BackupEncryptionSink> {
  const recipientFingerprint = await backupGpgRecipientFingerprint(config);
  const gnupgHome = await mkdtemp(join(tmpdir(), "crm-backup-gnupg-"));
  const env = { ...process.env, GNUPGHOME: gnupgHome };
  const cleanup = async () => { await rm(gnupgHome, { recursive: true, force: true }).catch(() => undefined); };
  try {
    await runGpgCapture(config.gpgBin, ["--batch", "--quiet", "--import"], config.publicKeyArmored, env);
  } catch (error) {
    await cleanup();
    throw error;
  }
  const child = spawn(config.gpgBin, [
    "--batch", "--yes", "--quiet", "--trust-model", "always",
    "--compress-algo", "none", "--encrypt", "--recipient", recipientFingerprint,
    "--output", outputPath
  ], { env, stdio: ["pipe", "ignore", "pipe"] });
  onChild?.(child);
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4_000); });
  const done = new Promise<void>((resolveDone, rejectDone) => {
    child.once("error", (error) => rejectDone(new Error(`无法运行 gpg（${config.gpgBin}）：${error.message}`)));
    child.once("close", (code, signal) => {
      if (code === 0) resolveDone();
      else rejectDone(new Error(`备份 GPG 加密失败（退出码 ${code ?? "-"}${signal ? `，信号 ${signal}` : ""}）：${stderr.trim() || "无错误输出"}`));
    });
  });
  // gpg 提前退出时 stdin 可能 EPIPE，错误由 done 统一报，这里吞掉避免崩进程。
  child.stdin.on("error", () => undefined);
  // 调用方可能先因取消等原因放弃 await done，避免 unhandled rejection。
  done.catch(() => undefined);
  return {
    stdin: child.stdin,
    recipientFingerprint,
    done,
    kill: () => { child.kill("SIGTERM"); },
    cleanup
  };
}

/** 函数级入口（测试与工具用）：把一个可读流加密写到 outputPath。 */
export async function encryptBackupStream(config: BackupGpgConfig, input: Readable, outputPath: string): Promise<string> {
  const sink = await startBackupEncryption(config, outputPath);
  try {
    input.pipe(sink.stdin);
    await sink.done;
    return sink.recipientFingerprint;
  } finally {
    await sink.cleanup();
  }
}

function databaseUrl() {
  const value = process.env.DATABASE_URL || process.env.MYSQL_URL;
  if (!value) throw new MysqlDataImportError(503, "当前服务未配置 MySQL 数据库");
  return value;
}

function connectionConfig() {
  const url = new URL(databaseUrl());
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ""));
  if (!database || !/^[A-Za-z0-9_$-]+$/u.test(database)) throw new Error("DATABASE_URL 缺少有效数据库名称");
  return {
    host: url.hostname || "127.0.0.1",
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database
  };
}

function createPool() {
  return mysql.createPool({ uri: databaseUrl(), connectionLimit: 2 });
}

/** force=true 供 backend-migrate（迁移账号）无条件建表；运行时受 CRM_SCHEMA_ENSURE 门控。 */
export async function ensureDatabaseBackupSchema(pool: Pool, force = false) {
  if (!force && !schemaEnsureEnabled()) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS anywhere_database_backup_jobs (
    id VARCHAR(64) PRIMARY KEY,
    actor_id VARCHAR(64) NOT NULL,
    backup_status VARCHAR(20) NOT NULL,
    phase VARCHAR(40) NOT NULL,
    current_table VARCHAR(128) NOT NULL DEFAULT '',
    total_tables INT UNSIGNED NOT NULL DEFAULT 0,
    processed_tables INT UNSIGNED NOT NULL DEFAULT 0,
    estimated_rows BIGINT UNSIGNED NOT NULL DEFAULT 0,
    file_name VARCHAR(255) NOT NULL DEFAULT '',
    file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
    file_sha256 CHAR(64) NOT NULL DEFAULT '',
    encrypted TINYINT(1) NOT NULL DEFAULT 0,
    encryption_recipient VARCHAR(128) NOT NULL DEFAULT '',
    error_message VARCHAR(1000) NOT NULL DEFAULT '',
    table_stats_json JSON NULL,
    events_json JSON NULL,
    created_at DATETIME(3) NOT NULL,
    completed_at DATETIME(3) NULL,
    INDEX idx_anywhere_backup_created(created_at),
    INDEX idx_anywhere_backup_status(backup_status)
  ) ENGINE=InnoDB`);
  // 老库补列（幂等）：加密状态必须落库，重启后 job 列表仍能明示加密/未加密。
  for (const [column, definition] of [
    ["encrypted", "TINYINT(1) NOT NULL DEFAULT 0"],
    ["encryption_recipient", "VARCHAR(128) NOT NULL DEFAULT ''"]
  ] as const) {
    const [rows] = await pool.query(
      "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='anywhere_database_backup_jobs' AND column_name=?",
      [column]
    );
    if (Number((rows as Array<{ n: number }>)[0]?.n || 0) === 0) {
      await pool.query(`ALTER TABLE anywhere_database_backup_jobs ADD COLUMN ${column} ${definition}`);
    }
  }
}

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    if (typeof value === "string") return JSON.parse(value) as T;
    if (value && typeof value === "object") return value as T;
  } catch {
    // Corrupt task metadata must not prevent listing other jobs.
  }
  return fallback;
}

function rowToJob(row: Record<string, unknown>): DatabaseBackupJob {
  return {
    id: String(row.id || ""),
    actorId: String(row.actor_id || ""),
    status: ["queued", "running", "completed", "failed", "cancelled", "expired"].includes(String(row.backup_status))
      ? String(row.backup_status) as DatabaseBackupStatus
      : "failed",
    phase: String(row.phase || ""),
    currentTable: String(row.current_table || ""),
    totalTables: Number(row.total_tables || 0),
    processedTables: Number(row.processed_tables || 0),
    estimatedRows: Number(row.estimated_rows || 0),
    fileName: String(row.file_name || ""),
    fileSize: Number(row.file_size || 0),
    fileSha256: String(row.file_sha256 || ""),
    encrypted: Number(row.encrypted || 0) === 1 || String(row.file_name || "").endsWith(".gpg"),
    encryptionRecipient: String(row.encryption_recipient || ""),
    errorMessage: String(row.error_message || ""),
    tableStats: parseJson(row.table_stats_json, {}),
    events: parseJson(row.events_json, []),
    // created_at/completed_at 由 MySQL NOW(3) 写上海墙钟，必须按墙钟换算，
    // 直接 toISOString 会多 8 小时（见 local-date.ts 说明）。
    createdAt: shanghaiWallDateTimeToIso(row.created_at as Date),
    completedAt: row.completed_at ? shanghaiWallDateTimeToIso(row.completed_at as Date) : ""
  };
}

async function getJobRow(pool: Pool, id: string) {
  await ensureDatabaseBackupSchema(pool);
  const [rows] = await pool.query("SELECT * FROM anywhere_database_backup_jobs WHERE id=? LIMIT 1", [id]);
  const row = (rows as Array<Record<string, unknown>>)[0];
  if (!row) throw new MysqlDataImportError(404, "数据库备份任务不存在");
  return row;
}

export async function getDatabaseBackupJob(id: string, actorId?: string) {
  const pool = createPool();
  try {
    const job = rowToJob(await getJobRow(pool, id));
    // P0-1 FIX (2026-12-06): Verify job belongs to requesting user.
    // Prevents tenant A admin from accessing tenant B's backup jobs.
    if (actorId && job.actorId !== actorId) {
      throw new MysqlDataImportError(403, "无权访问此备份任务");
    }
    return job;
  } finally {
    await pool.end();
  }
}

export async function listDatabaseBackupJobs(limit = 30, actorId?: string) {
  const pool = createPool();
  try {
    await ensureDatabaseBackupSchema(pool);
    // P0-1 FIX (2026-12-06): Filter by actorId to prevent listing other tenants' backups.
    const [rows] = actorId
      ? await pool.query(
          "SELECT * FROM anywhere_database_backup_jobs WHERE actor_id=? ORDER BY created_at DESC LIMIT ?",
          [actorId, Math.max(1, Math.min(100, limit))]
        )
      : await pool.query(
          "SELECT * FROM anywhere_database_backup_jobs ORDER BY created_at DESC LIMIT ?",
          [Math.max(1, Math.min(100, limit))]
        );
    return (rows as Array<Record<string, unknown>>).map(rowToJob);
  } finally {
    await pool.end();
  }
}

function maintenanceEvent(stage: string, message: string, input: Partial<DatabaseMaintenanceEvent> = {}): DatabaseMaintenanceEvent {
  return {
    id: `dbe_${randomUUID()}`,
    at: new Date().toISOString(),
    level: input.level || "info",
    stage,
    table: input.table || "",
    message
  };
}

async function updateJob(pool: Pool, id: string, patch: Partial<DatabaseBackupJob>, event?: DatabaseMaintenanceEvent) {
  const current = rowToJob(await getJobRow(pool, id));
  const events = event ? [...current.events, event].slice(-500) : current.events;
  const tableStats = patch.tableStats || current.tableStats;
  await pool.query(
    `UPDATE anywhere_database_backup_jobs SET
      backup_status=?, phase=?, current_table=?, total_tables=?, processed_tables=?, estimated_rows=?,
      file_name=?, file_size=?, file_sha256=?, encrypted=?, encryption_recipient=?, error_message=?, table_stats_json=?, events_json=?,
      completed_at=? WHERE id=?`,
    [
      patch.status || current.status,
      patch.phase ?? current.phase,
      patch.currentTable ?? current.currentTable,
      patch.totalTables ?? current.totalTables,
      patch.processedTables ?? current.processedTables,
      patch.estimatedRows ?? current.estimatedRows,
      patch.fileName ?? current.fileName,
      patch.fileSize ?? current.fileSize,
      patch.fileSha256 ?? current.fileSha256,
      (patch.encrypted ?? current.encrypted) ? 1 : 0,
      patch.encryptionRecipient ?? current.encryptionRecipient,
      patch.errorMessage ?? current.errorMessage,
      JSON.stringify(tableStats),
      JSON.stringify(events),
      patch.completedAt ? new Date(patch.completedAt) : current.completedAt ? new Date(current.completedAt) : null,
      id
    ]
  );
}

async function dumpBinary() {
  const configured = process.env.MYSQLDUMP_BIN?.trim();
  const candidates = [configured, "/www/server/mysql/bin/mysqldump", "/usr/bin/mysqldump", "/usr/bin/mariadb-dump", "/opt/homebrew/bin/mysqldump"]
    .filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Continue with the next known installation path.
    }
  }
  return configured || "mysqldump";
}

async function writeStream(stream: NodeJS.WritableStream, value: string | Buffer) {
  if (stream.write(value)) return;
  await new Promise<void>((resolveWrite, rejectWrite) => {
    stream.once("drain", resolveWrite);
    stream.once("error", rejectWrite);
  });
}

async function runDump(
  jobId: string,
  binary: string,
  args: string[],
  password: string,
  output: NodeJS.WritableStream
) {
  const control = activeBackups.get(jobId);
  if (!control || control.cancelled) throw new MysqlDataImportError(409, "数据库备份已取消");
  const child = spawn(binary, args, {
    env: { ...process.env, MYSQL_PWD: password },
    stdio: ["ignore", "pipe", "pipe"]
  });
  control.child = child;
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4_000); });
  const exited = new Promise<void>((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("close", (code, signal) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(stderr.trim() || `mysqldump 退出码 ${code ?? "-"}${signal ? `，信号 ${signal}` : ""}`));
    });
  });
  for await (const chunk of child.stdout) {
    if (control.cancelled) {
      child.kill("SIGTERM");
      throw new MysqlDataImportError(409, "数据库备份已取消");
    }
    await writeStream(output, chunk as Buffer);
  }
  await exited;
  control.child = undefined;
}

async function tableInventory(pool: Pool, allowedTables?: string[]) {
  const [rows] = await pool.query(`
    SELECT TABLE_NAME AS table_name, COALESCE(TABLE_ROWS, 0) AS table_rows
    FROM information_schema.tables
    WHERE table_schema=DATABASE() AND TABLE_TYPE='BASE TABLE'
    ORDER BY TABLE_NAME
  `);
  const allowed = allowedTables?.length ? new Set(allowedTables) : undefined;
  return (rows as Array<{ table_name: string; table_rows: number }>)
    .map((row) => ({ table: String(row.table_name), rows: Number(row.table_rows || 0) }))
    .filter((item) => /^[A-Za-z0-9_]+$/u.test(item.table) && !INTERNAL_TABLES.has(item.table) && (!allowed || allowed.has(item.table)));
}

async function sha256Path(path: string) {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function cleanupExpiredBackups(pool: Pool) {
  const config = mysqlLocalBackupConfig();
  if (!config.retentionDays) return;
  const cutoff = new Date(Date.now() - config.retentionDays * 86_400_000);
  const [rows] = await pool.query(
    "SELECT * FROM anywhere_database_backup_jobs WHERE backup_status='completed' AND completed_at < ?",
    [cutoff]
  );
  for (const row of rows as Array<Record<string, unknown>>) {
    const job = rowToJob(row);
    const path = resolve(config.directory, job.fileName);
    if (path.startsWith(`${config.directory}${sep}`)) await rm(path, { force: true });
    await updateJob(pool, job.id, { status: "expired", phase: "expired", fileSize: 0 }, maintenanceEvent("expired", "备份已按保留策略清理", { level: "warning" }));
  }
}

async function executeDatabaseBackup(jobId: string, allowedTables?: string[]) {
  const config = mysqlLocalBackupConfig();
  const pool = createPool();
  let partialPath = resolve(config.directory, `${jobId}.sql.gz.partial`);
  let finalPath = "";
  let gzip: ReturnType<typeof createGzip> | undefined;
  let file: ReturnType<typeof createWriteStream> | undefined;
  let encryption: BackupEncryptionSink | undefined;
  try {
    if (!config.enabled) throw new MysqlDataImportError(403, "服务器已禁止本地备份");
    await mkdir(config.directory, { recursive: true, mode: 0o700 });
    const connection = connectionConfig();
    const tables = await tableInventory(pool, allowedTables);
    if (!tables.length) throw new Error("当前数据库没有可备份的业务数据表");
    // 配置了公钥 = 流式加密（gzip -> gpg -> .sql.gz.gpg，明文不落盘）；
    // 公钥/gpg 有问题直接失败，绝不退回明文。未配置 = 旧行为明文，但 job 明示未加密。
    const gpgConfig = await backupGpgConfig();
    const timestamp = new Date().toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
    const fileName = `anywhere-${connection.database}-${timestamp}.sql.gz${gpgConfig ? ".gpg" : ""}`;
    partialPath = resolve(config.directory, `${jobId}.sql.gz${gpgConfig ? ".gpg" : ""}.partial`);
    finalPath = resolve(config.directory, fileName);
    const tableStats: Record<string, DatabaseBackupTableStat> = Object.fromEntries(
      tables.map((item) => [item.table, { status: "pending", rows: item.rows, bytes: 0 }])
    );
    await updateJob(pool, jobId, {
      status: "running",
      phase: "inventory",
      totalTables: tables.length,
      estimatedRows: tables.reduce((sum, item) => sum + item.rows, 0),
      fileName,
      encrypted: Boolean(gpgConfig),
      tableStats
    }, maintenanceEvent("inventory", `已识别 ${tables.length} 张业务数据表`, { level: "success" }));

    gzip = createGzip({ level: 6 });
    let outputFinished: Promise<void>;
    if (gpgConfig) {
      encryption = await startBackupEncryption(gpgConfig, partialPath, (child) => {
        const control = activeBackups.get(jobId);
        if (control) control.gpgChild = child;
      });
      await updateJob(pool, jobId, { encryptionRecipient: encryption.recipientFingerprint },
        maintenanceEvent("encrypt", `备份将用 GPG 公钥加密（指纹 ${encryption.recipientFingerprint}），明文不落盘`, { level: "success" }));
      gzip.pipe(encryption.stdin);
      outputFinished = encryption.done;
    } else {
      file = createWriteStream(partialPath, { mode: 0o600 });
      gzip.pipe(file);
      outputFinished = finished(file);
      await updateJob(pool, jobId, { encrypted: false, encryptionRecipient: "" },
        maintenanceEvent("encrypt", "未配置备份加密公钥（BACKUP_GPG_PUBLIC_KEY_PATH / BACKUP_GPG_PUBLIC_KEY），本次备份为明文 .sql.gz，请当密钥文件保管", { level: "warning" }));
    }
    await writeStream(gzip, `-- Service CRM CRM database backup\n-- Created at ${new Date().toISOString()}\nSET FOREIGN_KEY_CHECKS=0;\n`);
    const binary = await dumpBinary();
    const common = [
      `--host=${connection.host}`,
      `--port=${connection.port}`,
      `--user=${connection.user}`,
      "--protocol=tcp",
      "--default-character-set=utf8mb4",
      "--single-transaction",
      "--quick",
      "--skip-lock-tables",
      "--hex-blob",
      "--no-tablespaces",
      "--skip-comments",
      // 备份只含表结构+数据：不导出触发器/存储程序/事件，运行时账号因此
      // 不需要 TRIGGER/EVENT 等权限（应用本身也不建这些对象）。
      "--skip-triggers",
      "--skip-routines",
      "--skip-events"
    ];

    await updateJob(pool, jobId, { phase: "schema" }, maintenanceEvent("schema", "正在导出数据库结构"));
    await runDump(jobId, binary, [...common, "--no-data", connection.database, ...tables.map((item) => item.table)], connection.password, gzip);
    await updateJob(pool, jobId, { phase: "data" }, maintenanceEvent("schema", "数据库结构导出完成", { level: "success" }));

    for (let index = 0; index < tables.length; index += 1) {
      const control = activeBackups.get(jobId);
      if (!control || control.cancelled) throw new MysqlDataImportError(409, "数据库备份已取消");
      const item = tables[index]!;
      const before = await stat(partialPath).catch(() => ({ size: 0 }));
      tableStats[item.table] = { ...tableStats[item.table]!, status: "running" };
      await updateJob(pool, jobId, { phase: "data", currentTable: item.table, tableStats }, maintenanceEvent("table", `开始备份 ${item.table}`, { table: item.table }));
      await writeStream(gzip, `\n-- Service CRM table: ${item.table}\n`);
      await runDump(jobId, binary, [...common, "--no-create-info", connection.database, item.table], connection.password, gzip);
      const after = await stat(partialPath).catch(() => ({ size: before.size }));
      tableStats[item.table] = { ...tableStats[item.table]!, status: "completed", bytes: Math.max(0, after.size - before.size) };
      await updateJob(pool, jobId, { processedTables: index + 1, currentTable: item.table, tableStats }, maintenanceEvent("table", `${item.table} 备份完成`, { table: item.table, level: "success" }));
    }
    await writeStream(gzip, "\nSET FOREIGN_KEY_CHECKS=1;\n");
    gzip.end();
    await outputFinished;
    await rename(partialPath, finalPath);
    await chmod(finalPath, 0o600).catch(() => undefined);
    const fileInfo = await stat(finalPath);
    const fileSha256 = await sha256Path(finalPath);
    await updateJob(pool, jobId, {
      status: "completed",
      phase: "completed",
      currentTable: "",
      processedTables: tables.length,
      fileSize: fileInfo.size,
      fileSha256,
      tableStats,
      completedAt: new Date().toISOString()
    }, maintenanceEvent("completed", encryption
      ? `备份完成（GPG 加密，收件指纹 ${encryption.recipientFingerprint}），文件大小 ${fileInfo.size} 字节；恢复需私钥解密，见 deploy/docker-compose/BACKUP-ENCRYPTION.md`
      : `备份完成（未加密明文），文件大小 ${fileInfo.size} 字节`, { level: encryption ? "success" : "warning" }));
    await cleanupExpiredBackups(pool);
  } catch (error) {
    gzip?.destroy();
    file?.destroy();
    encryption?.kill();
    await rm(partialPath, { force: true }).catch(() => undefined);
    if (finalPath) await rm(finalPath, { force: true }).catch(() => undefined);
    const cancelled = error instanceof MysqlDataImportError && error.message.includes("取消");
    const message = error instanceof Error ? error.message : "数据库备份失败";
    await updateJob(pool, jobId, {
      status: cancelled ? "cancelled" : "failed",
      phase: cancelled ? "cancelled" : "failed",
      errorMessage: message,
      completedAt: new Date().toISOString()
    }, maintenanceEvent(cancelled ? "cancelled" : "failed", message, { level: cancelled ? "warning" : "error" })).catch(() => undefined);
  } finally {
    await encryption?.cleanup().catch(() => undefined);
    activeBackups.delete(jobId);
    await pool.end();
  }
}

export async function beginDatabaseBackup(input: { actorId: string; allowedTables?: string[] }) {
  const config = mysqlLocalBackupConfig();
  if (!config.enabled) throw new MysqlDataImportError(403, "服务器已禁止本地备份；部署者可通过 MYSQL_LOCAL_BACKUP_ENABLED=true 开启");
  const pool = createPool();
  try {
    await ensureDatabaseBackupSchema(pool);
    const id = `dbb_${randomUUID()}`;
    const events = [maintenanceEvent("queued", "备份任务已进入队列")];
    await pool.query(
      `INSERT INTO anywhere_database_backup_jobs
       (id,actor_id,backup_status,phase,table_stats_json,events_json,created_at)
       VALUES (?,?,'queued','queued',JSON_OBJECT(),?,NOW(3))`,
      [id, input.actorId, JSON.stringify(events)]
    );
    activeBackups.set(id, { cancelled: false });
    void executeDatabaseBackup(id, input.allowedTables).catch((error) => console.error("[database-backup] executeDatabaseBackup 后台任务失败:", error));
    return rowToJob(await getJobRow(pool, id));
  } finally {
    await pool.end();
  }
}

export async function cancelDatabaseBackup(id: string, actorId?: string) {
  const pool = createPool();
  try {
    const job = rowToJob(await getJobRow(pool, id));
    // P0-1 FIX (2026-12-06): Verify job belongs to requesting user.
    if (actorId && job.actorId !== actorId) {
      throw new MysqlDataImportError(403, "无权取消此备份任务");
    }
    if (!new Set<DatabaseBackupStatus>(["queued", "running"]).has(job.status)) return job;
    const control = activeBackups.get(id);
    if (control) {
      control.cancelled = true;
      control.child?.kill("SIGTERM");
      control.gpgChild?.kill("SIGTERM");
    }
    await updateJob(pool, id, { status: "cancelled", phase: "cancelled", completedAt: new Date().toISOString() }, maintenanceEvent("cancelled", "管理员已取消备份", { level: "warning" }));
    return rowToJob(await getJobRow(pool, id));
  } finally {
    await pool.end();
  }
}

export async function databaseBackupDownload(id: string, actorId?: string) {
  const config = mysqlLocalBackupConfig();
  if (!config.enabled) throw new MysqlDataImportError(403, "服务器已禁止本地备份下载");
  // P0-1 FIX (2026-12-06): Pass actorId to verify job belongs to requesting user.
  const job = await getDatabaseBackupJob(id, actorId);
  if (job.status !== "completed" || !job.fileName) throw new MysqlDataImportError(409, "备份文件尚未生成");
  const path = resolve(config.directory, job.fileName);
  if (!path.startsWith(`${config.directory}${sep}`)) throw new MysqlDataImportError(400, "备份文件路径无效");
  await access(path);
  return { job, path };
}

export async function deleteDatabaseBackup(id: string, actorId?: string) {
  const config = mysqlLocalBackupConfig();
  if (!config.enabled) throw new MysqlDataImportError(403, "服务器已禁止本地备份管理");
  const pool = createPool();
  try {
    const job = rowToJob(await getJobRow(pool, id));
    // P0-1 FIX (2026-12-06): Verify job belongs to requesting user.
    if (actorId && job.actorId !== actorId) {
      throw new MysqlDataImportError(403, "无权删除此备份任务");
    }
    if (["queued", "running"].includes(job.status)) throw new MysqlDataImportError(409, "运行中的备份不能删除，请先取消");
    if (job.fileName) {
      const path = resolve(config.directory, job.fileName);
      if (path.startsWith(`${config.directory}${sep}`)) await unlink(path).catch(() => undefined);
    }
    await pool.query("DELETE FROM anywhere_database_backup_jobs WHERE id=?", [id]);
    return { deleted: true };
  } finally {
    await pool.end();
  }
}
