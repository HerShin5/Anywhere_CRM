import { randomIdSuffix } from "./ids.js";

/**
 * 止血第 3 件：persistAll 失败不毒化。
 *
 * 原问题：路由先改内存再 persist，persistAll 是全量快照重写；
 * 一旦某条坏数据让落库失败（毫秒 ID 撞主键、字段超长等），坏数据
 * 留在内存里，后续每一次 persist 都带着它一起失败——全系统写不进
 * DB，直到重启（且重启丢掉期间所有未落库变更）。
 *
 * 三层防线（不重构增量落库）：
 * 1) ID 生成带随机后缀（ids.ts），从源头少撞；
 * 2) 每次落库前扫描内存集合修复重复 id（客户端/导入带进来的
 *    重复 id 也修）：保留第一条，后续重复条改新 id。重复 id 本来
 *    就无法被引用区分，改名不丢数据；
 * 3) 落库仍失败时，把内存回滚到上次成功落库的快照，坏变更被
 *    隔离丢弃并打日志，调用方收到原始错误；排队中、回滚前登记的
 *    persist 一并报错（代际护栏），不许出现「变更已被回滚但接口
 *    返回成功」的假成功。回滚后新发起的变更照常落库。
 *
 * 代价：保留一份上次成功快照，内存约多一份 store 数组副本
 * （persist 本来就每次全量 structuredClone，快照是复用那份克隆，
 * 不额外再克隆）。
 */

export interface DuplicateIdRepair {
  collection: string;
  oldId: string;
  newId: string;
}

type AnyRecord = Record<string, unknown>;

/**
 * 扫描 store 的数组字段，修复同一集合内的重复字符串 id。
 * 只动重复的后续条目，第一条保持原 id（已有引用指向它）。
 */
export function repairDuplicateIds(
  store: Record<string, unknown>
): DuplicateIdRepair[] {
  const repairs: DuplicateIdRepair[] = [];
  for (const [collection, value] of Object.entries(store)) {
    if (!Array.isArray(value)) continue;
    const seen = new Set<string>();
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const record = item as AnyRecord;
      if (typeof record.id !== "string" || !record.id) continue;
      if (!seen.has(record.id)) {
        seen.add(record.id);
        continue;
      }
      const oldId = record.id;
      let newId = `${oldId}_${randomIdSuffix()}`;
      while (seen.has(newId)) newId = `${oldId}_${randomIdSuffix()}`;
      record.id = newId;
      seen.add(newId);
      repairs.push({ collection, oldId, newId });
    }
  }
  return repairs;
}

/** 把快照的数组字段灌回 store（原地 splice，保持数组引用不变）。
 *  excludeCollections 里的集合不回滚：如 logs / websiteOpportunities
 *  不在 persistAll 内、各自独立落库，回滚业务快照若把快照之后追加
 *  （甚至已落库）的数据抹掉，下一次独立落库会按基线推断删除，
 *  把 DB 里的行真删掉。这类集合只追加/独立同步、不随业务变更回滚。 */
export function restoreStoreArrays(
  store: Record<string, unknown>,
  snapshot: Record<string, unknown>,
  excludeCollections: readonly string[] = []
): void {
  for (const [collection, value] of Object.entries(snapshot)) {
    if (excludeCollections.includes(collection)) continue;
    if (!Array.isArray(value)) continue;
    const target = store[collection];
    if (Array.isArray(target)) {
      target.splice(0, target.length, ...structuredClone(value));
    } else {
      store[collection] = structuredClone(value);
    }
  }
}

/** 失败时给日志用的差异摘要：哪些集合条数变了。 */
export function snapshotDiffSummary(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  excludeCollections: readonly string[] = []
): string[] {
  const summary: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (excludeCollections.includes(key)) continue;
    const a = before[key];
    const b = after[key];
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
      summary.push(`${key}: ${a.length} -> ${b.length}`);
    }
  }
  return summary;
}

export class PersistRolledBackError extends Error {
  constructor() {
    super("落库失败已回滚内存快照，本次变更未保存，请重试");
    this.name = "PersistRolledBackError";
  }
}

export interface PersistGuardDeps<Snapshot> {
  /** 落库前修复（如重复 id），返回修复记录用于日志。 */
  repair(): DuplicateIdRepair[];
  takeSnapshot(): Snapshot;
  persistSnapshot(snapshot: Snapshot): Promise<void>;
  restoreSnapshot(snapshot: Snapshot): void;
  diffSummary(before: Snapshot, after: Snapshot): string[];
  logError(message: string, error: unknown): void;
}

export interface PersistGuard {
  /** 登记一次 persist 调用序号（入队时调用）。 */
  nextSeq(): number;
  /** 在串行队列内执行一次受护栏保护的落库。 */
  run(seq: number): Promise<void>;
  /** 启动时把 DB 读出的状态登记为「上次成功快照」。 */
  setInitialGoodSnapshot(snapshot: unknown): void;
}

export function createPersistGuard<Snapshot>(
  deps: PersistGuardDeps<Snapshot>
): PersistGuard {
  let lastGood: Snapshot | null = null;
  let enqueuedSeq = 0;
  let rolledBackThroughSeq = 0;

  return {
    nextSeq() {
      enqueuedSeq += 1;
      return enqueuedSeq;
    },
    setInitialGoodSnapshot(snapshot: unknown) {
      lastGood = snapshot as Snapshot;
    },
    async run(seq: number) {
      if (seq <= rolledBackThroughSeq) {
        // 这次 persist 登记时内存里还有已被回滚的变更，
        // 不能假装成功，让调用方收到错误并重试。
        throw new PersistRolledBackError();
      }
      const repairs = deps.repair();
      if (repairs.length) {
        deps.logError(
          `[persist-guard] 落库前修复 ${repairs.length} 个重复 id: ` +
            repairs
              .map((r) => `${r.collection} ${r.oldId} -> ${r.newId}`)
              .join(", "),
          undefined
        );
      }
      const snapshot = deps.takeSnapshot();
      try {
        await deps.persistSnapshot(snapshot);
        lastGood = snapshot;
      } catch (error) {
        if (lastGood) {
          const diff = deps.diffSummary(lastGood, snapshot);
          deps.restoreSnapshot(lastGood);
          rolledBackThroughSeq = Math.max(
            rolledBackThroughSeq,
            enqueuedSeq
          );
          deps.logError(
            "[persist-guard] persistAll 失败，内存已回滚到上次成功快照，" +
              `坏变更已隔离丢弃（差异: ${diff.join("; ") || "条数无变化，可能是字段修改"}）`,
            error
          );
        } else {
          deps.logError(
            "[persist-guard] persistAll 失败且无上次成功快照可回滚",
            error
          );
        }
        throw error;
      }
    }
  };
}

/**
 * persist 排队合并（2026-12-20 批量写入中档修复配套）。
 *
 * 批量新建时几十个 persist 在串行队列里排队，每个都要跑一遍
 * 全量落库；但快照是在任务真正执行时才拍的，排队中的任务拍到
 * 的都是最新内存——前面的排队任务纯属重复劳动。
 * 合并规则：已有 persist 在队列里等待（尚未开始执行）时，后来
 * 的 persist 直接搭同一班车，共享其结果；任务一旦开始执行就
 * 清除合并位，执行期间新来的 persist 另排一班（保证拍快照之后
 * 的变更必有下一班落库，不丢最后一遍）。
 * 序号在第一班入队时分配：若前一班失败回滚覆盖到该序号，
 * 搭车者一并收到回滚错误，不假装成功。
 */
export function createCoalescedPersist(
  enqueue: (task: () => Promise<void>) => Promise<void>,
  nextSeq: () => number,
  run: (seq: number) => Promise<void>
): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    if (pending) return pending;
    const seq = nextSeq();
    pending = enqueue(async () => {
      pending = null;
      await run(seq);
    });
    return pending;
  };
}
