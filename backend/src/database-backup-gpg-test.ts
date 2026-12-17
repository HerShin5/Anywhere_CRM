/**
 * 备份 GPG 加密专项测试（2026-12-11）。
 * 覆盖：未配置公钥=明文模式（config null）、env 公钥（含字面 \n）、文件公钥、
 * 配置坏公钥 fail-closed、流式加密->私钥解密内容一致、仓库公钥指纹。
 * 无 gpg 的环境整组跳过并明说（后端镜像已装 gnupg，生产不会跳过）。
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { gzipSync, gunzipSync } from "node:zlib";
import { backupGpgConfig, backupGpgRecipientFingerprint, encryptBackupStream } from "./database-backup.js";

const REPO_PUBLIC_KEY_FINGERPRINT = "05D9C73FC1D44F81B67B20AF51CC159590B24B2A";

let passed = 0;
function check(name: string) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const gpgProbe = spawnSync(process.env.BACKUP_GPG_BIN?.trim() || "gpg", ["--version"], { encoding: "utf8" });
if (gpgProbe.error || gpgProbe.status !== 0) {
  console.log("  ⚠ 跳过备份 GPG 加密测试：当前环境没有 gpg（后端镜像已装 gnupg）");
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "backup-gpg-test-"));
const gnupgHome = join(dir, "gnupg");
const env = { ...process.env, GNUPGHOME: gnupgHome };
const gpg = (args: string[], input?: string) =>
  execFileSync("gpg", args, { env, input, encoding: "utf8" });

const savedEnv = {
  key: process.env.BACKUP_GPG_PUBLIC_KEY,
  path: process.env.BACKUP_GPG_PUBLIC_KEY_PATH
};

try {
  execFileSync("mkdir", ["-m", "700", gnupgHome]);
  gpg(["--batch", "--pinentry-mode", "loopback", "--passphrase", "backup-test-passphrase",
    "--quick-generate-key", "Backup Test <test@anywhere-crm.local>", "ed25519", "cert", "never"]);
  const fingerprint = gpg(["--batch", "--with-colons", "--list-keys"])
    .split("\n").find((line) => line.startsWith("fpr:"))!.split(":")[9]!;
  gpg(["--batch", "--pinentry-mode", "loopback", "--passphrase", "backup-test-passphrase",
    "--quick-add-key", fingerprint, "cv25519", "encr", "never"]);
  const publicKey = gpg(["--batch", "--armor", "--export", fingerprint]);
  const privateKeyFile = join(dir, "private.asc");
  writeFileSync(privateKeyFile,
    gpg(["--batch", "--pinentry-mode", "loopback", "--passphrase", "backup-test-passphrase", "--armor", "--export-secret-keys", fingerprint]),
    { mode: 0o600 });

  // 1. 未配置公钥 -> null（明文模式，job 明示未加密）
  delete process.env.BACKUP_GPG_PUBLIC_KEY;
  delete process.env.BACKUP_GPG_PUBLIC_KEY_PATH;
  assert.equal(await backupGpgConfig(), null);
  process.env.BACKUP_GPG_PUBLIC_KEY_PATH = "";
  assert.equal(await backupGpgConfig(), null);
  check("未配置/显式空公钥路径 -> 明文模式（config null）");

  // 2. env 内联公钥（字面 \n）-> 指纹正确
  process.env.BACKUP_GPG_PUBLIC_KEY = publicKey.replace(/\n/gu, "\\n");
  const envConfig = await backupGpgConfig();
  assert.ok(envConfig && envConfig.source === "env");
  assert.equal(await backupGpgRecipientFingerprint(envConfig), fingerprint.toUpperCase());
  check("BACKUP_GPG_PUBLIC_KEY 内联公钥解析出正确指纹");

  // 3. 流式加密 -> 私钥解密 -> gunzip 内容一致，密文不含明文标记
  const sql = `-- test backup\nINSERT INTO t VALUES ('PLAINTEXT-MARKER-${"x".repeat(5000)}');\n`;
  const gz = gzipSync(sql);
  const encryptedPath = join(dir, "anywhere-test.sql.gz.gpg");
  const recipient = await encryptBackupStream(envConfig, Readable.from(gz), encryptedPath);
  assert.equal(recipient, fingerprint.toUpperCase());
  const ciphertext = readFileSync(encryptedPath);
  assert.ok(!ciphertext.includes(Buffer.from("PLAINTEXT-MARKER")), "密文不应含明文标记");
  const decryptHome = join(dir, "gnupg-decrypt");
  execFileSync("mkdir", ["-m", "700", decryptHome]);
  const decryptEnv = { ...process.env, GNUPGHOME: decryptHome };
  // CI runner 上无 pinentry 交互：agent 必须允许 loopback，否则测试口令
  // 私钥解密也直接失败（本地有 agent 时不加也能过，掩盖了问题）。
  writeFileSync(join(decryptHome, "gpg-agent.conf"), "allow-loopback-pinentry\n", { mode: 0o600 });
  execFileSync("gpg", ["--batch", "--quiet", "--import", privateKeyFile], { env: decryptEnv });
  let decryptedGz: Buffer;
  try {
    decryptedGz = execFileSync("gpg", ["--batch", "--yes", "--no-tty", "--pinentry-mode", "loopback", "--passphrase", "backup-test-passphrase", "--decrypt", encryptedPath], { env: decryptEnv });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString("utf8") || "";
    throw new Error(`gpg decrypt failed in test: ${stderr.trim() || String(error)}`);
  }
  assert.ok(decryptedGz.equals(gz), "解密后应与加密前 gzip 字节一致");
  assert.equal(gunzipSync(decryptedGz).toString("utf8"), sql);
  check("流式加密 -> 私钥解密 -> 内容与原文一致，密文无明文标记");

  // 4. 文件公钥配置
  delete process.env.BACKUP_GPG_PUBLIC_KEY;
  const publicKeyFile = join(dir, "public.asc");
  writeFileSync(publicKeyFile, publicKey);
  process.env.BACKUP_GPG_PUBLIC_KEY_PATH = publicKeyFile;
  const fileConfig = await backupGpgConfig();
  assert.ok(fileConfig && fileConfig.source === "file");
  assert.equal(await backupGpgRecipientFingerprint(fileConfig), fingerprint.toUpperCase());
  check("BACKUP_GPG_PUBLIC_KEY_PATH 文件公钥解析出正确指纹");

  // 5. fail-closed：路径不存在 / 公钥内容损坏 -> 抛错，绝不退明文
  process.env.BACKUP_GPG_PUBLIC_KEY_PATH = join(dir, "missing.asc");
  await assert.rejects(() => backupGpgConfig(), /拒绝生成明文备份/u);
  process.env.BACKUP_GPG_PUBLIC_KEY = "-----BEGIN PGP PUBLIC KEY BLOCK-----\ngarbage\n-----END PGP PUBLIC KEY BLOCK-----";
  const badConfig = await backupGpgConfig();
  assert.ok(badConfig);
  await assert.rejects(() => backupGpgRecipientFingerprint(badConfig));
  delete process.env.BACKUP_GPG_PUBLIC_KEY;
  check("公钥缺失/损坏 -> fail-closed 抛错，不退明文");

  // 6. 仓库公钥（deploy/docker-compose/backup-public-key.asc）指纹固定
  const repoKey = resolve(process.cwd(), "../deploy/docker-compose/backup-public-key.asc");
  if (existsSync(repoKey)) {
    process.env.BACKUP_GPG_PUBLIC_KEY_PATH = repoKey;
    const repoConfig = await backupGpgConfig();
    assert.ok(repoConfig);
    assert.equal(await backupGpgRecipientFingerprint(repoConfig), REPO_PUBLIC_KEY_FINGERPRINT);
    check("仓库公钥指纹与文档一致");
  } else {
    console.log("  ⚠ 未找到仓库公钥文件，跳过指纹核对（cwd 非 backend 时正常）");
  }
} finally {
  if (savedEnv.key === undefined) delete process.env.BACKUP_GPG_PUBLIC_KEY;
  else process.env.BACKUP_GPG_PUBLIC_KEY = savedEnv.key;
  if (savedEnv.path === undefined) delete process.env.BACKUP_GPG_PUBLIC_KEY_PATH;
  else process.env.BACKUP_GPG_PUBLIC_KEY_PATH = savedEnv.path;
  rmSync(dir, { recursive: true, force: true });
}

console.log(`database-backup-gpg-test: ${passed} 项通过`);
