import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  decryptAesGcmWithFallback,
  derivedLabelKey,
  labelKeyAttempts
} from "./legacy-cipher-compat.js";

interface ProviderCredentialContext {
  id: string;
  providerId: string;
  ownerId: string;
  teamId: string;
}

interface ProviderConfiguration {
  apiKey: string;
  baseUrl: string;
}

interface AiModelCredentialContext {
  id: string;
  provider: string;
  ownerId: string;
  teamId: string;
}

interface ProviderResponseCacheContext {
  id: string;
  providerId: string;
  providerVersion: string;
  requestFingerprint: string;
  licenseScope: string;
}

interface MailCredentialContext {
  id: string;
  teamId: string;
  kind: "smtp" | "imap" | "dkim";
}

const DEVELOPMENT_FALLBACK_SECRET = randomBytes(48).toString("base64url");

function credentialSecret() {
  const configured = process.env.PROVIDER_CREDENTIAL_KEY?.trim();
  if (configured && configured.length >= 32) return configured;
  if (configured) throw new Error("PROVIDER_CREDENTIAL_KEY 必须至少包含 32 个字符");
  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置至少 32 个字符的 PROVIDER_CREDENTIAL_KEY");
  }
  // P2-23 FIX (2026-12-06): Removed JWT_SECRET/DATABASE_URL fallback.
  // Previously, these keys were reused for encryption, meaning a leak of one
  // would compromise all. Now only dedicated keys or dev fallback are allowed.
  return DEVELOPMENT_FALLBACK_SECRET;
}

function encryptionKey() {
  return createHash("sha256").update(credentialSecret()).digest();
}

function decryptLabelled(
  label: string,
  aad: Buffer,
  ivValue: string,
  tagValue: string,
  payloadValue: string
) {
  return decryptAesGcmWithFallback({
    iv: Buffer.from(ivValue, "base64url"),
    tag: Buffer.from(tagValue, "base64url"),
    payload: Buffer.from(payloadValue, "base64url"),
    attempts: labelKeyAttempts(label, credentialSecret(), aad)
  });
}

const AI_MODEL_LABEL = "anywhere-ai-model-api-key-v1|";
function aiModelEncryptionKey() {
  return derivedLabelKey(AI_MODEL_LABEL, credentialSecret());
}

const PROVIDER_RESPONSE_CACHE_LABEL = "anywhere-provider-response-cache-v1|";
function providerResponseCacheEncryptionKey() {
  return derivedLabelKey(PROVIDER_RESPONSE_CACHE_LABEL, credentialSecret());
}

const MAIL_CREDENTIAL_LABEL = "anywhere-mail-credential-v1|";
function mailCredentialEncryptionKey() {
  return derivedLabelKey(MAIL_CREDENTIAL_LABEL, credentialSecret());
}

function mailCredentialAdditionalData(context: MailCredentialContext) {
  return Buffer.from(["mail-credential", context.id, context.teamId, context.kind].join("|"), "utf8");
}

export function isEncryptedMailCredential(value: string) {
  return value.startsWith("mail-v1.");
}

export function encryptMailCredential(context: MailCredentialContext, value: string) {
  if (!value) return "";
  if (isEncryptedMailCredential(value)) {
    // 改名迁移：旧标签密文解密后用新标签重加密；新标签原样返回。
    const migrated = reencryptMailCredentialIfLegacy(context, value);
    return migrated ?? value;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", mailCredentialEncryptionKey(), iv);
  cipher.setAAD(mailCredentialAdditionalData(context));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "mail-v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptMailCredential(context: MailCredentialContext, value: string) {
  if (!value || !isEncryptedMailCredential(value)) return value || "";
  const [version, ivValue, tagValue, payloadValue] = value.split(".");
  if (version !== "mail-v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("邮箱授权码密文格式无效");
  }
  return decryptLabelled(
    MAIL_CREDENTIAL_LABEL,
    mailCredentialAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  ).plaintext.toString("utf8");
}

/** 旧标签密文返回新标签重加密结果；新标签/明文返回 null。 */
export function reencryptMailCredentialIfLegacy(
  context: MailCredentialContext,
  value: string
): string | null {
  if (!value || !isEncryptedMailCredential(value)) return null;
  const [, ivValue, tagValue, payloadValue] = value.split(".");
  if (!ivValue || !tagValue || !payloadValue) return null;
  const result = decryptLabelled(
    MAIL_CREDENTIAL_LABEL,
    mailCredentialAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  );
  if (!result.legacy) return null;
  return encryptMailCredential(context, result.plaintext.toString("utf8"));
}

interface StoreSecretContext {
  id: string;
  teamId: string;
  /** 字段用途，如 daily-report-webhook / site-webhook-secret，进 AAD 防串用。 */
  kind: string;
}

const STORE_SECRET_LABEL = "anywhere-store-secret-v1|";
function storeSecretEncryptionKey() {
  return derivedLabelKey(STORE_SECRET_LABEL, credentialSecret());
}

function storeSecretAdditionalData(context: StoreSecretContext) {
  return Buffer.from(
    ["store-secret", context.id, context.teamId, context.kind].join("|"),
    "utf8"
  );
}

export function isEncryptedStoreSecret(value: string) {
  return value.startsWith("store-secret-v1.");
}

/**
 * 通用落库密钥加密（日报推送 webhookUrl、独立站 webhookSecret 等）。
 * 与邮箱授权码同口径：AES-256-GCM + PROVIDER_CREDENTIAL_KEY 派生密钥，
 * AAD 绑定记录 id/teamId/用途，密文不能被挪到别的记录上冒充。
 */
export function encryptStoreSecret(context: StoreSecretContext, value: string) {
  if (!value) return "";
  if (isEncryptedStoreSecret(value)) {
    const migrated = reencryptStoreSecretIfLegacy(context, value);
    return migrated ?? value;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", storeSecretEncryptionKey(), iv);
  cipher.setAAD(storeSecretAdditionalData(context));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "store-secret-v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptStoreSecret(context: StoreSecretContext, value: string) {
  if (!value || !isEncryptedStoreSecret(value)) return value || "";
  const [version, ivValue, tagValue, payloadValue] = value.split(".");
  if (version !== "store-secret-v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("落库密钥密文格式无效");
  }
  return decryptLabelled(
    STORE_SECRET_LABEL,
    storeSecretAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  ).plaintext.toString("utf8");
}

export function reencryptStoreSecretIfLegacy(
  context: StoreSecretContext,
  value: string
): string | null {
  if (!value || !isEncryptedStoreSecret(value)) return null;
  const [, ivValue, tagValue, payloadValue] = value.split(".");
  if (!ivValue || !tagValue || !payloadValue) return null;
  const result = decryptLabelled(
    STORE_SECRET_LABEL,
    storeSecretAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  );
  if (!result.legacy) return null;
  return encryptStoreSecret(context, result.plaintext.toString("utf8"));
}

export function validateProviderCredentialSecurity() {
  encryptionKey();
}

function additionalData(context: ProviderCredentialContext) {
  return Buffer.from([context.id, context.providerId, context.ownerId, context.teamId].join("|"), "utf8");
}

export function createCredentialRef() {
  return `cred_${randomBytes(18).toString("base64url")}`;
}

export function encryptProviderConfiguration(
  context: ProviderCredentialContext,
  configuration: ProviderConfiguration
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(additionalData(context));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(configuration), "utf8"),
    cipher.final()
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptProviderConfiguration(
  context: ProviderCredentialContext,
  encryptedValue: string
): ProviderConfiguration {
  const [version, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (version !== "v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("Provider 连接配置密文格式无效");
  }
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivValue, "base64url"));
  decipher.setAAD(additionalData(context));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payloadValue, "base64url")),
    decipher.final()
  ]);
  const value = JSON.parse(decrypted.toString("utf8")) as Partial<ProviderConfiguration>;
  return {
    apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
    baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : ""
  };
}

function providerResponseCacheAdditionalData(context: ProviderResponseCacheContext) {
  return Buffer.from([
    "provider-response-cache",
    context.id,
    context.providerId,
    context.providerVersion,
    context.requestFingerprint,
    context.licenseScope
  ].join("|"), "utf8");
}

export function encryptProviderResponseCachePayload(
  context: ProviderResponseCacheContext,
  payload: unknown
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", providerResponseCacheEncryptionKey(), iv);
  cipher.setAAD(providerResponseCacheAdditionalData(context));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final()
  ]);
  return [
    "cache-v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptProviderResponseCachePayload(
  context: ProviderResponseCacheContext,
  encryptedValue: string
): unknown {
  const [version, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (version !== "cache-v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("Provider 响应缓存密文格式无效");
  }
  const decrypted = decryptLabelled(
    PROVIDER_RESPONSE_CACHE_LABEL,
    providerResponseCacheAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  );
  return JSON.parse(decrypted.plaintext.toString("utf8")) as unknown;
}

/** 旧标签缓存密文返回新标签重加密结果；新标签返回 null。 */
export function reencryptProviderResponseCacheIfLegacy(
  context: ProviderResponseCacheContext,
  encryptedValue: string
): string | null {
  const [, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (!ivValue || !tagValue || !payloadValue) return null;
  const result = decryptLabelled(
    PROVIDER_RESPONSE_CACHE_LABEL,
    providerResponseCacheAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  );
  if (!result.legacy) return null;
  return encryptProviderResponseCachePayload(
    context,
    JSON.parse(result.plaintext.toString("utf8")) as unknown
  );
}

function aiModelAdditionalData(context: AiModelCredentialContext) {
  return Buffer.from([
    "ai-model-api-key",
    context.id,
    context.provider,
    context.ownerId,
    context.teamId
  ].join("|"), "utf8");
}

export function isEncryptedAiModelApiKey(value: string) {
  return value.startsWith("ai-v1.");
}

export function encryptAiModelApiKey(context: AiModelCredentialContext, apiKey: string) {
  if (!apiKey) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aiModelEncryptionKey(), iv);
  cipher.setAAD(aiModelAdditionalData(context));
  const encrypted = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
  return [
    "ai-v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptAiModelApiKey(context: AiModelCredentialContext, encryptedValue: string) {
  if (!encryptedValue) return "";
  const [version, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (version !== "ai-v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("AI 模型密钥密文格式无效");
  }
  return decryptLabelled(
    AI_MODEL_LABEL,
    aiModelAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  ).plaintext.toString("utf8");
}

/** 旧标签 AI 密钥密文返回新标签重加密结果；新标签返回 null。 */
export function reencryptAiModelApiKeyIfLegacy(
  context: AiModelCredentialContext,
  encryptedValue: string
): string | null {
  if (!encryptedValue || !isEncryptedAiModelApiKey(encryptedValue)) return null;
  const [, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (!ivValue || !tagValue || !payloadValue) return null;
  const result = decryptLabelled(
    AI_MODEL_LABEL,
    aiModelAdditionalData(context),
    ivValue,
    tagValue,
    payloadValue
  );
  if (!result.legacy) return null;
  return encryptAiModelApiKey(context, result.plaintext.toString("utf8"));
}
