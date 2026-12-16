import { createCipheriv, randomBytes } from "node:crypto";
import {
  decryptAesGcmWithFallback,
  derivedLabelKey,
  labelKeyAttempts
} from "./legacy-cipher-compat.js";

interface AgentJobPayloadContext {
  id: string;
  teamId: string;
  ownerId: string;
  jobType: string;
}

const DEVELOPMENT_FALLBACK_SECRET = randomBytes(48).toString("base64url");

function masterSecret() {
  const configured = process.env.AGENT_JOB_ENCRYPTION_KEY?.trim()
    || process.env.PROVIDER_CREDENTIAL_KEY?.trim();
  if (configured && configured.length >= 32) return configured;
  if (configured) throw new Error("智能获客任务加密主密钥必须至少包含 32 个字符");
  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置 AGENT_JOB_ENCRYPTION_KEY 或 PROVIDER_CREDENTIAL_KEY");
  }
  // P2-23 FIX (2026-12-06): Removed JWT_SECRET/DATABASE_URL fallback.
  // Previously, these keys were reused for encryption, meaning a leak of one
  // would compromise all. Now only dedicated keys or dev fallback are allowed.
  return DEVELOPMENT_FALLBACK_SECRET;
}

const AGENT_JOB_LABEL = "anywhere-agent-job-payload-v1|";
function encryptionKey() {
  return derivedLabelKey(AGENT_JOB_LABEL, masterSecret());
}

export function validateAgentJobSecurity() {
  encryptionKey();
}

function additionalData(context: AgentJobPayloadContext, payloadType: "input" | "output") {
  return Buffer.from([
    context.id,
    context.teamId,
    context.ownerId,
    context.jobType,
    payloadType
  ].join("|"), "utf8");
}

export function encryptAgentJobPayload(
  context: AgentJobPayloadContext,
  payloadType: "input" | "output",
  payload: Record<string, unknown>
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(additionalData(context, payloadType));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final()
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

export function decryptAgentJobPayload(
  context: AgentJobPayloadContext,
  payloadType: "input" | "output",
  encryptedValue: string
): Record<string, unknown> {
  if (!encryptedValue) return {};
  const [version, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (version !== "v1" || !ivValue || !tagValue || !payloadValue) {
    throw new Error("智能获客任务密文格式无效");
  }
  const decrypted = decryptAesGcmWithFallback({
    iv: Buffer.from(ivValue, "base64url"),
    tag: Buffer.from(tagValue, "base64url"),
    payload: Buffer.from(payloadValue, "base64url"),
    attempts: labelKeyAttempts(
      AGENT_JOB_LABEL,
      masterSecret(),
      additionalData(context, payloadType)
    )
  }).plaintext;
  const parsed = JSON.parse(decrypted.toString("utf8"));
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
}

/** 旧标签任务密文返回新标签重加密结果；新标签返回 null。 */
export function reencryptAgentJobPayloadIfLegacy(
  context: AgentJobPayloadContext,
  payloadType: "input" | "output",
  encryptedValue: string
): string | null {
  if (!encryptedValue) return null;
  const [, ivValue, tagValue, payloadValue] = encryptedValue.split(".");
  if (!ivValue || !tagValue || !payloadValue) return null;
  const result = decryptAesGcmWithFallback({
    iv: Buffer.from(ivValue, "base64url"),
    tag: Buffer.from(tagValue, "base64url"),
    payload: Buffer.from(payloadValue, "base64url"),
    attempts: labelKeyAttempts(
      AGENT_JOB_LABEL,
      masterSecret(),
      additionalData(context, payloadType)
    )
  });
  if (!result.legacy) return null;
  return encryptAgentJobPayload(
    context,
    payloadType,
    JSON.parse(result.plaintext.toString("utf8")) as Record<string, unknown>
  );
}
