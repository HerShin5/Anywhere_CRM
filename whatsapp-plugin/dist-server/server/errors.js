export class DomainError extends Error {
    code;
    httpStatus;
    constructor(code, httpStatus, message) {
        super(message);
        this.code = code;
        this.httpStatus = httpStatus;
        this.name = "DomainError";
    }
}
//# sourceMappingURL=errors.js.map