const connectionTransitions = {
    draft: new Set(["authorizing"]),
    authorizing: new Set(["pending_confirmation", "failed", "disconnected"]),
    pending_confirmation: new Set(["discovering", "disconnected"]),
    discovering: new Set(["pending_review", "failed"]),
    pending_review: new Set(["active", "paused"]),
    active: new Set(["degraded", "reauthorization_required", "paused", "disconnecting"]),
    degraded: new Set(["active", "reauthorization_required", "disconnecting"]),
    reauthorization_required: new Set(["authorizing", "disconnecting"]),
    paused: new Set(["active", "disconnecting"]),
    disconnecting: new Set(["disconnected"]),
    disconnected: new Set(),
    failed: new Set(["authorizing", "disconnected"])
};
export function isConnectionTransitionAllowed(from, to) {
    return connectionTransitions[from].has(to);
}
export function assertConnectionTransition(from, to) {
    if (!isConnectionTransitionAllowed(from, to)) {
        const error = new Error(`连接状态不能从 ${from} 变更为 ${to}`);
        Object.assign(error, { code: "INTEGRATION_CONNECTION_STATE_CONFLICT", status: 409 });
        throw error;
    }
}
export function assertConnectionScopeInvariant(connection) {
    if (!connection.ownerId || !connection.teamId || !connection.scopeId)
        throw new Error("连接范围字段不能为空");
    if (connection.scope === "personal" && connection.scopeId !== connection.ownerId) {
        throw new Error("个人连接的 scopeId 必须等于 ownerId");
    }
    if (connection.scope === "team" && connection.scopeId !== connection.teamId) {
        throw new Error("团队连接的 scopeId 必须等于 teamId");
    }
    if (connection.scope === "platform" && connection.scopeId !== "platform") {
        throw new Error("平台连接的 scopeId 必须为 platform");
    }
}
