import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";

process.env.PROVIDER_CREDENTIAL_KEY = "legacy-cipher-compat-test-secret-32chars";
process.env.AGENT_JOB_ENCRYPTION_KEY = "legacy-agent-job-test-secret-32chars!!";

const {
  decryptAiModelApiKey,
  decryptMailCredential,
  decryptProviderResponseCachePayload,
  decryptStoreSecret,
  encryptMailCredential,
  reencryptAiModelApiKeyIfLegacy,
  reencryptMailCredentialIfLegacy,
  reencryptProviderResponseCacheIfLegacy,
  reencryptStoreSecretIfLegacy
} = await import("./credential-security.js");
const {
  decryptAgentJobPayload,
  reencryptAgentJobPayloadIfLegacy
} = await import("./agent-job-security.js");
const { legacyCipherLabel } = await import("./legacy-cipher-compat.js");

const SECRET = process.env.PROVIDER_CREDENTIAL_KEY;

function legacyEncrypt(label: string, aad: Buffer, plaintext: string, prefix: string) {
  const key = createHash("sha256")
    .update(legacyCipherLabel(label))
    .update(SECRET)
    .digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final()
  ]);
  return [
    prefix,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url")
  ].join(".");
}

// AI model key
const aiContext = { id: "m1", provider: "openai", ownerId: "u1", teamId: "t1" };
const aiLegacy = legacyEncrypt(
  "anywhere-ai-model-api-key-v1|",
  Buffer.from(["ai-model-api-key", "m1", "openai", "u1", "t1"].join("|")),
  "sk-legacy-ai",
  "ai-v1"
);
assert.equal(decryptAiModelApiKey(aiContext, aiLegacy), "sk-legacy-ai");
const aiMigrated = reencryptAiModelApiKeyIfLegacy(aiContext, aiLegacy);
assert.ok(aiMigrated && aiMigrated !== aiLegacy);
assert.equal(decryptAiModelApiKey(aiContext, aiMigrated), "sk-legacy-ai");
assert.equal(reencryptAiModelApiKeyIfLegacy(aiContext, aiMigrated), null);

// Mail credential
const mailContext = { id: "u1", teamId: "t1", kind: "smtp" as const };
const mailLegacy = legacyEncrypt(
  "anywhere-mail-credential-v1|",
  Buffer.from(["mail-credential", "u1", "t1", "smtp"].join("|")),
  "mail-pass",
  "mail-v1"
);
assert.equal(decryptMailCredential(mailContext, mailLegacy), "mail-pass");
const mailMigrated = encryptMailCredential(mailContext, mailLegacy);
assert.notEqual(mailMigrated, mailLegacy);
assert.equal(decryptMailCredential(mailContext, mailMigrated), "mail-pass");
assert.equal(reencryptMailCredentialIfLegacy(mailContext, mailMigrated), null);

// Store secret
const storeContext = { id: "r1", teamId: "t1", kind: "daily-report-webhook" };
const storeLegacy = legacyEncrypt(
  "anywhere-store-secret-v1|",
  Buffer.from(["store-secret", "r1", "t1", "daily-report-webhook"].join("|")),
  "https://example.invalid/hook",
  "store-secret-v1"
);
assert.equal(
  decryptStoreSecret(storeContext, storeLegacy),
  "https://example.invalid/hook"
);
const storeMigrated = reencryptStoreSecretIfLegacy(storeContext, storeLegacy);
assert.ok(storeMigrated);
assert.equal(
  decryptStoreSecret(storeContext, storeMigrated),
  "https://example.invalid/hook"
);

// Provider response cache
const cacheContext = {
  id: "c1",
  providerId: "p1",
  providerVersion: "v1",
  requestFingerprint: "fp",
  licenseScope: "scope"
};
const cacheLegacy = legacyEncrypt(
  "anywhere-provider-response-cache-v1|",
  Buffer.from([
    "provider-response-cache",
    "c1",
    "p1",
    "v1",
    "fp",
    "scope"
  ].join("|")),
  JSON.stringify({ ok: true }),
  "cache-v1"
);
assert.deepEqual(
  decryptProviderResponseCachePayload(cacheContext, cacheLegacy),
  { ok: true }
);
const cacheMigrated = reencryptProviderResponseCacheIfLegacy(
  cacheContext,
  cacheLegacy
);
assert.ok(cacheMigrated);
assert.deepEqual(
  decryptProviderResponseCachePayload(cacheContext, cacheMigrated),
  { ok: true }
);

// Agent job payload (separate master secret)
const jobContext = { id: "j1", teamId: "t1", ownerId: "u1", jobType: "search" };
const jobKey = createHash("sha256")
  .update(legacyCipherLabel("anywhere-agent-job-payload-v1|"))
  .update(process.env.AGENT_JOB_ENCRYPTION_KEY)
  .digest();
const jobIv = randomBytes(12);
const jobCipher = createCipheriv("aes-256-gcm", jobKey, jobIv);
jobCipher.setAAD(Buffer.from(["j1", "t1", "u1", "search", "input"].join("|")));
const jobEncrypted = Buffer.concat([
  jobCipher.update(JSON.stringify({ q: "legacy" }), "utf8"),
  jobCipher.final()
]);
const jobLegacy = [
  "v1",
  jobIv.toString("base64url"),
  jobCipher.getAuthTag().toString("base64url"),
  jobEncrypted.toString("base64url")
].join(".");
assert.deepEqual(decryptAgentJobPayload(jobContext, "input", jobLegacy), {
  q: "legacy"
});
const jobMigrated = reencryptAgentJobPayloadIfLegacy(
  jobContext,
  "input",
  jobLegacy
);
assert.ok(jobMigrated);
assert.deepEqual(decryptAgentJobPayload(jobContext, "input", jobMigrated), {
  q: "legacy"
});
assert.equal(
  reencryptAgentJobPayloadIfLegacy(jobContext, "input", jobMigrated),
  null
);

console.log(JSON.stringify({ ok: true, legacyCipherCompat: true }));
