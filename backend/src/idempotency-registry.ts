import { createHash } from "node:crypto";

/**
 * 创建类接口幂等登记（2026-12-17 深挖批：订单创建、记回款）。
 *
 * 问题：POST /api/orders 与 POST /api/orders/:id/payments 没有幂等，
 * 双击、网络重试、Agent 重发都会建出重复订单 / 重复回款，金额类数据
 * 重复了很难事后分辨哪笔是真的。
 *
 * 口径：客户端带 Idempotency-Key 头（或 body.idempotencyKey）时生效；
 * 不带则行为与旧版完全一致。同团队+同用户+同接口+同 key：
 * - 载荷指纹一致 → 返回第一次建出的记录（idempotentReplay），不重复建；
 * - 指纹不一致 → 409，key 被复用在不同请求上必须报错，不能静默吞。
 *
 * 落库限制（如实说明）：orders / payment_records 加幂等列需要正式迁移，
 * 而后端迁移运行器尚未落地、ensure 已冻结（docs/schema-migrations.md），
 * 所以登记表先放进程内（单实例口径，与现行 Store 约束一致），覆盖
 * 双击/重试这类秒级到小时级重发；进程重启后同一 key 重发仍可能重复，
 * 待迁移运行器落地后按 backend/migrations/0001_*.sql 加列再改落库。
 * 登记保留 24 小时、总量封顶，防内存膨胀；key 只存哈希不存明文。
 */

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 10_000;

interface IdempotencyEntry {
  fingerprint: string;
  resultId: string;
  createdAtMs: number;
}

const registry = new Map<string, IdempotencyEntry>();

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** 从请求头或 body 取幂等键；过长/非字符串视为没带（不报错，兼容旧客户端）。 */
export function readIdempotencyKey(req: {
  headers: Record<string, unknown>;
  body?: unknown;
}): string {
  const header = req.headers["idempotency-key"];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const body = (req.body ?? {}) as { idempotencyKey?: unknown };
  const raw = typeof fromHeader === "string" && fromHeader.trim()
    ? fromHeader
    : typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  const key = raw.trim();
  return key.length >= 8 && key.length <= 200 ? key : "";
}

/** 载荷指纹：调用方传已归一化的关键字段对象，键序无关。 */
export function idempotencyFingerprint(payload: Record<string, unknown>): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stable(v)])
      );
    }
    return value;
  };
  return hash(JSON.stringify(stable(payload)));
}

export type IdempotencyCheck =
  | { state: "new" }
  | { state: "replay"; resultId: string }
  | { state: "conflict" };

function registryKey(scope: string, teamId: string, userId: string, key: string): string {
  return hash(`${scope}\n${teamId}\n${userId}\n${key}`);
}

function prune(nowMs: number) {
  for (const [key, entry] of registry) {
    if (nowMs - entry.createdAtMs > IDEMPOTENCY_TTL_MS) registry.delete(key);
  }
  while (registry.size > IDEMPOTENCY_MAX_ENTRIES) {
    const oldest = registry.keys().next().value;
    if (!oldest) break;
    registry.delete(oldest);
  }
}

/**
 * 查登记表。调用方必须在与建记录相同的同步段里完成 check → 建记录 →
 * record，中间不 await，单进程内才不会并发双建。
 */
export function checkIdempotency(
  scope: string,
  teamId: string,
  userId: string,
  key: string,
  fingerprint: string,
  nowMs = Date.now()
): IdempotencyCheck {
  if (!key) return { state: "new" };
  prune(nowMs);
  const entry = registry.get(registryKey(scope, teamId, userId, key));
  if (!entry) return { state: "new" };
  return entry.fingerprint === fingerprint
    ? { state: "replay", resultId: entry.resultId }
    : { state: "conflict" };
}

export function recordIdempotency(
  scope: string,
  teamId: string,
  userId: string,
  key: string,
  fingerprint: string,
  resultId: string,
  nowMs = Date.now()
): void {
  if (!key) return;
  prune(nowMs);
  registry.set(registryKey(scope, teamId, userId, key), {
    fingerprint,
    resultId,
    createdAtMs: nowMs
  });
}
