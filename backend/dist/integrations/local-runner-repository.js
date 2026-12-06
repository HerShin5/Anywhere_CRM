const iso = (value) => value ? new Date(value).toISOString() : "";
const mysqlDate = (value) => new Date(value);
const jsonArray = (value) => {
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed.map(String) : [];
    }
    catch {
        return [];
    }
};
const jsonObject = (value) => {
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    }
    catch {
        return {};
    }
};
function mapPairing(row) {
    return {
        id: row.id, codeHash: row.code_hash, teamId: row.team_id, ownerId: row.owner_id,
        createdBy: row.created_by, deviceName: row.device_name, expiresAt: iso(row.expires_at),
        consumedAt: iso(row.consumed_at), runnerId: row.runner_id, createdAt: iso(row.created_at)
    };
}
function mapRunner(row) {
    return {
        id: row.id, teamId: row.team_id, ownerId: row.owner_id, displayName: row.display_name,
        status: row.runner_status, tokenHash: row.token_hash, tokenFingerprint: row.token_fingerprint,
        hostname: row.hostname, platform: row.platform_name, runnerVersion: row.runner_version,
        codexVersion: row.codex_version, workbuddyVersion: row.workbuddy_version || "",
        capabilities: jsonArray(row.capabilities_json),
        workspaces: jsonArray(row.workspaces_json), lastSeenAt: iso(row.last_seen_at),
        lastError: row.last_error, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
        revokedAt: iso(row.revoked_at)
    };
}
function mapTask(row) {
    return {
        id: row.id, runnerId: row.runner_id, teamId: row.team_id, ownerId: row.owner_id,
        createdBy: row.created_by, adapter: row.adapter === "workbuddy" ? "workbuddy" : "codex",
        prompt: row.prompt_text,
        workspace: row.workspace_path, executionMode: row.execution_mode,
        timeoutSeconds: Number(row.timeout_seconds), status: row.task_status,
        attemptCount: Number(row.attempt_count), leaseHash: row.lease_hash,
        leaseExpiresAt: iso(row.lease_expires_at), cancelRequestedAt: iso(row.cancel_requested_at),
        resultText: row.result_text || "", errorMessage: row.error_message || "",
        outputTruncated: Boolean(row.output_truncated), codexThreadId: row.codex_thread_id || "",
        createdAt: iso(row.created_at), queuedAt: iso(row.queued_at), startedAt: iso(row.started_at),
        finishedAt: iso(row.finished_at), updatedAt: iso(row.updated_at)
    };
}
function mapEvent(row) {
    return {
        id: Number(row.id), taskId: row.task_id, runnerId: row.runner_id, teamId: row.team_id,
        ownerId: row.owner_id, eventType: row.event_type, message: row.message,
        payload: jsonObject(row.payload_json), createdAt: iso(row.created_at)
    };
}
async function transaction(pool, work) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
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
function visibilitySql(visibility, field = "owner_id") {
    const ownerIds = visibility.ownerIds?.filter(Boolean) || [];
    return ownerIds.length
        ? { sql: `team_id=? AND ${field} IN (${ownerIds.map(() => "?").join(",")})`, params: [visibility.teamId, ...ownerIds] }
        : { sql: "team_id=?", params: [visibility.teamId] };
}
export class MysqlLocalRunnerRepository {
    pool;
    constructor(pool) {
        this.pool = pool;
    }
    async createPairing(pairing) {
        await this.pool.execute(`INSERT INTO integration_local_runner_pairings
       (id,code_hash,team_id,owner_id,created_by,device_name,expires_at,consumed_at,runner_id,created_at)
       VALUES (?,?,?,?,?,?,?,NULL,'',?)`, [pairing.id, pairing.codeHash, pairing.teamId, pairing.ownerId, pairing.createdBy,
            pairing.deviceName, mysqlDate(pairing.expiresAt), mysqlDate(pairing.createdAt)]);
    }
    async consumePairing(input) {
        return transaction(this.pool, async (connection) => {
            const [rows] = await connection.query(`SELECT * FROM integration_local_runner_pairings
         WHERE code_hash=? AND consumed_at IS NULL AND expires_at>NOW(3) LIMIT 1 FOR UPDATE`, [input.codeHash]);
            const pairing = rows[0];
            if (!pairing)
                return null;
            const runner = input.runner;
            await connection.execute(`INSERT INTO integration_local_runners
         (id,team_id,owner_id,display_name,runner_status,token_hash,token_fingerprint,hostname,
          platform_name,runner_version,codex_version,workbuddy_version,capabilities_json,workspaces_json,last_seen_at,
          last_error,created_at,updated_at,revoked_at)
         VALUES (?,?,?,?,'active',?,?,?,?,?,?,?,?,?,NOW(3),'',?,?,NULL)`, [runner.id, pairing.team_id, pairing.owner_id, runner.displayName, runner.tokenHash,
                runner.tokenFingerprint, runner.hostname, runner.platform, runner.runnerVersion,
                runner.codexVersion, runner.workbuddyVersion,
                JSON.stringify(runner.capabilities), JSON.stringify(runner.workspaces),
                mysqlDate(runner.createdAt), mysqlDate(runner.updatedAt)]);
            await connection.execute(`UPDATE integration_local_runner_pairings SET consumed_at=NOW(3),runner_id=? WHERE id=?`, [runner.id, pairing.id]);
            return mapPairing({ ...pairing, consumed_at: new Date(), runner_id: runner.id });
        });
    }
    async getRunner(id) {
        const [rows] = await this.pool.query("SELECT * FROM integration_local_runners WHERE id=? LIMIT 1", [id]);
        return rows[0] ? mapRunner(rows[0]) : null;
    }
    async listRunners(visibility) {
        const scoped = visibilitySql(visibility);
        const [rows] = await this.pool.query(`SELECT * FROM integration_local_runners WHERE ${scoped.sql} ORDER BY updated_at DESC LIMIT 100`, scoped.params);
        return rows.map(mapRunner);
    }
    async touchRunner(id, input) {
        const [result] = await this.pool.execute(`UPDATE integration_local_runners SET hostname=COALESCE(?,hostname),platform_name=COALESCE(?,platform_name),
       runner_version=COALESCE(?,runner_version),codex_version=COALESCE(?,codex_version),
       workbuddy_version=COALESCE(?,workbuddy_version),
       capabilities_json=COALESCE(?,capabilities_json),workspaces_json=COALESCE(?,workspaces_json),
       last_error=COALESCE(?,last_error),last_seen_at=NOW(3),updated_at=NOW(3)
       WHERE id=? AND runner_status='active'`, [input.hostname ?? null, input.platform ?? null, input.runnerVersion ?? null,
            input.codexVersion ?? null, input.workbuddyVersion ?? null,
            input.capabilities ? JSON.stringify(input.capabilities) : null,
            input.workspaces ? JSON.stringify(input.workspaces) : null, input.lastError ?? null, id]);
        return result.affectedRows === 1;
    }
    async revokeRunner(id) {
        const [result] = await this.pool.execute(`UPDATE integration_local_runners SET runner_status='revoked',revoked_at=NOW(3),updated_at=NOW(3)
       WHERE id=? AND runner_status='active'`, [id]);
        if (result.affectedRows) {
            await this.pool.execute(`UPDATE integration_local_runner_tasks SET task_status='cancelled',finished_at=NOW(3),updated_at=NOW(3),
         error_message='Runner 已解除配对' WHERE runner_id=? AND task_status IN ('queued','running','cancelling')`, [id]);
        }
        return result.affectedRows === 1;
    }
    async createTask(task) {
        await this.pool.execute(`INSERT INTO integration_local_runner_tasks
       (id,runner_id,team_id,owner_id,created_by,adapter,prompt_text,workspace_path,execution_mode,
        timeout_seconds,task_status,attempt_count,lease_hash,lease_expires_at,cancel_requested_at,
        result_text,error_message,output_truncated,codex_thread_id,created_at,queued_at,started_at,finished_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,'queued',0,'',NULL,NULL,'','',0,'',?,?,NULL,NULL,?)`, [task.id, task.runnerId, task.teamId, task.ownerId, task.createdBy, task.adapter,
            task.prompt, task.workspace, task.executionMode, task.timeoutSeconds,
            mysqlDate(task.createdAt), mysqlDate(task.queuedAt), mysqlDate(task.updatedAt)]);
    }
    async getTask(id) {
        const [rows] = await this.pool.query("SELECT * FROM integration_local_runner_tasks WHERE id=? LIMIT 1", [id]);
        return rows[0] ? mapTask(rows[0]) : null;
    }
    async listTasks(visibility, runnerId = "", limit = 100) {
        const scoped = visibilitySql(visibility);
        const [rows] = await this.pool.query(`SELECT * FROM integration_local_runner_tasks WHERE ${scoped.sql}${runnerId ? " AND runner_id=?" : ""}
       ORDER BY created_at DESC LIMIT ?`, [...scoped.params, ...(runnerId ? [runnerId] : []), Math.max(1, Math.min(200, limit))]);
        return rows.map(mapTask);
    }
    /**
     * 轻量任务摘要（健康检查用）：刻意不 SELECT *，避免把每行几十 KB 的 prompt_text /
     * result_text 全量拉回来——健康检查只要「谁在跑、谁刚失败」。
     */
    async listTaskBriefs(runnerId, limit = 8) {
        const [rows] = await this.pool.query(`SELECT id,adapter,task_status,error_message,LEFT(prompt_text,120) AS prompt_head,
              created_at,started_at,updated_at
       FROM integration_local_runner_tasks WHERE runner_id=? ORDER BY created_at DESC LIMIT ?`, [runnerId, Math.max(1, Math.min(50, limit))]);
        return rows.map((row) => ({
            id: row.id,
            adapter: (row.adapter === "workbuddy" ? "workbuddy" : "codex"),
            status: row.task_status,
            errorMessage: row.error_message || "",
            promptHead: row.prompt_head || "",
            createdAt: iso(row.created_at),
            startedAt: iso(row.started_at),
            updatedAt: iso(row.updated_at)
        }));
    }
    async countActiveTasks(runnerId) {
        const [rows] = await this.pool.query("SELECT COUNT(*) AS count FROM integration_local_runner_tasks WHERE runner_id=? AND task_status IN ('running','cancelling')", [runnerId]);
        return Number(rows[0]?.count || 0);
    }
    async recoverStaleTasks(runnerId = "") {
        await this.pool.execute(`UPDATE integration_local_runner_tasks
       SET task_status=IF(attempt_count<2,'queued','failed'),
           error_message=IF(attempt_count<2,'','Runner 心跳超时，任务未能完成'),
           lease_hash='',lease_expires_at=NULL,
           queued_at=IF(attempt_count<2,NOW(3),queued_at),
           finished_at=IF(attempt_count<2,NULL,NOW(3)),updated_at=NOW(3)
       WHERE task_status IN ('running','cancelling') AND lease_expires_at<NOW(3)${runnerId ? " AND runner_id=?" : ""}`, runnerId ? [runnerId] : []);
    }
    async claimTask(runnerId, leaseHash, leaseExpiresAt) {
        return transaction(this.pool, async (connection) => {
            const [runnerRows] = await connection.query("SELECT id FROM integration_local_runners WHERE id=? AND runner_status='active' LIMIT 1 FOR UPDATE", [runnerId]);
            if (!runnerRows[0])
                return null;
            const [activeRows] = await connection.query("SELECT COUNT(*) AS count FROM integration_local_runner_tasks WHERE runner_id=? AND task_status IN ('running','cancelling')", [runnerId]);
            if (Number(activeRows[0]?.count || 0) > 0)
                return null;
            const [rows] = await connection.query(`SELECT * FROM integration_local_runner_tasks
         WHERE runner_id=? AND task_status='queued' ORDER BY queued_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED`, [runnerId]);
            if (!rows[0])
                return null;
            const [result] = await connection.execute(`UPDATE integration_local_runner_tasks SET task_status='running',attempt_count=attempt_count+1,
         lease_hash=?,lease_expires_at=?,started_at=COALESCE(started_at,NOW(3)),updated_at=NOW(3)
         WHERE id=? AND task_status='queued'`, [leaseHash, mysqlDate(leaseExpiresAt), rows[0].id]);
            if (result.affectedRows !== 1)
                return null;
            const [claimed] = await connection.query("SELECT * FROM integration_local_runner_tasks WHERE id=? LIMIT 1", [rows[0].id]);
            return claimed[0] ? mapTask(claimed[0]) : null;
        });
    }
    async heartbeatTask(taskId, runnerId, leaseHash, leaseExpiresAt) {
        const [result] = await this.pool.execute(`UPDATE integration_local_runner_tasks SET lease_expires_at=?,updated_at=NOW(3)
       WHERE id=? AND runner_id=? AND lease_hash=? AND task_status IN ('running','cancelling')`, [mysqlDate(leaseExpiresAt), taskId, runnerId, leaseHash]);
        if (result.affectedRows !== 1)
            return { ok: false, cancelRequested: false };
        const [rows] = await this.pool.query("SELECT task_status,cancel_requested_at FROM integration_local_runner_tasks WHERE id=? LIMIT 1", [taskId]);
        return { ok: true, cancelRequested: rows[0]?.task_status === "cancelling" || Boolean(rows[0]?.cancel_requested_at) };
    }
    async completeTask(input) {
        const [result] = await this.pool.execute(`UPDATE integration_local_runner_tasks SET task_status=?,result_text=?,error_message=?,output_truncated=?,
       codex_thread_id=?,lease_hash='',lease_expires_at=NULL,finished_at=NOW(3),updated_at=NOW(3)
       WHERE id=? AND runner_id=? AND lease_hash=? AND task_status IN ('running','cancelling')`, [input.status, input.resultText, input.errorMessage, input.outputTruncated ? 1 : 0,
            input.codexThreadId, input.taskId, input.runnerId, input.leaseHash]);
        return result.affectedRows === 1;
    }
    async cancelTask(id) {
        await this.pool.execute(`UPDATE integration_local_runner_tasks
       SET finished_at=IF(task_status='queued',NOW(3),finished_at),
           task_status=IF(task_status='queued','cancelled','cancelling'),cancel_requested_at=NOW(3),updated_at=NOW(3)
       WHERE id=? AND task_status IN ('queued','running')`, [id]);
        return this.getTask(id);
    }
    async appendEvent(event) {
        await this.appendEvents([event]);
    }
    async appendEvents(events) {
        if (!events.length)
            return;
        const rows = events.slice(0, 50);
        await this.pool.execute(`INSERT INTO integration_local_runner_task_events
       (task_id,runner_id,team_id,owner_id,event_type,message,payload_json,created_at)
       VALUES ${rows.map(() => "(?,?,?,?,?,?,?,?)").join(",")}`, rows.flatMap((event) => [event.taskId, event.runnerId, event.teamId, event.ownerId, event.eventType,
            event.message, JSON.stringify(event.payload), mysqlDate(event.createdAt)]));
    }
    async listTaskEvents(taskId, limit = 200) {
        const [rows] = await this.pool.query(`SELECT * FROM integration_local_runner_task_events WHERE task_id=? ORDER BY id ASC LIMIT ?`, [taskId, Math.max(1, Math.min(500, limit))]);
        return rows.map(mapEvent);
    }
}
