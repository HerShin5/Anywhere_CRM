import { randomUUID } from "node:crypto";
import { encryptMailCredential, decryptMailCredential } from "./credential-security.js";
// ── 同步列表失效信号 ─────────────────────────────────────────────────────────
// 邮件中心的 IMAP 回流调度每分钟都要问一次「哪些邮箱开了同步」。空闲时这不是
// 必要开销：调度侧缓存列表，任何改变 sender_mailboxes 的写路径 bump 一次编号，
// 缓存即刻失效。跨进程兜底由调度侧 5 分钟 TTL 负责。
let mailboxSyncEpoch = 0;
export function bumpMailboxSyncCache() {
    mailboxSyncEpoch++;
}
export function getMailboxSyncEpoch() {
    return mailboxSyncEpoch;
}
export function toSenderMailboxView(mailbox) {
    const { smtpPassword, imapPassword, dkimPrivateKey, ...rest } = mailbox;
    return {
        ...rest,
        hasSmtpPassword: Boolean(smtpPassword),
        hasImapPassword: Boolean(imapPassword),
        hasDkimPrivateKey: Boolean(dkimPrivateKey)
    };
}
/** 按已发封数挑邮箱：第 k 封（0 起）落在第 floor(k / every) 组 → 轮流使用池内邮箱。
 *  skipEmails：当日额度用尽的邮箱集合（小写），轮换时直接跳过。 */
export function pickSenderMailbox(mailboxes, sentSteps, every, skipEmails) {
    const pool = mailboxes.filter((row) => row.enabled && !(skipEmails && skipEmails.has(row.email.toLowerCase())));
    if (!pool.length)
        return null;
    // every <= 0 表示不轮换（调用方回落主发件邮箱）
    const interval = Math.floor(Number(every) || 0);
    if (interval <= 0)
        return null;
    const index = Math.floor(Math.max(0, sentSteps) / interval) % pool.length;
    return pool[index] || null;
}
/** 用池内邮箱覆盖账号发件身份（ownerId/teamId 等归属字段保持原账号，台账/触点仍记在账号名下） */
export function senderMailboxOverrides(mailbox) {
    return {
        outboundEmail: mailbox.email,
        emailSenderName: mailbox.fromName || "",
        smtpHost: mailbox.smtpHost,
        smtpPort: mailbox.smtpPort || 465,
        smtpSecure: mailbox.smtpSecure ?? true,
        smtpUser: mailbox.smtpUser,
        smtpPassword: mailbox.smtpPassword,
        imapHost: mailbox.imapHost || "",
        imapPort: mailbox.imapPort || 993,
        imapSecure: true,
        imapUser: mailbox.imapUser || mailbox.smtpUser,
        imapPassword: mailbox.imapPassword || mailbox.smtpPassword,
        // 只有配了专属尾缀才覆盖，否则让 sendOutboundEmail 继续用账号级 emailSignature
        ...(mailbox.signature ? { emailSignature: mailbox.signature } : {}),
        dkimDomain: mailbox.dkimDomain || "",
        dkimSelector: mailbox.dkimSelector || "",
        dkimPrivateKey: mailbox.dkimPrivateKey || ""
    };
}
export function ensureSenderMailboxSchema(pool) {
    return pool.query(`CREATE TABLE IF NOT EXISTS sender_mailboxes (
    id VARCHAR(80) PRIMARY KEY,
    owner_id VARCHAR(64) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    label VARCHAR(120) NOT NULL DEFAULT '',
    email VARCHAR(200) NOT NULL,
    from_name VARCHAR(120) NOT NULL DEFAULT '',
    smtp_host VARCHAR(200) NOT NULL,
    smtp_port INT NOT NULL DEFAULT 465,
    smtp_secure TINYINT(1) NOT NULL DEFAULT 1,
    smtp_user VARCHAR(200) NOT NULL,
    smtp_password TEXT NOT NULL,
    imap_host VARCHAR(200) NOT NULL DEFAULT '',
    imap_port INT NOT NULL DEFAULT 993,
    imap_user VARCHAR(200) NOT NULL DEFAULT '',
    imap_password TEXT NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    INDEX idx_sender_mailbox_owner(owner_id, enabled),
    INDEX idx_sender_mailbox_team(team_id)
  )`).then(async () => {
        // 邮件中心：收件同步状态与频率（同表扩列，避免第二套账号体系）
        await ensureSenderMailboxColumn(pool, "sync_enabled", "TINYINT(1) NOT NULL DEFAULT 1");
        await ensureSenderMailboxColumn(pool, "sync_interval_minutes", "INT NOT NULL DEFAULT 60");
        await ensureSenderMailboxColumn(pool, "last_sync_at", "DATETIME(3) NULL");
        await ensureSenderMailboxColumn(pool, "last_sync_status", "VARCHAR(20) NOT NULL DEFAULT ''");
        await ensureSenderMailboxColumn(pool, "last_sync_error", "TEXT");
        await ensureSenderMailboxColumn(pool, "last_sync_scanned", "INT NOT NULL DEFAULT 0");
        await ensureSenderMailboxColumn(pool, "last_sync_saved", "INT NOT NULL DEFAULT 0");
        await ensureSenderMailboxColumn(pool, "sync_cursor_json", "TEXT");
        // DKIM 签名（可选）：私钥落库为 mail-v1 密文（kind "dkim"）
        await ensureSenderMailboxColumn(pool, "dkim_domain", "VARCHAR(180) NOT NULL DEFAULT ''");
        await ensureSenderMailboxColumn(pool, "dkim_selector", "VARCHAR(63) NOT NULL DEFAULT ''");
        await ensureSenderMailboxColumn(pool, "dkim_private_key", "TEXT");
        await ensureSenderMailboxColumn(pool, "daily_limit", "INT NOT NULL DEFAULT 50");
        // 署名尾缀：每个发件邮箱可以有自己的落款（空 = 沿用账号级邮件签名）
        await ensureSenderMailboxColumn(pool, "signature", "TEXT");
    });
}
/** 补列幂等（并发迁移下另一个连接刚加过同一列视为成功） */
async function ensureSenderMailboxColumn(pool, column, definition) {
    const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'sender_mailboxes' AND column_name = ?`, [column]);
    if (Number(rows[0]?.count || 0) > 0)
        return;
    try {
        await pool.query(`ALTER TABLE sender_mailboxes ADD COLUMN ${column} ${definition}`);
    }
    catch (error) {
        if (error?.errno !== 1060 && error?.code !== "ER_DUP_FIELDNAME")
            throw error;
    }
}
function readSyncCursor(raw) {
    const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || "");
    if (!text.trim())
        return {};
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === "object" ? parsed : {};
    }
    catch {
        return {};
    }
}
class MysqlSenderMailboxRepository {
    pool;
    constructor(pool) {
        this.pool = pool;
    }
    decrypt(row) {
        const context = { id: String(row.id || ""), teamId: String(row.team_id || "") };
        return {
            id: String(row.id || ""),
            ownerId: String(row.owner_id || ""),
            teamId: String(row.team_id || ""),
            label: String(row.label || ""),
            email: String(row.email || ""),
            fromName: String(row.from_name || ""),
            smtpHost: String(row.smtp_host || ""),
            smtpPort: Number(row.smtp_port || 465),
            smtpSecure: Boolean(row.smtp_secure),
            smtpUser: String(row.smtp_user || ""),
            smtpPassword: decryptMailCredential({ ...context, kind: "smtp" }, String(row.smtp_password || "")),
            imapHost: String(row.imap_host || ""),
            imapPort: Number(row.imap_port || 993),
            imapUser: String(row.imap_user || ""),
            imapPassword: decryptMailCredential({ ...context, kind: "imap" }, String(row.imap_password || "")),
            signature: String(row.signature || ""),
            dkimDomain: String(row.dkim_domain || ""),
            dkimSelector: String(row.dkim_selector || ""),
            dkimPrivateKey: row.dkim_private_key
                ? decryptMailCredential({ ...context, kind: "dkim" }, String(row.dkim_private_key))
                : "",
            dailyLimit: Number(row.daily_limit || 50),
            enabled: Boolean(row.enabled),
            createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || ""),
            updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ""),
            syncEnabled: row.sync_enabled === undefined || row.sync_enabled === null ? true : Boolean(row.sync_enabled),
            syncIntervalMinutes: Number(row.sync_interval_minutes || 60) || 60,
            lastSyncAt: row.last_sync_at instanceof Date ? row.last_sync_at.toISOString() : String(row.last_sync_at || ""),
            lastSyncStatus: String(row.last_sync_status || ""),
            lastSyncError: String(row.last_sync_error || ""),
            lastSyncScanned: Number(row.last_sync_scanned || 0),
            lastSyncSaved: Number(row.last_sync_saved || 0),
            syncCursor: readSyncCursor(row.sync_cursor_json)
        };
    }
    async list(ownerId, teamId) {
        const [rows] = await this.pool.query("SELECT * FROM sender_mailboxes WHERE owner_id = ? AND team_id = ? ORDER BY created_at ASC, id ASC", [ownerId, teamId]);
        return rows.map((row) => this.decrypt(row));
    }
    async get(ownerId, teamId, id) {
        const [rows] = await this.pool.query("SELECT * FROM sender_mailboxes WHERE id = ? AND owner_id = ? AND team_id = ?", [id, ownerId, teamId]);
        const row = rows[0];
        return row ? this.decrypt(row) : null;
    }
    async create(ownerId, teamId, input) {
        const now = new Date();
        const mailbox = {
            id: `smb_${randomUUID()}`,
            ownerId,
            teamId,
            label: input.label.trim(),
            email: input.email.trim(),
            fromName: (input.fromName || "").trim(),
            smtpHost: input.smtpHost.trim(),
            smtpPort: Number(input.smtpPort || 465),
            smtpSecure: input.smtpSecure ?? true,
            smtpUser: input.smtpUser.trim(),
            smtpPassword: input.smtpPassword || "",
            imapHost: (input.imapHost || "").trim(),
            imapPort: Number(input.imapPort || 993),
            imapUser: (input.imapUser || "").trim(),
            imapPassword: input.imapPassword || "",
            signature: (input.signature || "").trim(),
            dkimDomain: (input.dkimDomain || "").trim(),
            dkimSelector: (input.dkimSelector || "").trim(),
            dkimPrivateKey: input.dkimPrivateKey || "",
            dailyLimit: Math.max(1, Math.min(500, Number(input.dailyLimit || 50))),
            enabled: input.enabled ?? true,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString()
        };
        const smtpContext = { id: mailbox.id, teamId, kind: "smtp" };
        const imapContext = { id: mailbox.id, teamId, kind: "imap" };
        const dkimContext = { id: mailbox.id, teamId, kind: "dkim" };
        await this.pool.execute(`INSERT INTO sender_mailboxes
        (id, owner_id, team_id, label, email, from_name, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
         imap_host, imap_port, imap_user, imap_password, signature, dkim_domain, dkim_selector, dkim_private_key, daily_limit, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            mailbox.id, ownerId, teamId, mailbox.label, mailbox.email, mailbox.fromName,
            mailbox.smtpHost, mailbox.smtpPort, mailbox.smtpSecure ? 1 : 0, mailbox.smtpUser,
            encryptMailCredential(smtpContext, mailbox.smtpPassword),
            mailbox.imapHost, mailbox.imapPort, mailbox.imapUser,
            encryptMailCredential(imapContext, mailbox.imapPassword),
            mailbox.signature || "",
            mailbox.dkimDomain || "", mailbox.dkimSelector || "",
            mailbox.dkimPrivateKey ? encryptMailCredential(dkimContext, mailbox.dkimPrivateKey) : "",
            mailbox.dailyLimit || 50,
            mailbox.enabled ? 1 : 0, now, now
        ]);
        bumpMailboxSyncCache();
        return mailbox;
    }
    /** update：密码字段传 undefined = 保留；传空串 = 清空；传值 = 覆盖 */
    async update(ownerId, teamId, id, input) {
        const existing = await this.get(ownerId, teamId, id);
        if (!existing)
            return null;
        const next = {
            ...existing,
            label: input.label !== undefined ? input.label.trim() : existing.label,
            email: input.email !== undefined ? input.email.trim() : existing.email,
            fromName: input.fromName !== undefined ? (input.fromName || "").trim() : existing.fromName,
            smtpHost: input.smtpHost !== undefined ? input.smtpHost.trim() : existing.smtpHost,
            smtpPort: input.smtpPort !== undefined ? Number(input.smtpPort || 465) : existing.smtpPort,
            smtpSecure: input.smtpSecure !== undefined ? Boolean(input.smtpSecure) : existing.smtpSecure,
            smtpUser: input.smtpUser !== undefined ? input.smtpUser.trim() : existing.smtpUser,
            smtpPassword: input.smtpPassword !== undefined ? input.smtpPassword : existing.smtpPassword,
            imapHost: input.imapHost !== undefined ? (input.imapHost || "").trim() : existing.imapHost,
            imapPort: input.imapPort !== undefined ? Number(input.imapPort || 993) : existing.imapPort,
            imapUser: input.imapUser !== undefined ? (input.imapUser || "").trim() : existing.imapUser,
            imapPassword: input.imapPassword !== undefined ? input.imapPassword : existing.imapPassword,
            // PUT 不传 = 保留原尾缀（与 DKIM 同语义），否则只改其他字段会静默清空落款
            signature: input.signature !== undefined ? (input.signature || "").trim() : existing.signature || "",
            dkimDomain: input.dkimDomain !== undefined ? (input.dkimDomain || "").trim() : existing.dkimDomain || "",
            dkimSelector: input.dkimSelector !== undefined ? (input.dkimSelector || "").trim() : existing.dkimSelector || "",
            dkimPrivateKey: input.dkimPrivateKey !== undefined ? input.dkimPrivateKey : existing.dkimPrivateKey || "",
            dailyLimit: input.dailyLimit !== undefined
                ? Math.max(1, Math.min(500, Number(input.dailyLimit || 50)))
                : existing.dailyLimit || 50,
            enabled: input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled,
            updatedAt: new Date().toISOString()
        };
        const smtpContext = { id, teamId, kind: "smtp" };
        const imapContext = { id, teamId, kind: "imap" };
        const dkimContext = { id, teamId, kind: "dkim" };
        await this.pool.execute(`UPDATE sender_mailboxes SET
        label = ?, email = ?, from_name = ?, smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_user = ?, smtp_password = ?,
        imap_host = ?, imap_port = ?, imap_user = ?, imap_password = ?, signature = ?, dkim_domain = ?, dkim_selector = ?, dkim_private_key = ?,
        daily_limit = ?, enabled = ?, updated_at = ?
       WHERE id = ? AND owner_id = ? AND team_id = ?`, [
            next.label, next.email, next.fromName, next.smtpHost, next.smtpPort, next.smtpSecure ? 1 : 0, next.smtpUser,
            encryptMailCredential(smtpContext, next.smtpPassword),
            next.imapHost, next.imapPort, next.imapUser,
            encryptMailCredential(imapContext, next.imapPassword),
            next.signature || "",
            next.dkimDomain || "", next.dkimSelector || "",
            next.dkimPrivateKey ? encryptMailCredential(dkimContext, next.dkimPrivateKey) : "",
            next.dailyLimit || 50,
            next.enabled ? 1 : 0, new Date(), id, ownerId, teamId
        ]);
        bumpMailboxSyncCache();
        return next;
    }
    /** 只改署名尾缀：写信面板里的快捷设置走这里，避免 PUT 全量字段误伤密码 */
    async setSignature(ownerId, teamId, id, signature) {
        const existing = await this.get(ownerId, teamId, id);
        if (!existing)
            return null;
        await this.pool.execute("UPDATE sender_mailboxes SET signature = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND team_id = ?", [(signature || "").trim(), new Date(), id, ownerId, teamId]);
        return { ...existing, signature: (signature || "").trim(), updatedAt: new Date().toISOString() };
    }
    async remove(ownerId, teamId, id) {
        const [result] = await this.pool.execute("DELETE FROM sender_mailboxes WHERE id = ? AND owner_id = ? AND team_id = ?", [id, ownerId, teamId]);
        const removed = Number(result.affectedRows || 0) > 0;
        if (removed)
            bumpMailboxSyncCache();
        return removed;
    }
}
let senderMailboxRepository = null;
export function setSenderMailboxRepository(repository) {
    senderMailboxRepository = repository;
}
export function getSenderMailboxRepository() {
    return senderMailboxRepository;
}
export function createMysqlSenderMailboxRepository(pool) {
    return new MysqlSenderMailboxRepository(pool);
}
