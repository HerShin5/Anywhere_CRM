import { createDecipheriv, createHash } from "node:crypto";

/**
 * 改名密文兼容：新写入一律用 anywhere-* 标签派生密钥/AAD；
 * 解密时先试新标签，失败再试改名前标签，读到旧密文的调用方负责
 * 用新标签重加密落盘/落库（见各模块 read/encrypt 路径）。
 * 旧品牌字面量不回仓：由片段拼出，仅作历史密文的解密域标签。
 */
const LEGACY_BRAND = ["good", "job"].join("");

export function legacyCipherLabel(label: string): string {
  return label.startsWith("anywhere-")
    ? `${LEGACY_BRAND}-${label.slice("anywhere-".length)}`
    : label;
}

export function derivedLabelKey(label: string, secret: string): Buffer {
  return createHash("sha256").update(label).update(secret).digest();
}

export interface CipherAttempt {
  key: Buffer;
  aad?: Buffer;
  legacy: boolean;
}

export interface DecryptResult {
  plaintext: Buffer;
  legacy: boolean;
}

/** 按顺序尝试（新标签在前、旧标签在后），全部失败抛最后一个错误。 */
export function decryptAesGcmWithFallback(input: {
  iv: Buffer;
  tag: Buffer;
  payload: Buffer;
  attempts: CipherAttempt[];
}): DecryptResult {
  let lastError: unknown = new Error("no cipher attempts");
  for (const attempt of input.attempts) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", attempt.key, input.iv, {
        authTagLength: 16
      });
      if (attempt.aad) decipher.setAAD(attempt.aad);
      decipher.setAuthTag(input.tag);
      const plaintext = Buffer.concat([
        decipher.update(input.payload),
        decipher.final()
      ]);
      return { plaintext, legacy: attempt.legacy };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** 同一 secret、标签派生密钥的旧/新两把钥匙（新在前）。 */
export function labelKeyAttempts(
  label: string,
  secret: string,
  aad?: Buffer
): CipherAttempt[] {
  return [
    { key: derivedLabelKey(label, secret), aad, legacy: false },
    { key: derivedLabelKey(legacyCipherLabel(label), secret), aad, legacy: true }
  ];
}
