import { randomUUID } from "node:crypto";
function iso(value) {
    if (!value)
        return "";
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function mapEndpoint(row) {
    return {
        id: row.id,
        teamId: row.team_id,
        ownerId: row.owner_id,
        name: row.name,
        direction: (row.direction || "outbound"),
        baseUrl: row.base_url || "",
        authType: (row.auth_type || "none"),
        authName: row.auth_name || "",
        authSecret: row.auth_secret || "",
        inboundKey: row.inbound_key || "",
        extraHeadersJson: row.extra_headers_json || "{}",
        description: row.description || "",
        onReceive: row.on_receive === "create_lead" ? "create_lead" : "log",
        enabled: row.enabled === 1,
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at)
    };
}
function mapMessage(row) {
    return {
        id: row.id,
        teamId: row.team_id,
        endpointId: row.endpoint_id,
        endpointName: row.endpoint_name || "",
        direction: (row.direction || "outbound"),
        topic: row.topic || "",
        method: row.method || "",
        url: row.url || "",
        requestHeadersJson: row.request_headers_json || "{}",
        requestBody: row.request_body || "",
        status: (row.status || "ok"),
        httpStatus: row.http_status ?? null,
        responseHeadersJson: row.response_headers_json || "{}",
        responseBody: row.response_body || "",
        durationMs: row.duration_ms ?? null,
        errorMessage: row.error_message || "",
        leadId: row.lead_id || "",
        sourceIp: row.source_ip || "",
        createdAt: iso(row.created_at)
    };
}
export async function ensureExchangeSchema(pool) {
    await pool.query(`
    CREATE TABLE IF NOT EXISTS exchange_endpoints (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      name VARCHAR(120) NOT NULL,
      direction VARCHAR(16) NOT NULL DEFAULT 'outbound',
      base_url VARCHAR(500) NOT NULL DEFAULT '',
      auth_type VARCHAR(16) NOT NULL DEFAULT 'none',
      auth_name VARCHAR(120) NOT NULL DEFAULT '',
      auth_secret VARCHAR(500) NOT NULL DEFAULT '',
      inbound_key CHAR(32) NOT NULL,
      extra_headers_json JSON NULL,
      description VARCHAR(500) NOT NULL DEFAULT '',
      on_receive VARCHAR(16) NOT NULL DEFAULT 'log',
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_exchange_inbound_key (inbound_key),
      KEY idx_exchange_endpoint_team (team_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
    await pool.query(`
    CREATE TABLE IF NOT EXISTS exchange_messages (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      endpoint_id VARCHAR(64) NOT NULL DEFAULT '',
      endpoint_name VARCHAR(120) NOT NULL DEFAULT '',
      direction VARCHAR(16) NOT NULL DEFAULT 'outbound',
      topic VARCHAR(120) NOT NULL DEFAULT '',
      method VARCHAR(10) NOT NULL DEFAULT 'POST',
      url VARCHAR(500) NOT NULL DEFAULT '',
      request_headers_json JSON NULL,
      request_body MEDIUMTEXT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'ok',
      http_status INT NULL,
      response_headers_json JSON NULL,
      response_body MEDIUMTEXT NULL,
      duration_ms INT NULL,
      error_message VARCHAR(1000) NOT NULL DEFAULT '',
      lead_id VARCHAR(64) NOT NULL DEFAULT '',
      source_ip VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      KEY idx_exchange_msg_team_time (team_id, created_at),
      KEY idx_exchange_msg_endpoint (endpoint_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
    // 已存在的旧表补列（CREATE IF NOT EXISTS 不会加列）
    const [endpointCols] = await pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'exchange_endpoints' AND COLUMN_NAME = 'on_receive'");
    if (!endpointCols.length) {
        await pool.query("ALTER TABLE exchange_endpoints ADD COLUMN on_receive VARCHAR(16) NOT NULL DEFAULT 'log' AFTER description");
    }
    const [messageCols] = await pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'exchange_messages' AND COLUMN_NAME = 'lead_id'");
    if (!messageCols.length) {
        await pool.query("ALTER TABLE exchange_messages ADD COLUMN lead_id VARCHAR(64) NOT NULL DEFAULT '' AFTER error_message");
    }
    const [sourceIpCols] = await pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'exchange_messages' AND COLUMN_NAME = 'source_ip'");
    if (!sourceIpCols.length) {
        await pool.query("ALTER TABLE exchange_messages ADD COLUMN source_ip VARCHAR(64) NOT NULL DEFAULT '' AFTER lead_id");
    }
}
const SENSITIVE_HEADER_NAME = /authorization|cookie|api[-_]?key|token|secret|password|passwd|credential|session|csrf|signature|private/i;
/** 落库前最后一道脱敏：所有写入方统一过，敏感头打码、入站密钥段与敏感 query 剥掉。 */
function redactHeadersJsonForStorage(raw) {
    try {
        const parsed = JSON.parse(raw || "{}");
        return JSON.stringify(Object.fromEntries(Object.entries(parsed).map(([k, v]) => [
            k, SENSITIVE_HEADER_NAME.test(k) ? "[REDACTED]" : String(v ?? "")
        ])));
    }
    catch {
        return "{}";
    }
}
function redactUrlForStorage(raw) {
    return String(raw || "")
        .replace(/\/api\/exchange\/in\/[^/?#]+/, "/api/exchange/in/[REDACTED]")
        .replace(/([?&](?:token|secret|key|password|signature|auth)=)[^&#]*/gi, "$1[REDACTED]");
}
export class MysqlExchangeRepository {
    pool;
    constructor(pool) {
        this.pool = pool;
    }
    async listEndpoints(teamId) {
        const [rows] = await this.pool.query("SELECT * FROM exchange_endpoints WHERE team_id = ? ORDER BY created_at DESC LIMIT 200", [teamId]);
        return rows.map(mapEndpoint);
    }
    async getEndpoint(id, teamId) {
        const [rows] = await this.pool.query("SELECT * FROM exchange_endpoints WHERE id = ? AND team_id = ? LIMIT 1", [id, teamId]);
        return rows[0] ? mapEndpoint(rows[0]) : null;
    }
    async getEndpointByInboundKey(inboundKey) {
        const [rows] = await this.pool.query("SELECT * FROM exchange_endpoints WHERE inbound_key = ? AND enabled = 1 LIMIT 1", [inboundKey]);
        return rows[0] ? mapEndpoint(rows[0]) : null;
    }
    /** 按名称找对接方（系统自动登记的内置对接方复用它，避免每次收发都新建）。 */
    async findEndpointByName(teamId, name) {
        const [rows] = await this.pool.query("SELECT * FROM exchange_endpoints WHERE team_id = ? AND name = ? ORDER BY created_at LIMIT 1", [teamId, name]);
        return rows[0] ? mapEndpoint(rows[0]) : null;
    }
    async createEndpoint(input) {
        const now = new Date();
        const endpoint = {
            id: `exc_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
            teamId: input.teamId,
            ownerId: input.ownerId,
            name: input.name,
            direction: input.direction,
            baseUrl: input.baseUrl,
            authType: input.authType,
            authName: input.authName,
            authSecret: input.authSecret,
            inboundKey: randomUUID().replaceAll("-", ""),
            extraHeadersJson: input.extraHeadersJson || "{}",
            description: input.description,
            onReceive: input.onReceive === "create_lead" ? "create_lead" : "log",
            enabled: input.enabled,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString()
        };
        await this.pool.query(`INSERT INTO exchange_endpoints
        (id, team_id, owner_id, name, direction, base_url, auth_type, auth_name, auth_secret, inbound_key, extra_headers_json, description, on_receive, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [endpoint.id, endpoint.teamId, endpoint.ownerId, endpoint.name, endpoint.direction, endpoint.baseUrl,
            endpoint.authType, endpoint.authName, endpoint.authSecret, endpoint.inboundKey, endpoint.extraHeadersJson,
            endpoint.description, endpoint.onReceive, endpoint.enabled ? 1 : 0, now, now]);
        return endpoint;
    }
    async updateEndpoint(id, teamId, patch) {
        const existing = await this.getEndpoint(id, teamId);
        if (!existing)
            return null;
        const next = {
            ...existing,
            name: patch.name ?? existing.name,
            direction: patch.direction ?? existing.direction,
            baseUrl: patch.baseUrl ?? existing.baseUrl,
            authType: patch.authType ?? existing.authType,
            authName: patch.authName ?? existing.authName,
            authSecret: patch.authSecret !== undefined ? patch.authSecret : existing.authSecret,
            extraHeadersJson: patch.extraHeadersJson ?? existing.extraHeadersJson,
            description: patch.description ?? existing.description,
            onReceive: patch.onReceive ?? existing.onReceive,
            enabled: patch.enabled ?? existing.enabled,
            updatedAt: new Date().toISOString()
        };
        await this.pool.query(`UPDATE exchange_endpoints SET name=?, direction=?, base_url=?, auth_type=?, auth_name=?, auth_secret=?,
        extra_headers_json=?, description=?, on_receive=?, enabled=?, updated_at=? WHERE id=? AND team_id=?`, [next.name, next.direction, next.baseUrl, next.authType, next.authName, next.authSecret,
            next.extraHeadersJson, next.description, next.onReceive, next.enabled ? 1 : 0, new Date(), id, teamId]);
        return next;
    }
    async deleteEndpoint(id, teamId) {
        const [result] = await this.pool.query("DELETE FROM exchange_endpoints WHERE id = ? AND team_id = ?", [id, teamId]);
        return result.affectedRows === 1;
    }
    async insertMessage(input) {
        const message = {
            id: `exm_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
            createdAt: new Date().toISOString(),
            sourceIp: "",
            ...input,
            url: redactUrlForStorage(input.url),
            requestHeadersJson: redactHeadersJsonForStorage(input.requestHeadersJson),
            responseHeadersJson: redactHeadersJsonForStorage(input.responseHeadersJson)
        };
        await this.pool.query(`INSERT INTO exchange_messages
        (id, team_id, endpoint_id, endpoint_name, direction, topic, method, url, request_headers_json,
         request_body, status, http_status, response_headers_json, response_body, duration_ms, error_message, lead_id, source_ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [message.id, message.teamId, message.endpointId, message.endpointName, message.direction, message.topic,
            message.method, message.url, message.requestHeadersJson, message.requestBody, message.status,
            message.httpStatus, message.responseHeadersJson, message.responseBody, message.durationMs,
            message.errorMessage, message.leadId, message.sourceIp || "", new Date(message.createdAt)]);
        return message;
    }
    /** 建线索闭环：把报文与生成的线索关联起来 */
    async updateMessageLead(id, leadId) {
        await this.pool.query("UPDATE exchange_messages SET lead_id = ? WHERE id = ?", [leadId, id]);
    }
    async listMessages(teamId, filter = {}) {
        const conditions = ["team_id = ?"];
        const params = [teamId];
        if (filter.endpointId) {
            conditions.push("endpoint_id = ?");
            params.push(filter.endpointId);
        }
        if (filter.direction) {
            conditions.push("direction = ?");
            params.push(filter.direction);
        }
        if (filter.onlyFailed)
            conditions.push("status = 'failed'");
        const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
        const [rows] = await this.pool.query(`SELECT * FROM exchange_messages WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC LIMIT ${limit}`, params);
        return rows.map(mapMessage);
    }
    async getMessage(id, teamId) {
        const [rows] = await this.pool.query("SELECT * FROM exchange_messages WHERE id = ? AND team_id = ? LIMIT 1", [id, teamId]);
        return rows[0] ? mapMessage(rows[0]) : null;
    }
}
let activeExchangeRepository = null;
export function setExchangeRepository(repository) {
    activeExchangeRepository = repository;
}
export function getExchangeRepository() {
    return activeExchangeRepository;
}
