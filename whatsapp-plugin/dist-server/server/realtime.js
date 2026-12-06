import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Server as SocketServer } from "socket.io";
import { verifyCrmToken } from "./crm-auth.js";
export class RealtimeHub {
    socket;
    accountOwners = new Map();
    events = new EventEmitter();
    constructor(server, config) {
        this.socket = new SocketServer(server, {
            cors: { origin: config.webOrigin, credentials: true }
        });
        this.socket.use((socket, next) => {
            const header = socket.handshake.headers.authorization;
            const cookie = String(socket.handshake.headers.cookie || "").split(";").find((item) => item.trim().startsWith("gj_session="))?.split("=").slice(1).join("=") || "";
            let token = header?.startsWith("Bearer ") ? header.slice(7) : cookie;
            try {
                token = decodeURIComponent(token);
            }
            catch {
                token = "";
            }
            const identity = verifyCrmToken(config.crmJwtSecret, token);
            if (!identity) {
                next(new Error("CRM login required"));
                return;
            }
            socket.data.crmUserId = identity.userId;
            socket.join(`crm-owner:${identity.userId}`);
            next();
        });
    }
    registerAccountOwner(accountId, ownerUserId) {
        if (ownerUserId)
            this.accountOwners.set(accountId, ownerUserId);
    }
    publish(eventType, accountId, data) {
        const event = {
            eventId: randomUUID(),
            eventType,
            accountId,
            occurredAt: new Date().toISOString(),
            data
        };
        const owner = accountId ? this.accountOwners.get(accountId) : null;
        if (owner)
            this.socket.to(`crm-owner:${owner}`).emit("plugin:event", event);
        this.events.emit("plugin:event", event);
        return event;
    }
    async close() {
        this.socket.disconnectSockets(true);
        await new Promise((resolve) => {
            this.socket.close(() => resolve());
        });
    }
}
//# sourceMappingURL=realtime.js.map