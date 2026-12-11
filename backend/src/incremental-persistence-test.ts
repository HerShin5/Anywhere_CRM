/**
 * 大修第 3 件专项：数据层增量落库。
 *
 * 用假 DB（真实实现 INSERT/UPDATE/DELETE/主键冲突语义 + 事务
 * 快照回滚 + SQL 计数）验证：
 * 1) 增量只写变更行（SQL 计数为证：100 行改 1 行只发 1 条 UPDATE）；
 * 2) 新增/修改/删除同步，重启后（读假 DB）数据还在/删掉的不回来；
 * 3) 删除无登记不删（DB 有、基线没有、没显式登记的行绝不删）；
 * 4) 空内存不误删（空集合护栏 + 基线冻结）；
 * 5) 失败回滚不毒化（事务失败丢弃基线暂存，修复后重试成功）；
 * 6) 旁路写入分叉自愈（撞主键整表对齐、UPDATE 0 行补插）；
 * 7) 复合主键、users 不推断删除、13 类集合与 module_state 覆盖。
 * 全部测试数据/假库，不碰真实记录。
 */
import assert from "node:assert/strict";
import { IncrementalPersistence } from "./incremental-persistence.js";
import {
  memoryCollectionDef,
  persistMemoryCollection,
  loadMemoryCollection
} from "./memory-collections-persistence.js";
import {
  deleteModuleRecord,
  flushModuleStateWrites,
  persistModuleRecord,
  setModuleStatePoolForTest
} from "./module-state-persistence.js";

type Row = Record<string, unknown>;

const KEY_COUNT: Record<string, number> = { exam_question_links: 2 };

class FakeDb {
  tables = new Map<string, Map<string, Row>>();
  queries: Array<{ sql: string; params: unknown[] }> = [];
  failNextWrite = false;
  private txSnapshot: Map<string, Map<string, Row>> | null = null;

  private table(name: string): Map<string, Row> {
    let existing = this.tables.get(name);
    if (!existing) {
      existing = new Map();
      this.tables.set(name, existing);
    }
    return existing;
  }

  private keyOf(table: string, columns: string[], row: Row): string {
    return JSON.stringify(
      columns.slice(0, KEY_COUNT[table] ?? 1).map((c) => String(row[c] ?? ""))
    );
  }

  beginTx() {
    this.txSnapshot = structuredClone(this.tables);
  }
  commitTx() {
    this.txSnapshot = null;
  }
  rollbackTx() {
    if (this.txSnapshot) this.tables = this.txSnapshot;
    this.txSnapshot = null;
  }

  rows(table: string): Row[] {
    return [...this.table(table).values()];
  }

  writeQueries(): Array<{ sql: string; params: unknown[] }> {
    return this.queries.filter((q) =>
      /^(INSERT|UPDATE|DELETE)/.test(q.sql)
    );
  }

  async query(sql: string, params: unknown[] = []): Promise<unknown> {
    const normalized = sql.replace(/\s+/g, " ").trim();
    this.queries.push({ sql: normalized, params });
    if (this.failNextWrite && /^(INSERT|UPDATE|DELETE)/.test(normalized)) {
      this.failNextWrite = false;
      throw new Error("模拟落库失败（字段超长）");
    }
    let match = normalized.match(
      /^INSERT INTO (\w+) \(([^)]+)\) VALUES (.+?)( ON DUPLICATE KEY UPDATE .+)?$/
    );
    if (match) {
      const [, table, columnsRaw, valuesRaw, odku] = match;
      const columns = columnsRaw.split(",").map((c) => c.trim());
      const rowCount = (valuesRaw.match(/\(\?/g) || []).length;
      const tableMap = this.table(table);
      for (let i = 0; i < rowCount; i += 1) {
        const row: Row = {};
        columns.forEach((column, index) => {
          row[column] = params[i * columns.length + index];
        });
        const key = this.keyOf(table, columns, row);
        if (tableMap.has(key) && !odku) {
          const error = new Error("Duplicate entry") as Error & {
            code: string;
            errno: number;
          };
          error.code = "ER_DUP_ENTRY";
          error.errno = 1062;
          throw error;
        }
        tableMap.set(key, row);
      }
      return [{ affectedRows: rowCount }, []];
    }
    match = normalized.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/);
    if (match) {
      const [, table, setRaw, whereRaw] = match;
      const setColumns = setRaw.split(",").map((part) =>
        part.split("=")[0].trim()
      );
      const whereColumns = whereRaw.split(" AND ").map((part) =>
        part.split("=")[0].trim()
      );
      const keyValues = params.slice(setColumns.length);
      const key = JSON.stringify(keyValues.map((v) => String(v ?? "")));
      const existing = this.table(table).get(key);
      if (!existing) return [{ affectedRows: 0 }, []];
      const changed = setColumns.some(
        (column, index) => existing[column] !== params[index]
      );
      setColumns.forEach((column, index) => {
        existing[column] = params[index];
      });
      void whereColumns;
      return [{ affectedRows: changed ? 1 : 0 }, []];
    }
    match = normalized.match(/^DELETE FROM (\w+) WHERE (.+)$/);
    if (match) {
      const [, table, whereRaw] = match;
      const tableMap = this.table(table);
      if (whereRaw.includes(") IN (")) {
        const keyCount = KEY_COUNT[table] ?? 1;
        for (let i = 0; i < params.length; i += keyCount) {
          tableMap.delete(
            JSON.stringify(
              params.slice(i, i + keyCount).map((v) => String(v ?? ""))
            )
          );
        }
      } else {
        for (const id of params) {
          tableMap.delete(JSON.stringify([String(id ?? "")]));
        }
      }
      return [{ affectedRows: params.length }, []];
    }
    match = normalized.match(/^SELECT .* FROM (\w+) ORDER BY/);
    if (match) return [this.rows(match[1]), []];
    throw new Error(`假 DB 不认识的 SQL: ${normalized}`);
  }
}

/** 模拟一次 persist 事务：引擎暂存与 DB 事务同生共死。 */
async function persist(
  engine: IncrementalPersistence,
  db: FakeDb,
  table: string,
  columns: string,
  rows: unknown[][],
  options?: Parameters<IncrementalPersistence["syncRows"]>[4]
) {
  engine.begin();
  db.beginTx();
  try {
    const stats = await engine.syncRows(db, table, columns, rows, options);
    db.commitTx();
    engine.commit();
    return stats;
  } catch (error) {
    engine.discard();
    db.rollbackTx();
    throw error;
  }
}

const COLS = "(id,company,country)";
const customer = (id: string, company = `Co-${id}`) => [id, company, "CN"];

async function main() {
  // 1) 首次写入 upsert 对齐、绝不推断删除；之后增量只写变更行
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    // DB 预置一行（上次运行/旁路写入），内存里没有
    await db.query(
      "INSERT INTO customers (id,company,country) VALUES (?,?,?)",
      ["c_legacy", "Legacy", "US"]
    );
    db.queries = [];
    const initial = Array.from({ length: 100 }, (_, i) =>
      customer(`c_${i}`)
    );
    const first = await persist(engine, db, "customers", COLS, initial);
    assert.equal(first.firstWrite, true);
    assert.equal(first.deleted, 0, "首次写入绝不推断删除");
    assert.ok(
      db.rows("customers").some((r) => r.id === "c_legacy"),
      "无登记的 DB 行必须保留"
    );
    assert.equal(db.rows("customers").length, 101);

    // 改 1 行：只发 1 条 UPDATE，99 行不写
    db.queries = [];
    const changed = initial.map((row) =>
      row[0] === "c_42" ? customer("c_42", "Renamed") : row
    );
    const stats = await persist(engine, db, "customers", COLS, changed);
    assert.equal(stats.updated, 1);
    assert.equal(stats.unchanged, 99);
    const writes = db.writeQueries();
    assert.equal(writes.length, 1, `只应发 1 条写 SQL，实际 ${writes.length}`);
    assert.ok(writes[0].sql.startsWith("UPDATE customers"));

    // 无变化再 persist：零写 SQL
    db.queries = [];
    const noop = await persist(engine, db, "customers", COLS, changed);
    assert.equal(noop.unchanged, 100);
    assert.equal(db.writeQueries().length, 0, "无变更不许发写 SQL");

    // 新增 1 + 删除 1 + 修改 1：各一条
    db.queries = [];
    const next = changed
      .filter((row) => row[0] !== "c_7")
      .map((row) => (row[0] === "c_8" ? customer("c_8", "Edited") : row))
      .concat([customer("c_new")]);
    const mixed = await persist(engine, db, "customers", COLS, next);
    assert.deepEqual(
      [mixed.inserted, mixed.updated, mixed.deleted],
      [1, 1, 1]
    );
    // 重启后读 DB：新增/修改在，删除的不回来，无登记行还在
    const afterRestart = new Map(db.rows("customers").map((r) => [r.id, r]));
    assert.equal(afterRestart.get("c_8")?.company, "Edited");
    assert.ok(afterRestart.has("c_new"));
    assert.ok(!afterRestart.has("c_7"), "删掉的重启不许回来");
    assert.ok(afterRestart.has("c_legacy"));

    // 显式登记删除无基线行
    const explicit = await persist(engine, db, "customers", COLS, next, {
      explicitDeletedKeys: ["c_legacy"]
    });
    assert.equal(explicit.deleted, 1);
    assert.ok(!db.rows("customers").some((r) => r.id === "c_legacy"));
    console.log("✓ 增量只写变更行 / 新增修改删除同步 / 无登记不删 / 显式登记删");
  }

  // 2) 空内存不误删 + 基线冻结 + 显式删光 + 删到最后一行
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    const warnings: string[] = [];
    await persist(engine, db, "memos", COLS, [
      customer("m_1"),
      customer("m_2"),
      customer("m_3")
    ]);
    const guarded = await persist(engine, db, "memos", COLS, [], {
      logWarn: (m) => warnings.push(m)
    });
    assert.equal(guarded.deleted, 0);
    assert.equal(guarded.skippedDeletes, 3);
    assert.equal(db.rows("memos").length, 3, "空内存绝不误删 DB");
    assert.equal(warnings.length, 1);
    // 冻结后集合部分恢复：旧行不被当已删除批量清掉
    await persist(engine, db, "memos", COLS, [customer("m_1")]);
    assert.equal(db.rows("memos").length, 3);
    // 显式登记删光：照常执行
    const cleared = await persist(engine, db, "memos", COLS, [], {
      explicitDeletedKeys: ["m_1", "m_2", "m_3"]
    });
    assert.equal(cleared.deleted, 3);
    assert.equal(db.rows("memos").length, 0);

    // 逐个删到最后一行（基线 1→0）是正常删除
    await persist(engine, db, "memos", COLS, [customer("m_only")]);
    const last = await persist(engine, db, "memos", COLS, []);
    assert.equal(last.deleted, 1);
    assert.equal(db.rows("memos").length, 0);
    console.log("✓ 空内存不误删 / 基线冻结 / 显式删光 / 删最后一行");
  }

  // 3) 失败回滚不毒化：失败后基线与 DB 都停在上次成功状态，重试成功
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    await persist(engine, db, "deals", COLS, [customer("d_1"), customer("d_2")]);
    db.failNextWrite = true;
    await assert.rejects(
      persist(engine, db, "deals", COLS, [
        customer("d_1", "Broken"),
        customer("d_2"),
        customer("d_3")
      ]),
      /模拟落库失败/
    );
    assert.equal(db.rows("deals").length, 2, "失败事务 DB 已回滚");
    assert.equal(
      db.rows("deals").find((r) => r.id === "d_1")?.company,
      "Co-d_1"
    );
    // 同一变更重试：基线没被污染，正常增量落库
    const retry = await persist(engine, db, "deals", COLS, [
      customer("d_1", "Fixed"),
      customer("d_2"),
      customer("d_3")
    ]);
    assert.deepEqual([retry.inserted, retry.updated], [1, 1]);
    assert.equal(db.rows("deals").length, 3);
    console.log("✓ 失败回滚不毒化，重试成功");
  }

  // 4) 旁路写入分叉自愈
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    await persist(engine, db, "leads", COLS, [customer("l_1")]);
    // 旁路（覆盖记忆转换）直接插 DB 又刷回内存：基线不知道 l_2
    await db.query(
      "INSERT INTO leads (id,company,country) VALUES (?,?,?)",
      ["l_2", "Bypass", "CN"]
    );
    const healed = await persist(engine, db, "leads", COLS, [
      customer("l_1"),
      customer("l_2", "Bypass")
    ]);
    assert.equal(healed.inserted, 1);
    assert.equal(db.rows("leads").length, 2, "撞主键自愈不丢行");
    // 旁路删 DB 行，内存又改了它：UPDATE 0 行补插，内存为准
    await db.query("DELETE FROM leads WHERE id IN (?)", ["l_1"]);
    await persist(engine, db, "leads", COLS, [
      customer("l_1", "Revived"),
      customer("l_2", "Bypass")
    ]);
    assert.equal(
      db.rows("leads").find((r) => r.id === "l_1")?.company,
      "Revived"
    );
    console.log("✓ 旁路分叉自愈（撞主键对齐 / UPDATE 0 行补插）");
  }

  // 5) 复合主键 + users 不推断删除
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    const linkCols = "(exam_id,question_id,sort_order)";
    await persist(engine, db, "exam_question_links", linkCols, [
      ["e_1", "q_1", 1],
      ["e_1", "q_2", 2],
      ["e_2", "q_1", 1]
    ]);
    const stats = await persist(engine, db, "exam_question_links", linkCols, [
      ["e_1", "q_1", 5],
      ["e_2", "q_1", 1]
    ]);
    assert.deepEqual([stats.updated, stats.deleted], [1, 1]);
    assert.equal(db.rows("exam_question_links").length, 2);

    const userCols = "(id,name,email)";
    await persist(
      engine,
      db,
      "users",
      userCols,
      [
        ["u_1", "Admin", "a@test"],
        ["u_2", "Sales", "s@test"]
      ],
      { allowInferredDeletes: false }
    );
    const userStats = await persist(
      engine,
      db,
      "users",
      userCols,
      [["u_1", "Admin", "a@test"]],
      { allowInferredDeletes: false }
    );
    assert.equal(userStats.deleted, 0, "users 绝不推断删除");
    assert.equal(db.rows("users").length, 2);
    console.log("✓ 复合主键增量 / users 不推断删除");
  }

  // 6) 13 类集合走增量 + module_state 未变更跳写
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    const def = memoryCollectionDef("mailTemplates");
    const items = [
      { id: "t_1", teamId: "team_1", name: "A", updatedAt: "2026-12-11T00:00:00.000Z" },
      { id: "t_2", teamId: "team_1", name: "B", updatedAt: "2026-12-11T00:00:00.000Z" }
    ];
    engine.begin();
    db.beginTx();
    await persistMemoryCollection(db, def, items, { engine });
    db.commitTx();
    engine.commit();
    db.queries = [];
    engine.begin();
    db.beginTx();
    await persistMemoryCollection(
      db,
      def,
      [{ ...items[0], name: "A2" }],
      { engine }
    );
    db.commitTx();
    engine.commit();
    const writes = db.writeQueries();
    assert.equal(writes.length, 2, "改 1 删 1 只发 UPDATE+DELETE");
    const loaded = await loadMemoryCollection(db, def);
    assert.deepEqual(
      loaded.map((item) => item.name),
      ["A2"],
      "重启后模板还在、删掉的不回来"
    );

    const moduleDb = new FakeDb();
    // module_state 的 SQL 形态与假 DB 的通用 INSERT 兼容（单主键表名不同）
    setModuleStatePoolForTest({
      query: (sql: string, params?: unknown[]) =>
        moduleDb.query(
          sql.replace(
            "INSERT INTO module_state_records (collection, record_id, team_id, payload_json, updated_at)",
            "INSERT INTO module_state_records (collection,record_id,team_id,payload_json,updated_at)"
          ),
          params
        )
    });
    persistModuleRecord("auto_search_configs", "asc_1", "team_1", {
      id: "asc_1",
      name: "X"
    });
    persistModuleRecord("auto_search_configs", "asc_1", "team_1", {
      id: "asc_1",
      name: "X"
    });
    await flushModuleStateWrites();
    assert.equal(
      moduleDb.writeQueries().length,
      1,
      "module_state 未变更跳写"
    );
    persistModuleRecord("auto_search_configs", "asc_1", "team_1", {
      id: "asc_1",
      name: "Y"
    });
    await flushModuleStateWrites();
    assert.equal(moduleDb.writeQueries().length, 2, "变更后照常写");
    deleteModuleRecord("auto_search_configs", "asc_1");
    await flushModuleStateWrites();
    persistModuleRecord("auto_search_configs", "asc_1", "team_1", {
      id: "asc_1",
      name: "Y"
    });
    await flushModuleStateWrites();
    assert.equal(
      moduleDb.writeQueries().length,
      4,
      "删后重建同内容不许被跳写缓存误杀"
    );
    setModuleStatePoolForTest(null);
    console.log("✓ 13 类集合增量 / module_state 跳写");
  }

  console.log("incremental-persistence-test: 全部通过");
}

await main();
