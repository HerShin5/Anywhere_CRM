/**
 * 止血第 3 件回归：persistAll 失败不毒化 + 毫秒 ID 不撞。
 *
 * 模拟旧毒化场景：一条坏数据让落库失败后，后续落库不能一直跟着失败。
 * 1) 重复 id 落库前被修复（第一条保 id、后续改名），落库成功；
 * 2) 落库失败 -> 内存回滚到上次成功快照，坏变更隔离，
 *    之后的新变更能正常落库（不毒化）；
 * 3) 回滚前已排队的 persist 报错，不许假成功；
 * 4) newId 同毫秒批量生成不重复。
 */
import assert from "node:assert/strict";
import { newId, randomIdSuffix } from "./ids.js";
import {
  createCoalescedPersist,
  PersistRolledBackError,
  createPersistGuard,
  repairDuplicateIds,
  restoreStoreArrays,
  snapshotDiffSummary
} from "./persistence-guard.js";

type Store = Record<string, unknown>;

function makeGuard(store: Store, db: { rows: unknown[]; failNext: boolean }) {
  return createPersistGuard<Store>({
    repair: () => repairDuplicateIds(store),
    takeSnapshot: () => structuredClone(store),
    persistSnapshot: async (snapshot) => {
      const customers = snapshot.customers as Array<Record<string, unknown>>;
      // 模拟 DB 主键约束 + 一条坏数据（company 为 POISON 时整事务失败）
      const ids = new Set<string>();
      for (const customer of customers) {
        if (ids.has(String(customer.id))) {
          throw new Error(`Duplicate entry '${customer.id}' for key 'PRIMARY'`);
        }
        ids.add(String(customer.id));
        if (customer.company === "POISON") {
          throw new Error("Data too long for column 'company'");
        }
      }
      if (db.failNext) {
        db.failNext = false;
        throw new Error("connection lost");
      }
      db.rows = structuredClone(customers);
    },
    restoreSnapshot: (snapshot) => restoreStoreArrays(store, snapshot),
    diffSummary: snapshotDiffSummary,
    logError: () => undefined
  });
}

async function main() {
  // 4) ID 不撞：同毫秒连生成 10000 个
  {
    const ids = new Set(Array.from({ length: 10000 }, () => newId("c")));
    assert.equal(ids.size, 10000, "newId 批量生成出现重复");
    assert.match(newId("c"), /^c_\d+_[0-9a-f]{8}$/);
    assert.match(randomIdSuffix(), /^[0-9a-f]{8}$/);
  }

  // 1) 重复 id 修复后落库成功
  {
    const store: Store = {
      customers: [
        { id: "c_1700000000000", company: "甲公司" },
        { id: "c_1700000000000", company: "乙公司" },
        { id: "c_1700000000000", company: "丙公司" }
      ]
    };
    const db = { rows: [] as unknown[], failNext: false };
    const guard = makeGuard(store, db);
    await guard.run(guard.nextSeq());
    const customers = store.customers as Array<Record<string, unknown>>;
    assert.equal(customers[0].id, "c_1700000000000", "第一条应保留原 id");
    assert.equal(new Set(customers.map((c) => c.id)).size, 3);
    assert.equal(db.rows.length, 3, "三条都应落库，不许丢数据");
  }

  // 2) 失败回滚 + 不毒化
  {
    const store: Store = {
      customers: [{ id: "c_1", company: "好公司" }]
    };
    const db = { rows: [] as unknown[], failNext: false };
    const guard = makeGuard(store, db);
    guard.setInitialGoodSnapshot(structuredClone(store));
    await guard.run(guard.nextSeq());
    assert.equal(db.rows.length, 1);

    // 坏变更进来，落库失败
    (store.customers as unknown[]).push({ id: "c_2", company: "POISON" });
    await assert.rejects(
      guard.run(guard.nextSeq()),
      /Data too long/,
      "坏变更的落库应把原始错误抛给调用方"
    );
    // 内存已回滚，坏数据不在了
    assert.deepEqual(store.customers, [{ id: "c_1", company: "好公司" }]);

    // 之后的新变更正常落库（旧行为：带着 POISON 一直失败）
    (store.customers as unknown[]).push({ id: "c_3", company: "新公司" });
    await guard.run(guard.nextSeq());
    assert.equal(db.rows.length, 2);
    assert.deepEqual(
      (db.rows as Array<Record<string, unknown>>).map((r) => r.id),
      ["c_1", "c_3"]
    );
  }

  // 3) 回滚前排队的 persist 不许假成功
  {
    const store: Store = {
      customers: [{ id: "c_1", company: "好公司" }]
    };
    const db = { rows: [] as unknown[], failNext: false };
    const guard = makeGuard(store, db);
    guard.setInitialGoodSnapshot(structuredClone(store));
    await guard.run(guard.nextSeq());

    (store.customers as unknown[]).push({ id: "c_2", company: "POISON" });
    const seqA = guard.nextSeq(); // 坏变更的 persist
    const seqB = guard.nextSeq(); // 并发请求已排队的 persist
    await assert.rejects(guard.run(seqA), /Data too long/);
    await assert.rejects(
      guard.run(seqB),
      PersistRolledBackError,
      "回滚前排队的 persist 必须报错，不能假成功"
    );
    // 回滚后新登记的 persist 正常
    await guard.run(guard.nextSeq());
    assert.equal(db.rows.length, 1);
  }

  // 5) 独立落库集合（logs / websiteOpportunities）不随业务回滚被抹掉
  {
    const snapshot: Store = {
      customers: [{ id: "c_1" }],
      logs: [{ id: "log_1" }],
      websiteOpportunities: [{ id: "wo_1" }]
    };
    const store: Store = {
      customers: [{ id: "c_1" }, { id: "c_bad" }],
      logs: [{ id: "log_1" }, { id: "log_2" }],
      websiteOpportunities: [{ id: "wo_1" }, { id: "wo_2" }]
    };
    const exclude = ["logs", "websiteOpportunities"];
    assert.deepEqual(
      snapshotDiffSummary(snapshot, store, exclude),
      ["customers: 1 -> 2"],
      "差异摘要不应把独立落库集合算进去"
    );
    restoreStoreArrays(store, snapshot, exclude);
    assert.deepEqual(store.customers, [{ id: "c_1" }], "业务集合应回滚");
    assert.deepEqual(
      store.logs,
      [{ id: "log_1" }, { id: "log_2" }],
      "快照之后追加的审计日志不能被回滚抹掉"
    );
    assert.deepEqual(
      store.websiteOpportunities,
      [{ id: "wo_1" }, { id: "wo_2" }],
      "快照之后独立落库的获客候选不能被回滚抹掉"
    );
  }

  // 5) persist 排队合并：等待中的搭车、执行中的不合并、不丢最后一遍
  {
    let tail: Promise<unknown> = Promise.resolve();
    const enqueue = (task: () => Promise<void>) => {
      const current = tail.then(task);
      tail = current.catch(() => undefined);
      return current;
    };
    let seq = 0;
    const runs: number[] = [];
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const persist = createCoalescedPersist(
      enqueue,
      () => { seq += 1; return seq; },
      async (runSeq) => {
        runs.push(runSeq);
        if (runSeq === 1) await gate; // 第一班执行中阻塞
      }
    );
    const p1 = persist(); // 入队等待
    const p2 = persist(); // 搭车同一班
    const p3 = persist(); // 搭车同一班
    assert.equal(p1, p2, "排队中应合并");
    assert.equal(p2, p3, "排队中应合并");
    await new Promise((resolve) => setTimeout(resolve, 10)); // 第一班开始执行
    const p4 = persist(); // 执行期间新来：另排一班，不丢最后一遍
    assert.notEqual(p4, p1, "执行中不合并");
    const p5 = persist(); // 搭第二班
    assert.equal(p4, p5);
    releaseFirst();
    await Promise.all([p1, p2, p3, p4, p5]);
    assert.deepEqual(runs, [1, 2], "5 次 persist 只跑 2 班且最后一遍不丢");
  }

  console.log(
    "persistence-guard-test: 重复ID修复 + 失败回滚不毒化 + 排队假成功拦截 + ID不撞 + 独立集合不回滚 全过"
  );
}

await main();
