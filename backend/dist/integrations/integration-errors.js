export class IntegrationError extends Error {
    code;
    status;
    constructor(code, message, status = 400) {
        super(message);
        this.code = code;
        this.status = status;
        this.name = "IntegrationError";
    }
}
export function connectionStateConflict(message = "连接状态已变化，请刷新后重试") {
    return new IntegrationError("INTEGRATION_CONNECTION_STATE_CONFLICT", message, 409);
}
export function integrationNotFound(message = "集成对象不存在或无权访问") {
    return new IntegrationError("INTEGRATION_NOT_FOUND", message, 404);
}
