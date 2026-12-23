import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDailyBackupStatus } from "./daily-backup-status.js";

const dir = mkdtempSync(join(tmpdir(), "daily-backup-status-"));
try {
  assert.equal((await readDailyBackupStatus("")).configured, false);
  assert.equal((await readDailyBackupStatus(join(dir, "missing.json"))).completedAt, null);

  const file = join(dir, "status.json");
  writeFileSync(file, JSON.stringify({
    completedAt: "2026-12-23T10:05:21.000Z",
    fileName: "db-20261223-180521.sql.gz",
    fileSize: 1717793,
    retentionDays: 7,
    schedule: "每天 03:00"
  }));
  const ok = await readDailyBackupStatus(file, Date.parse("2026-12-23T10:10:00Z"));
  assert.equal(ok.completedAt, "2026-12-23T10:05:21.000Z");
  assert.equal(ok.fileSize, 1717793);
  assert.equal(ok.error, "");

  writeFileSync(file, JSON.stringify({ completedAt: "2999-01-01T00:00:00Z", fileName: "../db.sql.gz", fileSize: -1, retentionDays: 7 }));
  assert.match((await readDailyBackupStatus(file)).error, /不完整/u);
  writeFileSync(file, "not json");
  assert.match((await readDailyBackupStatus(file)).error, /不完整/u);
  console.log("daily-backup-status-test: 5 项通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
