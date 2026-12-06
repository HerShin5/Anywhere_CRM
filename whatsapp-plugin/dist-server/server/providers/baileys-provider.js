import { Browsers, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, getContentType, jidNormalizedUser, makeWASocket, normalizeMessageContent } from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent } from "undici";
import { isE164PhoneNumber } from "../../shared/types.js";
import { detectLanguage } from "../services/translation.js";
import { MAX_VOICE_BYTES } from "../services/voice-message-service.js";
import { createEncryptedAuthState } from "./baileys-auth-store.js";
function phoneFromJid(jid) {
    if (!jid.endsWith("@s.whatsapp.net"))
        return null;
    const user = jid.split("@")[0].split(":")[0].replace(/\D/gu, "");
    const phone = user ? `+${user}` : "";
    return isE164PhoneNumber(phone) ? phone : null;
}
function phoneJidFromCandidates(...candidates) {
    for (const candidate of candidates) {
        if (!candidate)
            continue;
        const normalized = jidNormalizedUser(candidate);
        if (phoneFromJid(normalized))
            return normalized;
    }
    return null;
}
function shouldIgnoreJid(jid) {
    return jid.endsWith("@g.us") || jid === "status@broadcast" || jid.endsWith("@broadcast") || jid.endsWith("@newsletter");
}
function textFromMessage(message) {
    const content = normalizeMessageContent(message.message);
    const contentType = getContentType(content);
    if (!content || !contentType)
        return null;
    if (content.conversation)
        return { body: content.conversation, type: "text" };
    if (content.extendedTextMessage?.text)
        return { body: content.extendedTextMessage.text, type: "text" };
    if (content.imageMessage)
        return { body: content.imageMessage.caption ?? "[图片]", type: "image" };
    if (content.videoMessage)
        return { body: content.videoMessage.caption ?? "[视频]", type: "file" };
    if (content.documentMessage)
        return { body: content.documentMessage.fileName ?? content.documentMessage.caption ?? "[文件]", type: "file" };
    if (content.audioMessage)
        return { body: "[语音消息]", type: "audio" };
    if (content.buttonsResponseMessage?.selectedDisplayText) {
        return { body: content.buttonsResponseMessage.selectedDisplayText, type: "text" };
    }
    if (content.listResponseMessage?.title)
        return { body: content.listResponseMessage.title, type: "text" };
    return null;
}
function statusFromBaileys(value) {
    if (value === undefined || value === null)
        return "unknown";
    if (value >= 4)
        return "read";
    if (value === 3)
        return "delivered";
    if (value === 2 || value === 1)
        return "accepted";
    return "unknown";
}
class ConnectionCancelledError extends Error {
    constructor(message = "Baileys connection was cancelled") {
        super(message);
        this.name = "ConnectionCancelledError";
    }
}
export class BaileysProvider {
    repository;
    encryption;
    realtime;
    translation;
    voiceMessage;
    sockets = new Map();
    connected = new Set();
    connecting = new Set();
    inFlightConnections = new Map();
    cancelledConnections = new Set();
    connectionUpdateQueues = new Map();
    pendingSends = new Map();
    retryAttempts = new Map();
    retryTimers = new Map();
    logger = pino({ level: "silent" });
    proxyAgent;
    fetchDispatcher;
    shuttingDown = false;
    shutdownPromise;
    constructor(repository, encryption, realtime, translation, config, 
    /**
     * 语音转文字服务（可选）。不传时语音消息保持老行为（`[语音消息]` 占位），
     * 测试里构造 provider 不用改；app.ts 正常启动时传入。
     */
    voiceMessage) {
        this.repository = repository;
        this.encryption = encryption;
        this.realtime = realtime;
        this.translation = translation;
        this.voiceMessage = voiceMessage;
        if (config.baileysProxyUrl) {
            this.proxyAgent = new HttpsProxyAgent(config.baileysProxyUrl);
            this.fetchDispatcher = new ProxyAgent(config.baileysProxyUrl);
        }
    }
    connect(accountId) {
        if (this.shuttingDown) {
            return Promise.reject(new ConnectionCancelledError("Baileys provider is shutting down"));
        }
        const pending = this.inFlightConnections.get(accountId);
        if (pending)
            return pending;
        if (this.sockets.has(accountId))
            return Promise.resolve();
        this.cancelledConnections.delete(accountId);
        this.connecting.add(accountId);
        let tracked;
        tracked = this.connectOnce(accountId).finally(() => {
            this.connecting.delete(accountId);
            if (this.inFlightConnections.get(accountId) === tracked) {
                this.inFlightConnections.delete(accountId);
            }
        });
        this.inFlightConnections.set(accountId, tracked);
        return tracked;
    }
    async connectOnce(accountId) {
        const account = await this.repository.getAccount(accountId);
        this.throwIfConnectionCancelled(accountId);
        if (!account || account.provider !== "baileys")
            throw new Error("Baileys account not found");
        if (!account.riskAccepted)
            throw new Error("Non-official channel risk must be accepted before connecting");
        const connecting = await this.repository.updateAccountStatus(accountId, "connecting");
        this.throwIfConnectionCancelled(accountId);
        this.realtime.publish("account.connection.changed", accountId, connecting);
        let socket;
        try {
            const { state, saveCreds } = await createEncryptedAuthState(accountId, this.repository, this.encryption);
            this.throwIfConnectionCancelled(accountId);
            const requestOptions = this.fetchDispatcher
                ? { dispatcher: this.fetchDispatcher }
                : undefined;
            const { version } = await fetchLatestBaileysVersion(requestOptions);
            this.throwIfConnectionCancelled(accountId);
            const currentAccount = await this.repository.getAccount(accountId);
            this.throwIfConnectionCancelled(accountId);
            if (!currentAccount)
                throw new ConnectionCancelledError("Baileys account was removed while connecting");
            socket = makeWASocket({
                auth: state,
                version,
                logger: this.logger,
                browser: Browsers.macOS("CRM Plugin"),
                syncFullHistory: true,
                markOnlineOnConnect: false,
                generateHighQualityLinkPreview: false,
                ...(this.proxyAgent ? { agent: this.proxyAgent, fetchAgent: this.proxyAgent } : {}),
                ...(requestOptions ? { options: requestOptions } : {})
            });
            this.throwIfConnectionCancelled(accountId);
            const activeSocket = socket;
            this.sockets.set(accountId, activeSocket);
            activeSocket.ev.on("creds.update", saveCreds);
            activeSocket.ev.on("connection.update", (update) => this.enqueueConnectionUpdate(accountId, activeSocket, update));
            activeSocket.ev.on("contacts.upsert", (contacts) => this.runProviderEvent(accountId, "contacts.upsert", () => this.handleContacts(accountId, contacts)));
            activeSocket.ev.on("contacts.update", (contacts) => this.runProviderEvent(accountId, "contacts.update", () => this.handleContacts(accountId, contacts)));
            activeSocket.ev.on("messaging-history.set", (history) => {
                this.runProviderEvent(accountId, "messaging-history.contacts", () => this.handleContacts(accountId, history.contacts));
                this.runProviderEvent(accountId, "messaging-history.messages", () => this.handleMessages(accountId, history.messages));
            });
            activeSocket.ev.on("messages.upsert", ({ messages }) => this.runProviderEvent(accountId, "messages.upsert", () => this.handleMessages(accountId, messages)));
            activeSocket.ev.on("messages.update", (updates) => {
                this.runProviderEvent(accountId, "messages.update", () => Promise.all(updates.map(async (update) => {
                    if (!update.key.id || update.update.status === undefined)
                        return;
                    const existing = await this.repository.findMessageByIdempotency(accountId, update.key.id);
                    if (!existing)
                        return;
                    const message = await this.repository.updateMessageStatusMonotonic(existing.id, statusFromBaileys(update.update.status));
                    this.realtime.publish("message.status.changed", accountId, message);
                })).then(() => undefined));
            });
        }
        catch (error) {
            if (socket) {
                if (this.sockets.get(accountId) === socket)
                    this.sockets.delete(accountId);
                socket.end(new Error("Connection cancelled before initialization completed"));
            }
            if (error instanceof ConnectionCancelledError || this.isConnectionCancelled(accountId))
                throw error;
            const reason = error instanceof Error ? error.message : "Unable to connect";
            const failed = await this.repository.updateAccountStatus(accountId, "degraded", { error: reason });
            this.throwIfConnectionCancelled(accountId);
            this.realtime.publish("account.connection.changed", accountId, failed);
            this.sockets.delete(accountId);
            throw error;
        }
    }
    async disconnect(accountId, logout) {
        this.cancelledConnections.add(accountId);
        const timer = this.retryTimers.get(accountId);
        if (timer)
            clearTimeout(timer);
        this.retryTimers.delete(accountId);
        this.retryAttempts.delete(accountId);
        const socket = this.sockets.get(accountId);
        this.sockets.delete(accountId);
        this.connected.delete(accountId);
        let logoutError = null;
        if (socket) {
            try {
                if (logout)
                    await socket.logout();
                else
                    socket.end(new Error("Disconnected by operator"));
            }
            catch (error) {
                logoutError = error instanceof Error ? error.message : "Remote logout failed";
                socket.end(new Error("Local session closed after remote logout failure"));
                this.publishProviderError(accountId, "logout", error);
            }
        }
        if (logout)
            await this.repository.deleteSessionValue(accountId);
        const updated = await this.repository.updateAccountStatus(accountId, "logged_out", { error: logoutError });
        this.realtime.publish("account.connection.changed", accountId, updated);
    }
    async sendMessage(command) {
        const sendKey = `${command.accountId}:${command.clientMessageId}`;
        const pending = this.pendingSends.get(sendKey);
        if (pending)
            return pending;
        const task = this.sendMessageOnce(command);
        this.pendingSends.set(sendKey, task);
        try {
            return await task;
        }
        finally {
            if (this.pendingSends.get(sendKey) === task)
                this.pendingSends.delete(sendKey);
        }
    }
    async sendMedia(command) {
        const sendKey = `${command.accountId}:${command.clientMessageId}`;
        const pending = this.pendingSends.get(sendKey);
        if (pending)
            return pending;
        const task = this.sendMediaOnce(command);
        this.pendingSends.set(sendKey, task);
        try {
            return await task;
        }
        finally {
            if (this.pendingSends.get(sendKey) === task)
                this.pendingSends.delete(sendKey);
        }
    }
    async sendMediaOnce(command) {
        const account = await this.repository.getAccount(command.accountId);
        const conversation = await this.repository.getConversation(command.conversationId);
        const socket = this.sockets.get(command.accountId);
        if (!account || account.status !== "connected" || !socket)
            throw new Error("Selected account is not connected");
        if (!conversation || conversation.accountId !== command.accountId)
            throw new Error("Account and conversation do not match");
        const existing = await this.repository.findMessageByIdempotency(command.accountId, undefined, command.clientMessageId);
        if (existing)
            return existing;
        const body = command.caption || command.fileName;
        const message = await this.repository.createMessage({
            accountId: command.accountId,
            conversationId: command.conversationId,
            clientMessageId: command.clientMessageId,
            direction: "outbound",
            messageType: command.kind,
            body,
            status: "sending",
            sourceLanguage: command.caption ? detectLanguage(command.caption) : null,
            media: { fileName: command.fileName, mimeType: command.mimeType, sizeBytes: command.buffer.byteLength }
        });
        this.realtime.publish("message.accepted", command.accountId, message);
        const content = command.kind === "image"
            ? { image: command.buffer, caption: command.caption || undefined, mimetype: command.mimeType }
            : command.kind === "video"
                ? { video: command.buffer, caption: command.caption || undefined, mimetype: command.mimeType, fileName: command.fileName }
                : { document: command.buffer, caption: command.caption || undefined, mimetype: command.mimeType, fileName: command.fileName };
        try {
            const result = await socket.sendMessage(conversation.providerConversationId, content);
            const accepted = await this.repository.updateMessageStatus(message.id, "accepted", result?.key.id ?? undefined);
            this.realtime.publish("message.status.changed", command.accountId, accepted);
            return accepted;
        }
        catch (error) {
            const failed = await this.repository.updateMessageStatus(message.id, "failed");
            this.realtime.publish("message.status.changed", command.accountId, failed);
            throw error;
        }
    }
    async revokeMessage(accountId, messageId) {
        const account = await this.repository.getAccount(accountId);
        const message = await this.repository.getMessage(messageId);
        const conversation = message ? await this.repository.getConversation(message.conversationId) : null;
        const socket = this.sockets.get(accountId);
        if (!account || account.status !== "connected" || !socket)
            throw new Error("Selected account is not connected");
        if (!message || !conversation || message.accountId !== accountId || conversation.accountId !== accountId)
            throw new Error("Message not found");
        if (message.direction !== "outbound" || !message.providerMessageId)
            throw new Error("Only sent messages can be revoked");
        if (message.revokedAt)
            return message;
        await socket.sendMessage(conversation.providerConversationId, {
            delete: {
                remoteJid: conversation.providerConversationId,
                fromMe: true,
                id: message.providerMessageId
            }
        });
        const revoked = await this.repository.markMessageRevoked(message.id);
        this.realtime.publish("message.revoked", accountId, revoked);
        return revoked;
    }
    async sendMessageOnce(command) {
        const account = await this.repository.getAccount(command.accountId);
        const conversation = await this.repository.getConversation(command.conversationId);
        const socket = this.sockets.get(command.accountId);
        if (!account || account.status !== "connected" || !socket)
            throw new Error("Selected account is not connected");
        if (!conversation || conversation.accountId !== command.accountId)
            throw new Error("Account and conversation do not match");
        const existing = await this.repository.findMessageByIdempotency(command.accountId, undefined, command.clientMessageId);
        if (existing)
            return existing;
        const message = await this.repository.createMessage({
            accountId: command.accountId,
            conversationId: command.conversationId,
            clientMessageId: command.clientMessageId,
            direction: "outbound",
            body: command.body,
            status: "sending",
            sourceLanguage: detectLanguage(command.body)
        });
        this.realtime.publish("message.accepted", command.accountId, message);
        try {
            const result = await socket.sendMessage(conversation.providerConversationId, { text: command.body });
            const accepted = await this.repository.updateMessageStatus(message.id, "accepted", result?.key.id ?? undefined);
            this.realtime.publish("message.status.changed", command.accountId, accepted);
            this.processTranslation(command.accountId, accepted);
            return accepted;
        }
        catch (error) {
            const failed = await this.repository.updateMessageStatus(message.id, "failed");
            this.realtime.publish("message.status.changed", command.accountId, failed);
            throw error;
        }
    }
    async syncContacts(accountId) {
        if (!this.sockets.has(accountId))
            throw new Error("Account is not connected");
        const contacts = await this.repository.listContacts(accountId);
        this.realtime.publish("contact.sync.progress", accountId, {
            status: "completed",
            count: contacts.length,
            note: "Baileys contacts are synchronized from WhatsApp history and contact events"
        });
        return { count: contacts.length };
    }
    async resolveContactAddress(accountId, phone) {
        const account = await this.repository.getAccount(accountId);
        const socket = this.sockets.get(accountId);
        if (!account || account.provider !== "baileys")
            throw new Error("Baileys account not found");
        if (account.status !== "connected" || !socket)
            throw new Error("Selected account is not connected");
        if (!isE164PhoneNumber(phone))
            return null;
        const matches = await socket.onWhatsApp(phone);
        const match = matches?.find((item) => item.exists);
        if (!match)
            return null;
        return phoneJidFromCandidates(match.jid) ?? `${phone.slice(1)}@s.whatsapp.net`;
    }
    activeConnectionCount() {
        return this.connected.size;
    }
    shutdown() {
        if (this.shutdownPromise)
            return this.shutdownPromise;
        this.shutdownPromise = this.shutdownOnce();
        return this.shutdownPromise;
    }
    async shutdownOnce() {
        this.shuttingDown = true;
        for (const accountId of this.connecting)
            this.cancelledConnections.add(accountId);
        for (const accountId of this.sockets.keys())
            this.cancelledConnections.add(accountId);
        for (const timer of this.retryTimers.values())
            clearTimeout(timer);
        this.retryTimers.clear();
        await Promise.allSettled([...this.inFlightConnections.values()]);
        for (const socket of this.sockets.values())
            socket.end(new Error("Service shutdown"));
        await Promise.allSettled([...this.connectionUpdateQueues.values()]);
        this.sockets.clear();
        this.connected.clear();
        this.connectionUpdateQueues.clear();
        this.pendingSends.clear();
        this.proxyAgent?.destroy();
        await this.fetchDispatcher?.close();
        this.cancelledConnections.clear();
    }
    enqueueConnectionUpdate(accountId, socket, update) {
        const previous = this.connectionUpdateQueues.get(accountId) ?? Promise.resolve();
        const next = previous
            .catch(() => undefined)
            .then(() => this.handleConnectionUpdate(accountId, socket, update))
            .catch((error) => this.publishProviderError(accountId, "connection.update", error));
        this.connectionUpdateQueues.set(accountId, next);
        void next.finally(() => {
            if (this.connectionUpdateQueues.get(accountId) === next)
                this.connectionUpdateQueues.delete(accountId);
        });
    }
    runProviderEvent(accountId, event, handler) {
        void handler().catch((error) => this.publishProviderError(accountId, event, error));
    }
    publishProviderError(accountId, event, error) {
        const message = error instanceof Error ? error.message : "Unknown provider event error";
        this.realtime.publish("provider.event.failed", accountId, { provider: "baileys", event, error: message });
    }
    isConnectionCancelled(accountId) {
        return this.shuttingDown || this.cancelledConnections.has(accountId);
    }
    throwIfConnectionCancelled(accountId) {
        if (this.isConnectionCancelled(accountId))
            throw new ConnectionCancelledError();
    }
    processTranslation(accountId, message) {
        void this.translation
            .processIncoming(message)
            .catch(() => this.realtime.publish("provider.event.failed", accountId, {
            provider: "baileys",
            event: "translation.processIncoming",
            error: "Automatic translation failed"
        }));
    }
    async handleConnectionUpdate(accountId, socket, update) {
        if (this.shuttingDown || this.cancelledConnections.has(accountId) || this.sockets.get(accountId) !== socket)
            return;
        if (update.qr) {
            const qrDataUrl = await QRCode.toDataURL(update.qr, { width: 320, margin: 1 });
            if (this.isConnectionCancelled(accountId) || this.sockets.get(accountId) !== socket)
                return;
            const waiting = await this.repository.updateAccountStatus(accountId, "waiting_qr", { qrDataUrl });
            if (this.isConnectionCancelled(accountId) || this.sockets.get(accountId) !== socket)
                return;
            this.realtime.publish("account.qr.updated", accountId, waiting);
        }
        if (update.connection === "open") {
            this.retryAttempts.delete(accountId);
            const phone = socket.user?.id ? phoneFromJid(jidNormalizedUser(socket.user.id)) : null;
            if (phone) {
                const activeConflict = await this.repository.findActiveAccountByPhone(phone, accountId);
                if (this.isConnectionCancelled(accountId) || this.sockets.get(accountId) !== socket)
                    return;
                if (activeConflict) {
                    this.sockets.delete(accountId);
                    this.connected.delete(accountId);
                    socket.end(new Error("WhatsApp number is active on another channel account"));
                    const blocked = await this.repository.updateAccountStatus(accountId, "degraded", {
                        phone,
                        error: `This WhatsApp number is already active on account “${activeConflict.name}”; pause that account before switching channels`
                    });
                    if (this.isConnectionCancelled(accountId))
                        return;
                    this.realtime.publish("account.connection.changed", accountId, blocked);
                    return;
                }
            }
            this.connected.add(accountId);
            const connected = await this.repository.updateAccountStatus(accountId, "connected", { phone, qrDataUrl: null });
            if (this.isConnectionCancelled(accountId) || this.sockets.get(accountId) !== socket)
                return;
            this.realtime.publish("account.connection.changed", accountId, connected);
            return;
        }
        if (update.connection !== "close")
            return;
        this.sockets.delete(accountId);
        this.connected.delete(accountId);
        if (this.shuttingDown)
            return;
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
            await this.repository.deleteSessionValue(accountId);
            const loggedOut = await this.repository.updateAccountStatus(accountId, "logged_out", { error: "WhatsApp logged out this linked device" });
            this.realtime.publish("account.connection.changed", accountId, loggedOut);
            return;
        }
        const reconnecting = await this.repository.updateAccountStatus(accountId, "reconnecting", {
            error: `Connection closed${statusCode ? ` (${statusCode})` : ""}`
        });
        this.realtime.publish("account.connection.changed", accountId, reconnecting);
        this.scheduleReconnect(accountId);
    }
    scheduleReconnect(accountId) {
        if (this.shuttingDown || this.cancelledConnections.has(accountId) || this.retryTimers.has(accountId))
            return;
        const attempt = (this.retryAttempts.get(accountId) ?? 0) + 1;
        this.retryAttempts.set(accountId, attempt);
        const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
        const timer = setTimeout(() => {
            this.retryTimers.delete(accountId);
            void this.connect(accountId).catch(() => this.scheduleReconnect(accountId));
        }, delay);
        timer.unref();
        this.retryTimers.set(accountId, timer);
    }
    async handleContacts(accountId, contacts) {
        for (const item of contacts) {
            const jid = phoneJidFromCandidates(item.phoneNumber, item.id);
            if (!jid || shouldIgnoreJid(jid))
                continue;
            const phone = phoneFromJid(jid);
            if (!phone)
                continue;
            const contact = await this.repository.upsertContact({
                accountId,
                providerContactId: jid,
                displayName: item.name ?? item.notify ?? item.verifiedName,
                phone,
                avatarUrl: item.imgUrl === "changed" ? undefined : item.imgUrl,
                source: "baileys",
                origin: "whatsapp_sync"
            });
            this.realtime.publish("contact.upserted", accountId, contact);
        }
    }
    async handleMessages(accountId, messages) {
        for (const item of messages) {
            const remoteJid = phoneJidFromCandidates(item.key.remoteJidAlt, item.key.remoteJid);
            if (!remoteJid || shouldIgnoreJid(remoteJid) || !item.key.id)
                continue;
            const content = textFromMessage(item);
            if (!content)
                continue;
            const phone = phoneFromJid(remoteJid);
            if (!phone)
                continue;
            const contact = await this.repository.upsertContact({
                accountId,
                providerContactId: remoteJid,
                displayName: item.pushName,
                phone,
                source: "baileys",
                origin: item.key.fromMe ? "whatsapp_sync" : "inbound_message"
            });
            const conversation = await this.repository.upsertConversation({
                accountId,
                contactId: contact.id,
                providerConversationId: remoteJid
            });
            const timestamp = item.messageTimestamp ? new Date(Number(item.messageTimestamp) * 1000).toISOString() : undefined;
            // 入站语音：下载原音频 → 本机 whisper 转文字 → 正文用转写结果落库。
            // 转写失败/未配置时落回 `[语音消息]`（老行为），消息本身绝不丢；
            // 翻译、自动聊兜底扫描读的都是落库后的 body，转写文本天然进 AI 流程。
            let body = content.body;
            let sourceLanguage = content.type === "text" ? detectLanguage(content.body) : null;
            let voiceMedia = null;
            let voiceStorageKey = null;
            let voiceExpiresAt = null;
            if (content.type === "audio" && !item.key.fromMe && this.voiceMessage) {
                try {
                    const audio = await downloadMediaMessage(item, "buffer", {});
                    if (audio && audio.length > 0 && audio.length <= MAX_VOICE_BYTES) {
                        // 保留策略：只有 days 模式才存原始语音（immediate 模式要求不留本地副本）。
                        const account = await this.repository.getAccount(accountId);
                        const policy = await this.repository.getMediaRetentionPolicy(account?.ownerUserId ?? undefined);
                        if (policy.mode === "days") {
                            const stored = await this.voiceMessage.storeVoiceNote(audio, "voice.ogg");
                            voiceStorageKey = stored.storageKey;
                            voiceExpiresAt = new Date(Date.now() + policy.days * 86_400_000).toISOString();
                            voiceMedia = { fileName: "voice.ogg", mimeType: "audio/ogg", sizeBytes: stored.sizeBytes };
                        }
                        const transcript = await this.voiceMessage.transcribeVoiceNote(audio);
                        if (transcript?.text) {
                            body = transcript.text;
                            sourceLanguage = detectLanguage(transcript.text);
                        }
                    }
                }
                catch {
                    // 下载/转码/转写任一步失败都静默落回占位文本，不阻塞消息落库。
                }
            }
            const message = await this.repository.createMessage({
                accountId,
                conversationId: conversation.id,
                providerMessageId: item.key.id,
                direction: item.key.fromMe ? "outbound" : "inbound",
                messageType: content.type,
                body,
                status: item.key.fromMe ? statusFromBaileys(item.status) : "delivered",
                sourceLanguage,
                occurredAt: timestamp,
                ...(voiceMedia ? { media: voiceMedia } : {})
            });
            if (voiceStorageKey && voiceExpiresAt) {
                await this.repository.updateMessageMediaStorage(message.id, voiceStorageKey, voiceExpiresAt);
            }
            this.realtime.publish(item.key.fromMe ? "message.accepted" : "message.received", accountId, message);
            if (!item.key.fromMe) {
                const accountOwner = await this.repository.getAccount(accountId);
                const preference = await this.repository.getTranslationPreference(accountOwner?.ownerUserId ?? undefined);
                if (preference.crmAutoCreate && !contact.crmContactId) {
                    const crmContact = await this.repository.createCrmContact(contact.id);
                    this.realtime.publish("crm.contact.created", accountId, crmContact);
                }
            }
            this.processTranslation(accountId, message);
        }
    }
}
//# sourceMappingURL=baileys-provider.js.map