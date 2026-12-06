import { randomUUID } from "node:crypto";
/** 词表归一化：大小写 / 首尾空白 / 连续空格不影响「是同一个词」。 */
export function normalizeVocabularyValue(value) {
    return String(value || "")
        .normalize("NFKC")
        .trim()
        .toLowerCase()
        .replace(/\s+/gu, " ");
}
function toEntry(row) {
    return {
        id: String(row.id),
        teamId: String(row.team_id),
        type: String(row.type),
        value: String(row.value),
        normalized: String(row.normalized),
        enabled: Number(row.enabled || 0) === 1,
        usageCount: Number(row.usage_count || 0),
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString()
    };
}
export class MysqlKnowledgeGovernanceRepository {
    pool;
    constructor(pool) {
        this.pool = pool;
    }
    async list(teamId, type) {
        const [rows] = type
            ? await this.pool.execute("SELECT * FROM knowledge_vocabulary WHERE team_id = ? AND type = ? ORDER BY usage_count DESC, normalized", [teamId, type])
            : await this.pool.execute("SELECT * FROM knowledge_vocabulary WHERE team_id = ? ORDER BY type, usage_count DESC, normalized", [teamId]);
        return rows.map(toEntry);
    }
    async ensure(teamId, type, value) {
        const normalized = normalizeVocabularyValue(value);
        const [found] = await this.pool.execute("SELECT * FROM knowledge_vocabulary WHERE team_id = ? AND type = ? AND normalized = ? LIMIT 1", [teamId, type, normalized]);
        const existing = found[0];
        if (existing)
            return toEntry(existing);
        const now = new Date();
        const entry = {
            id: `kv_${randomUUID()}`,
            teamId,
            type,
            value: value.trim(),
            normalized,
            enabled: true,
            usageCount: 0,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString()
        };
        await this.pool.execute(`INSERT INTO knowledge_vocabulary
        (id, team_id, type, value, normalized, enabled, usage_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`, [entry.id, teamId, type, entry.value, normalized, now, now]);
        return entry;
    }
    async update(teamId, id, patch) {
        const sets = [];
        const values = [];
        if (patch.value !== undefined) {
            sets.push("value = ?", "normalized = ?");
            values.push(patch.value.trim(), normalizeVocabularyValue(patch.value));
        }
        if (patch.enabled !== undefined) {
            sets.push("enabled = ?");
            values.push(patch.enabled ? 1 : 0);
        }
        if (!sets.length)
            return this.find(teamId, id);
        sets.push("updated_at = ?");
        values.push(new Date(), id, teamId);
        await this.pool.execute(`UPDATE knowledge_vocabulary SET ${sets.join(", ")} WHERE id = ? AND team_id = ?`, values);
        return this.find(teamId, id);
    }
    async bumpUsage(teamId, type, values) {
        const normalized = [...new Set(values.map(normalizeVocabularyValue).filter(Boolean))];
        if (!normalized.length)
            return;
        const placeholders = normalized.map(() => "?").join(", ");
        await this.pool.execute(`UPDATE knowledge_vocabulary
         SET usage_count = usage_count + 1, updated_at = ?
       WHERE team_id = ? AND type = ? AND normalized IN (${placeholders})`, [new Date(), teamId, type, ...normalized]);
    }
    async find(teamId, id) {
        const [rows] = await this.pool.execute("SELECT * FROM knowledge_vocabulary WHERE id = ? AND team_id = ? LIMIT 1", [id, teamId]);
        const row = rows[0];
        return row ? toEntry(row) : null;
    }
}
/** 内存实现：语义与 MySQL 版逐条对齐（否则「内存档位行为一致」是空的）。 */
export class MemoryKnowledgeGovernanceRepository {
    entries = [];
    /** 单测隔离用：清空内存词表，避免用例之间互相污染。 */
    clear() {
        this.entries.length = 0;
    }
    async list(teamId, type) {
        return this.entries
            .filter((entry) => entry.teamId === teamId && (!type || entry.type === type))
            .sort((left, right) => right.usageCount - left.usageCount || left.normalized.localeCompare(right.normalized));
    }
    async ensure(teamId, type, value) {
        const normalized = normalizeVocabularyValue(value);
        const existing = this.entries.find((entry) => entry.teamId === teamId && entry.type === type && entry.normalized === normalized);
        if (existing)
            return existing;
        const now = new Date().toISOString();
        const entry = {
            id: `kv_${randomUUID()}`,
            teamId,
            type,
            value: value.trim(),
            normalized,
            enabled: true,
            usageCount: 0,
            createdAt: now,
            updatedAt: now
        };
        this.entries.push(entry);
        return entry;
    }
    async update(teamId, id, patch) {
        const entry = this.entries.find((item) => item.id === id && item.teamId === teamId);
        if (!entry)
            return null;
        if (patch.value !== undefined) {
            entry.value = patch.value.trim();
            entry.normalized = normalizeVocabularyValue(patch.value);
        }
        if (patch.enabled !== undefined)
            entry.enabled = patch.enabled;
        entry.updatedAt = new Date().toISOString();
        return entry;
    }
    async bumpUsage(teamId, type, values) {
        const normalized = new Set(values.map(normalizeVocabularyValue).filter(Boolean));
        if (!normalized.size)
            return;
        for (const entry of this.entries) {
            if (entry.teamId !== teamId || entry.type !== type)
                continue;
            if (!normalized.has(entry.normalized))
                continue;
            entry.usageCount += 1;
            entry.updatedAt = new Date().toISOString();
        }
    }
}
const memoryKnowledgeGovernanceRepository = new MemoryKnowledgeGovernanceRepository();
export function setKnowledgeGovernanceRepository(repository) {
    knowledgeGovernanceRepository = repository;
}
/** 单测隔离：摘掉 MySQL 仓库并清空内存词表。 */
export function resetKnowledgeGovernanceForTest() {
    knowledgeGovernanceRepository = null;
    memoryKnowledgeGovernanceRepository.clear();
}
/** MySQL 仓库未挂载时（内存档位 / 单测）回落内存实现，词表闭环在任何档位都成立。 */
export function getKnowledgeGovernanceRepository() {
    return knowledgeGovernanceRepository || memoryKnowledgeGovernanceRepository;
}
let knowledgeGovernanceRepository = null;
export function createMysqlKnowledgeGovernanceRepository(pool) {
    return new MysqlKnowledgeGovernanceRepository(pool);
}
/**
 * 建表 + 给 knowledge_assets 补 `verified` 列 + 词表种子化。
 *
 * 种子化只在词表为空时跑一次（幂等，启动路径也只多一次 COUNT）：把现有
 * distinct 类目 / 标签按团队灌进去，否则老资料第一天就被新校验拦死。
 * `team_id='all'` 的历史行归并到 owner 团队（与 repairKnowledgeAssetTeamOwnership 同口径）。
 *
 * ⚠️ id 与 `normalized` 都在 **JS 侧**算，不在 SQL 里算：
 * ① 本机 MySQL（9.7.1）**没有 `MD5()`** —— 写成 `SUBSTRING(MD5(...),1,24)` 会让整个迁移
 *    直接报 `FUNCTION goodjob_crm_dev.MD5 does not exist` 并中止（踩过）；
 * ② 归一化只该有一处真相 —— 在 SQL 里再写一遍 `LOWER(REGEXP_REPLACE(TRIM(..)))` 迟早与
 *    `normalizeVocabularyValue()` 漂移，而"是不是同一个词"正是唯一索引的判定依据。
 */
export async function ensureKnowledgeGovernanceSchema(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS knowledge_vocabulary (
    id VARCHAR(64) PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL,
    type VARCHAR(20) NOT NULL,
    value VARCHAR(100) NOT NULL,
    normalized VARCHAR(100) NOT NULL,
    enabled TINYINT NOT NULL DEFAULT 1,
    usage_count INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uk_knowledge_vocabulary_team (team_id, type, normalized)
  )`);
    await ensureColumn(pool, "knowledge_assets", "verified", "TINYINT NOT NULL DEFAULT 0");
    await ensureColumn(pool, "knowledge_assets", "archived_reason", "VARCHAR(200) DEFAULT ''");
    const [existing] = await pool.query("SELECT COUNT(*) AS count FROM knowledge_vocabulary");
    if (Number(existing[0]?.count || 0) > 0)
        return;
    // 类目 + 标签一次查出来（标签用 JSON_TABLE 展平 tags_json，空数组 / NULL 自然零行）。
    const [rows] = await pool.query(`
    SELECT DISTINCT
      COALESCE(NULLIF(a.team_id, 'all'), u.team_id, 'all') AS team_id,
      'category' AS type,
      a.category AS value
    FROM knowledge_assets a
    LEFT JOIN users u ON u.id = a.owner_id
    WHERE a.category IS NOT NULL AND a.category <> ''
    UNION ALL
    SELECT DISTINCT
      COALESCE(NULLIF(a.team_id, 'all'), u.team_id, 'all') AS team_id,
      'tag' AS type,
      jt.tag AS value
    FROM knowledge_assets a
    LEFT JOIN users u ON u.id = a.owner_id
    JOIN JSON_TABLE(a.tags_json, '$[*]' COLUMNS (tag VARCHAR(100) PATH '$')) jt
    WHERE a.tags_json IS NOT NULL
  `);
    const now = new Date();
    // 一条 (团队, 类型, 归一化值) 只留一份：DISTINCT 已去重，再挡一次归一化后相同的情况。
    const seen = new Set();
    const seeds = [];
    for (const row of rows) {
        const teamId = String(row.team_id ?? "").trim();
        const type = String(row.type ?? "") === "tag" ? "tag" : "category";
        const value = String(row.value ?? "").trim();
        const normalized = normalizeVocabularyValue(value).slice(0, 100);
        if (!teamId || !value || !normalized)
            continue;
        const key = `${teamId}\u0000${type}\u0000${normalized}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        seeds.push({ id: `kv_${randomUUID()}`, teamId, type, value: value.slice(0, 100), normalized });
    }
    if (!seeds.length)
        return;
    for (let offset = 0; offset < seeds.length; offset += 200) {
        const chunk = seeds.slice(offset, offset + 200);
        const placeholders = chunk.map(() => "(?,?,?,?,?,1,1,?,?)").join(",");
        await pool.query(`INSERT INTO knowledge_vocabulary
         (id, team_id, type, value, normalized, enabled, usage_count, created_at, updated_at)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE updated_at = ?`, [
            ...chunk.flatMap((seed) => [seed.id, seed.teamId, seed.type, seed.value, seed.normalized, now, now]),
            // 不用 `VALUES(updated_at)`：那是 MySQL 8.0.20 起就废弃的写法，本机 MySQL 版本
            // 已经在 MD5 上给过一次意外，迁移路径上不留废弃语法。
            now
        ]);
    }
}
// ensureColumn 与 mysql-store.ts 的同名 helper 行为一致（补列幂等 + 吞并发加列错）。
// 这里自带一份轻量实现，避免治理模块反向依赖 mysql-store 造成环。
async function ensureColumn(pool, table, column, definition) {
    const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`, [table, column]);
    if (Number(rows[0]?.count || 0) > 0)
        return;
    try {
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
    catch (error) {
        // 并发迁移下另一个连接可能刚加过同一列 —— 1060 / ER_DUP_FIELDNAME 视为成功
        if (error?.errno !== 1060 && error?.code !== "ER_DUP_FIELDNAME")
            throw error;
    }
}
