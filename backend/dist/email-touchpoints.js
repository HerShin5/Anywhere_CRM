import { randomUUID } from "node:crypto";
import { normalizeMessageIdValue } from "./email-tracking.js";
export function recordCrmEmailTouchpoint(store, log, input) {
    const messageId = normalizeMessageIdValue(log.messageId);
    const requestId = input.requestId?.trim()
        || `email:${input.eventType}:${messageId}:${input.occurredAt}`;
    const existing = store.prospectTouchpoints.find((item) => item.ownerId === log.ownerId
        && item.requestId === requestId);
    if (existing)
        return existing;
    const touchpoint = {
        id: `ptp_${randomUUID()}`,
        teamId: log.teamId,
        ownerId: log.ownerId,
        prospectCandidateId: "",
        leadId: log.entityType === "lead" ? log.entityId : undefined,
        customerId: log.entityType === "customer" ? log.entityId : undefined,
        channel: "email",
        direction: input.direction,
        contactValue: input.contactValue?.trim() || log.to,
        subject: input.subject?.trim() || log.subject,
        content: input.content?.trim() || "",
        replyClassification: input.replyClassification,
        requestId,
        occurredAt: input.occurredAt,
        createdAt: new Date().toISOString(),
        messageId,
        eventType: input.eventType
    };
    store.prospectTouchpoints.unshift(touchpoint);
    return touchpoint;
}
