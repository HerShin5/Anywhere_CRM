import mysql from "mysql2/promise";
import { mkdir } from "node:fs/promises";
import path from "node:path";
export function databaseTimestamp(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime()))
        throw new Error(`Invalid database timestamp: ${String(value)}`);
    return { kind: "database-timestamp", iso: date.toISOString() };
}
function isDatabaseTimestamp(value) {
    return Boolean(value &&
        typeof value === "object" &&
        value.kind === "database-timestamp" &&
        typeof value.iso === "string");
}
function postgresParams(params) {
    return params.map((value) => isDatabaseTimestamp(value) ? value.iso : value);
}
function mysqlParam(value) {
    return isDatabaseTimestamp(value) ? value.iso.replace("T", " ").replace(/Z$/u, "") : value;
}
class PgliteDatabase {
    client;
    kind = "pglite";
    constructor(client) {
        this.client = client;
    }
    async ready() {
        await this.client.waitReady;
    }
    async query(text, params = []) {
        const result = await this.client.query(text, postgresParams(params));
        return { rows: result.rows };
    }
    async exec(text) {
        await this.client.exec(text);
    }
    async transaction(callback) {
        return this.client.transaction(async (client) => callback({
            kind: this.kind,
            query: async (text, params = []) => {
                const result = await client.query(text, postgresParams(params));
                return { rows: result.rows };
            },
            exec: async (text) => {
                await client.exec(text);
            }
        }));
    }
    async close() {
        await this.client.close();
    }
}
class PostgresDatabase {
    pool;
    kind = "postgres";
    constructor(pool) {
        this.pool = pool;
    }
    async query(text, params = []) {
        const result = await this.pool.query(text, postgresParams(params));
        return { rows: result.rows, affectedRows: result.rowCount ?? undefined };
    }
    async exec(text) {
        await this.pool.query(text);
    }
    async transaction(callback) {
        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");
            const result = await callback({
                kind: this.kind,
                query: async (text, params = []) => {
                    const queryResult = await client.query(text, postgresParams(params));
                    return { rows: queryResult.rows, affectedRows: queryResult.rowCount ?? undefined };
                },
                exec: async (text) => {
                    await client.query(text);
                }
            });
            await client.query("COMMIT");
            return result;
        }
        catch (error) {
            await client.query("ROLLBACK");
            throw error;
        }
        finally {
            client.release();
        }
    }
    async close() {
        await this.pool.end();
    }
}
export function compileMysqlQuery(text, params = []) {
    const compiledParams = [];
    const compiledText = text
        .replace(/\$(\d+)(?:::[A-Za-z_][A-Za-z0-9_]*)?/gu, (_match, rawIndex) => {
        const index = Number(rawIndex) - 1;
        if (index < 0 || index >= params.length) {
            throw new Error(`Missing SQL parameter $${rawIndex}`);
        }
        compiledParams.push(mysqlParam(params[index]));
        return "?";
    })
        .replace(/::(?:text|integer|int|bigint)\b/giu, "")
        .replace(/\s+NULLS\s+LAST\b/giu, "");
    return { text: compiledText, params: compiledParams };
}
function mysqlRows(result) {
    if (Array.isArray(result))
        return { rows: result };
    const header = result;
    return { rows: [], affectedRows: header.affectedRows };
}
async function mysqlQuery(client, text, params) {
    const compiled = compileMysqlQuery(text, params);
    const [result] = await client.query(compiled.text, compiled.params);
    return mysqlRows(result);
}
class MysqlDatabase {
    pool;
    kind = "mysql";
    constructor(pool) {
        this.pool = pool;
    }
    async query(text, params = []) {
        return mysqlQuery(this.pool, text, params);
    }
    async exec(text) {
        await this.pool.query(text);
    }
    async transaction(callback) {
        const connection = await this.pool.getConnection();
        try {
            await connection.beginTransaction();
            const result = await callback({
                kind: this.kind,
                query: (text, params = []) => mysqlQuery(connection, text, params),
                exec: async (text) => {
                    await connection.query(text);
                }
            });
            await connection.commit();
            return result;
        }
        catch (error) {
            await connection.rollback();
            throw error;
        }
        finally {
            connection.release();
        }
    }
    async close() {
        await this.pool.end();
    }
}
function createMysqlPool(databaseUrl) {
    const url = new URL(databaseUrl);
    if (url.protocol !== "mysql:")
        throw new Error("DATABASE_URL must use the mysql protocol");
    const database = decodeURIComponent(url.pathname.replace(/^\//u, ""));
    if (!database)
        throw new Error("DATABASE_URL must include a MySQL database name");
    const sslMode = url.searchParams.get("ssl-mode")?.toUpperCase();
    return mysql.createPool({
        host: url.hostname,
        port: url.port ? Number(url.port) : 3306,
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        charset: "utf8mb4",
        timezone: "Z",
        dateStrings: true,
        typeCast: (field, next) => {
            if (field.type === "DATETIME" || field.type === "TIMESTAMP") {
                const value = field.string();
                return value ? new Date(`${value.replace(" ", "T")}Z`).toISOString() : null;
            }
            return next();
        },
        supportBigNumbers: true,
        bigNumberStrings: true,
        ssl: sslMode && sslMode !== "DISABLED" ? {} : undefined
    });
}
export async function createDatabase(config) {
    if (config.databaseClient === "mysql") {
        return new MysqlDatabase(createMysqlPool(config.databaseUrl));
    }
    if (config.databaseClient === "postgres") {
        const pg = (await import("pg")).default;
        return new PostgresDatabase(new pg.Pool({ connectionString: config.databaseUrl }));
    }
    await mkdir(path.dirname(config.pglitePath), { recursive: true });
    const { PGlite } = await import("@electric-sql/pglite");
    const database = new PgliteDatabase(new PGlite(config.pglitePath));
    await database.ready();
    return database;
}
//# sourceMappingURL=database.js.map