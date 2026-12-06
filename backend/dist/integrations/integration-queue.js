import { Queue } from "bullmq";
function redisConnectionOptions(redisUrl) {
    const url = new URL(redisUrl);
    if (!new Set(["redis:", "rediss:"]).has(url.protocol))
        throw new Error("REDIS_URL 格式无效");
    return {
        host: url.hostname,
        port: Number(url.port || (url.protocol === "rediss:" ? 6380 : 6379)),
        username: decodeURIComponent(url.username || "default"),
        password: url.password ? decodeURIComponent(url.password) : undefined,
        db: Number(url.pathname.slice(1) || 0),
        tls: url.protocol === "rediss:" ? {} : undefined,
        maxRetriesPerRequest: null
    };
}
export class BullMqIntegrationQueueDispatcher {
    control;
    toolCalls;
    events;
    constructor(redisUrl) {
        const connection = redisConnectionOptions(redisUrl);
        this.control = new Queue("goodjob:integration:control", { connection });
        this.toolCalls = new Queue("goodjob:integration:tool-calls", { connection });
        this.events = new Queue("goodjob:integration:events", { connection });
    }
    async ready() {
        await Promise.all([this.control.waitUntilReady(), this.toolCalls.waitUntilReady(), this.events.waitUntilReady()]);
    }
    async enqueueDiscovery(connectionId, mode) {
        await this.control.add("discover", { kind: "discover", connectionId, mode }, { jobId: `discover-${connectionId}-${mode}`, removeOnComplete: 100, removeOnFail: 500, attempts: 3, backoff: { type: "exponential", delay: 1_000 } });
    }
    async enqueueAuthorizationPrepare(transactionId) {
        await this.control.add("oauth-prepare", { kind: "oauth-prepare", transactionId }, { jobId: `oauth-prepare-${transactionId}`, removeOnComplete: 100, removeOnFail: 500, attempts: 3, backoff: { type: "exponential", delay: 1_000 } });
    }
    async enqueueAuthorizationComplete(transactionId) {
        await this.control.add("oauth-complete", { kind: "oauth-complete", transactionId }, { jobId: `oauth-complete-${transactionId}`, removeOnComplete: 100, removeOnFail: 500, attempts: 3, backoff: { type: "exponential", delay: 1_000 } });
    }
    async enqueueCredentialRevoke(connectionId) {
        await this.control.add("credential-revoke", { kind: "credential-revoke", connectionId }, { jobId: `credential-revoke-${connectionId}`, removeOnComplete: 100, removeOnFail: 500, attempts: 3, backoff: { type: "exponential", delay: 1_000 } });
    }
    async enqueueDisconnect(connectionId) {
        await this.control.add("disconnect", { kind: "disconnect", connectionId }, { jobId: `disconnect-${connectionId}`, removeOnComplete: 100, removeOnFail: 500, attempts: 5, backoff: { type: "exponential", delay: 2_000 } });
    }
    async enqueueWebhookSync(connectionId) {
        const bucket = Math.floor(Date.now() / 300_000);
        await this.control.add("webhook-sync", { kind: "webhook-sync", connectionId }, { jobId: `webhook-sync-${connectionId}-${bucket}`, removeOnComplete: 100, removeOnFail: 500, attempts: 5, backoff: { type: "exponential", delay: 2_000 } });
    }
    async enqueueTerminate(connectionId) {
        await this.control.add("terminate", { kind: "terminate", connectionId }, { jobId: `terminate-${connectionId}`, removeOnComplete: 100, removeOnFail: 500, attempts: 3 });
    }
    async enqueueToolCall(callId) {
        await this.toolCalls.add("read-tool", { callId }, { jobId: callId, removeOnComplete: 500, removeOnFail: 1_000, attempts: 1 });
    }
    async enqueueWebhookEvent(eventId) {
        await this.events.add("webhook-event", { eventId }, { jobId: eventId, removeOnComplete: 500, removeOnFail: 1_000, attempts: 5, backoff: { type: "exponential", delay: 2_000 } });
    }
    async close() {
        await Promise.allSettled([this.control.close(), this.toolCalls.close(), this.events.close()]);
    }
}
