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
 * 6) 旁路写入分叉自愈（撞主键按主键对齐、UPDATE 0 行补插）；
 * 7) 复合主键、users 不推断删除、13 类集合与 module_state 覆盖；
 * 8) 撞二级唯一键报错不覆盖另一行（无邮箱双账号不串号）；
 * 9) 启动播种基线后第一次删除落库不复活；
 * 10) 删光显式登记（filterRowsAndMarkDeleted）+ 空内存护栏保留。
 * 全部测试数据/假库，不碰真实记录。
 */
import assert from "node:assert/strict";
import {
  CollectionFingerprintTracker,
  fingerprintCollection,
  IncrementalPersistence
} from "./incremental-persistence.js";
import {
  memoryCollectionDef,
  persistMemoryCollection,
  loadMemoryCollection,
  seedMemoryCollectionBaseline
} from "./memory-collections-persistence.js";
import {
  filterCompositeRowsAndMarkDeleted,
  filterRowsAndMarkDeleted
} from "./store.js";
import { userEmailForDb } from "./mysql-store.js";
import {
  deleteModuleRecord,
  flushModuleStateWrites,
  persistModuleRecord,
  setModuleStatePoolForTest
} from "./module-state-persistence.js";

type Row = Record<string, unknown>;

const KEY_COUNT: Record<string, number> = { exam_question_links: 2 };
/** 二级唯一键（NULL 可重复，与 MySQL 一致）：users 邮箱/用户名等。 */
const UNIQUE_COLUMNS: Record<string, string[]> = {
  users: ["email", "username"],
  widgets: ["code"]
};

function duplicateKeyError(): Error & { code: string; errno: number } {
  const error = new Error("Duplicate entry") as Error & {
    code: string;
    errno: number;
  };
  error.code = "ER_DUP_ENTRY";
  error.errno = 1062;
  return error;
}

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
        // 冲突行：同主键，或二级唯一键值被另一行占用（NULL 不冲突）。
        let conflict: Row | undefined = tableMap.get(key);
        if (!conflict) {
          for (const uniqueColumn of UNIQUE_COLUMNS[table] ?? []) {
            const value = row[uniqueColumn];
            if (value === null || value === undefined) continue;
            conflict = [...tableMap.values()].find(
              (existing) => existing[uniqueColumn] === value
            );
            if (conflict) break;
          }
        }
        if (conflict && !odku) throw duplicateKeyError();
        if (conflict && odku) {
          // 真实 MySQL ODKU 语义：更新冲突的那一行（可能是另一行！）
          // ——旧版整表 upsert 正是这样把另一行整行覆盖的。
          const assignments = odku
            .replace(/^ ON DUPLICATE KEY UPDATE /, "")
            .split(",")
            .map((part) => part.split("=")[0].trim());
          for (const column of assignments) conflict[column] = row[column];
          continue;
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
      for (const uniqueColumn of UNIQUE_COLUMNS[table] ?? []) {
        const index = setColumns.indexOf(uniqueColumn);
        if (index < 0) continue;
        const value = params[index];
        if (value === null || value === undefined) continue;
        const clash = [...this.table(table).entries()].some(
          ([otherKey, other]) =>
            otherKey !== key && other[uniqueColumn] === value
        );
        if (clash) throw duplicateKeyError();
      }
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
    match = normalized.match(/^SELECT .+ FROM (\w+) WHERE .+ IN \(.+\)$/);
    if (match) {
      const table = match[1];
      const keyCount = KEY_COUNT[table] ?? 1;
      const wanted = new Set<string>();
      for (let i = 0; i < params.length; i += keyCount) {
        wanted.add(
          JSON.stringify(
            params.slice(i, i + keyCount).map((v) => String(v ?? ""))
          )
        );
      }
      return [
        this.rows(table).filter((row) =>
          wanted.has(
            JSON.stringify(
              Object.values(row)
                .slice(0, keyCount)
                .map((v) => String(v ?? ""))
            )
          )
        ),
        []
      ];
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
    assert.equal(healed.updated, 1, "撞主键按主键对齐（计 updated）");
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

  // 7) 撞二级唯一键：报错不覆盖另一行；无邮箱双账号不串号
  {
    // 邮箱落库映射：空串/纯空白 -> NULL（唯一键允许多个 NULL）
    assert.equal(userEmailForDb(""), null);
    assert.equal(userEmailForDb("   "), null);
    assert.equal(userEmailForDb(null), null);
    assert.equal(userEmailForDb(" a@test "), "a@test");

    const userCols = "(id,name,email)";
    const noEmail = (id: string, name: string) => [
      id,
      name,
      userEmailForDb("")
    ];

    // 第一个无邮箱账号已在 DB（老数据邮箱还是空串），建第二个：
    // 首次对齐不得覆盖第一个，两个账号各自独立。
    {
      const engine = new IncrementalPersistence();
      const db = new FakeDb();
      await db.query(
        "INSERT INTO users (id,name,email) VALUES (?,?,?)",
        ["u_1", "First", ""]
      );
      await persist(
        engine,
        db,
        "users",
        userCols,
        [noEmail("u_1", "First"), noEmail("u_2", "Second")],
        { allowInferredDeletes: false }
      );
      const byId = new Map(db.rows("users").map((r) => [r.id, r]));
      assert.equal(db.rows("users").length, 2, "两个无邮箱账号都要在");
      assert.equal(byId.get("u_1")?.name, "First", "第一个账号不许被覆盖");
      assert.equal(byId.get("u_1")?.email, null, "老空串邮箱对齐为 NULL");
      assert.equal(byId.get("u_2")?.name, "Second");
      // 再建第三个无邮箱账号（增量 inserts 路径）同样不撞
      await persist(
        engine,
        db,
        "users",
        userCols,
        [
          noEmail("u_1", "First"),
          noEmail("u_2", "Second"),
          noEmail("u_3", "Third")
        ],
        { allowInferredDeletes: false }
      );
      assert.equal(db.rows("users").length, 3);
    }

    // 新账号邮箱与已有账号重复（增量 inserts）：报错，另一行原样
    {
      const engine = new IncrementalPersistence();
      const db = new FakeDb();
      await persist(engine, db, "users", userCols, [["u_1", "First", "a@test"]], {
        allowInferredDeletes: false
      });
      await assert.rejects(
        persist(
          engine,
          db,
          "users",
          userCols,
          [
            ["u_1", "First", "a@test"],
            ["u_2", "Impostor", "a@test"]
          ],
          { allowInferredDeletes: false }
        ),
        /二级唯一键/,
        "撞邮箱唯一键必须报错"
      );
      assert.equal(db.rows("users").length, 1, "事务回滚，不留半行");
      assert.equal(db.rows("users")[0].name, "First", "另一行不许被覆盖");
    }

    // 首次写入时内存行撞 DB 另一行邮箱：同样报错不覆盖
    {
      const engine = new IncrementalPersistence();
      const db = new FakeDb();
      await db.query(
        "INSERT INTO users (id,name,email) VALUES (?,?,?)",
        ["u_1", "First", "a@test"]
      );
      await assert.rejects(
        persist(engine, db, "users", userCols, [["u_2", "Impostor", "a@test"]], {
          allowInferredDeletes: false
        }),
        /二级唯一键/
      );
      assert.equal(db.rows("users").length, 1);
      assert.equal(db.rows("users")[0].name, "First");
    }

    // 改邮箱改成另一账号的邮箱：UPDATE 撞唯一键报错，两行都不动
    {
      const engine = new IncrementalPersistence();
      const db = new FakeDb();
      await persist(
        engine,
        db,
        "users",
        userCols,
        [
          ["u_1", "First", "a@test"],
          ["u_2", "Second", "b@test"]
        ],
        { allowInferredDeletes: false }
      );
      await assert.rejects(
        persist(
          engine,
          db,
          "users",
          userCols,
          [
            ["u_1", "First", "a@test"],
            ["u_2", "Second", "a@test"]
          ],
          { allowInferredDeletes: false }
        ),
        /Duplicate entry/
      );
      const byId = new Map(db.rows("users").map((r) => [r.id, r]));
      assert.equal(byId.get("u_1")?.email, "a@test");
      assert.equal(byId.get("u_2")?.email, "b@test", "回滚后原邮箱还在");
    }

    // 通用表（代表 28 张带二级唯一键的表）：code 唯一，撞键不覆盖
    {
      const engine = new IncrementalPersistence();
      const db = new FakeDb();
      const widgetCols = "(id,code,name)";
      await persist(engine, db, "widgets", widgetCols, [["w_1", "A", "One"]]);
      await assert.rejects(
        persist(engine, db, "widgets", widgetCols, [
          ["w_1", "A", "One"],
          ["w_2", "A", "Two"]
        ]),
        /二级唯一键/
      );
      assert.equal(db.rows("widgets").length, 1);
      assert.equal(db.rows("widgets")[0].name, "One");
      // UPDATE 0 行补插时唯一键已被另一行占用：报错不覆盖
      await db.query("DELETE FROM widgets WHERE id IN (?)", ["w_1"]);
      await db.query(
        "INSERT INTO widgets (id,code,name) VALUES (?,?,?)",
        ["w_9", "A", "Bypass"]
      );
      await assert.rejects(
        persist(engine, db, "widgets", widgetCols, [["w_1", "A", "Renamed"]]),
        /二级唯一键/
      );
      assert.equal(
        db.rows("widgets").find((r) => r.id === "w_9")?.name,
        "Bypass",
        "旁路行不许被补插覆盖"
      );
    }
    console.log("✓ 二级唯一键冲突报错不覆盖 / 无邮箱双账号不串号");
  }

  // 8) 启动播种基线：重启后第一次删除落库不复活；护栏保留
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    // 模拟上次运行落库 + 本次启动加载进内存
    for (const row of [customer("c_1"), customer("c_2"), customer("c_3")]) {
      await db.query(
        "INSERT INTO customers (id,company,country) VALUES (?,?,?)",
        row
      );
    }
    engine.seedBaseline("customers", COLS, [
      customer("c_1"),
      customer("c_2"),
      customer("c_3")
    ]);
    // 重启后第一次 persist 就删一行：必须落库（旧版首次写入不推断
    // 删除，删掉的行重启复活）
    const first = await persist(engine, db, "customers", COLS, [
      customer("c_1"),
      customer("c_3")
    ]);
    assert.equal(first.firstWrite, false, "播种后不是首次写入");
    assert.equal(first.deleted, 1, "第一次删除必须落库");
    assert.ok(
      !db.rows("customers").some((r) => r.id === "c_2"),
      "删掉的重启不许回来"
    );
    // 无变更 persist 零写 SQL（播种哈希与落库哈希可比）
    db.queries = [];
    const noop = await persist(engine, db, "customers", COLS, [
      customer("c_1"),
      customer("c_3")
    ]);
    assert.equal(noop.unchanged, 2);
    assert.equal(db.writeQueries().length, 0);
    // 播种后空内存仍不误删（防误删护栏保留）
    const guarded = await persist(engine, db, "customers", COLS, [], {
      logWarn: () => undefined
    });
    assert.equal(guarded.deleted, 0);
    assert.equal(guarded.skippedDeletes, 2);
    assert.equal(db.rows("customers").length, 2);
    console.log("✓ 播种后首次删除落库 / 空内存护栏保留");
  }

  // 9) 删光显式登记：独立站级联场景 + 复合主键 + 集合播种
  {
    const engine = new IncrementalPersistence();
    const db = new FakeDb();
    const def = memoryCollectionDef("sitePages");
    const pages = [
      { id: "p_1", siteId: "s_1", teamId: "t_1", title: "首页", updatedAt: "2026-12-11T00:00:00.000Z" },
      { id: "p_2", siteId: "s_1", teamId: "t_1", title: "产品", updatedAt: "2026-12-11T00:00:00.000Z" },
      { id: "p_3", siteId: "s_1", teamId: "t_1", title: "联系", updatedAt: "2026-12-11T00:00:00.000Z" }
    ];
    engine.begin();
    db.beginTx();
    await persistMemoryCollection(db, def, pages, { engine });
    db.commitTx();
    engine.commit();
    assert.equal(db.rows("site_pages").length, 3);

    // 删站点连带清页面：filterRowsAndMarkDeleted 登记被删 id，
    // 集合删到空也照常落库（旧版零调用登记，被护栏拦下复活）
    const registered = new Map<string, Array<string | string[]>>();
    const fakeStore = {
      markRowsDeleted: (table: string, ids: Array<string | string[]>) => {
        registered.set(table, [...(registered.get(table) ?? []), ...ids]);
      }
    };
    const remaining = filterRowsAndMarkDeleted(
      fakeStore,
      "site_pages",
      pages,
      (page) => page.siteId !== "s_1"
    );
    assert.equal(remaining.length, 0);
    assert.deepEqual(registered.get("site_pages"), ["p_1", "p_2", "p_3"]);
    engine.begin();
    db.beginTx();
    await persistMemoryCollection(db, def, remaining, {
      engine,
      explicitDeletedKeys: registered.get("site_pages")
    });
    db.commitTx();
    engine.commit();
    assert.equal(db.rows("site_pages").length, 0, "显式登记删光必须落库");

    // 集合播种 + 复合主键显式删光
    const engine2 = new IncrementalPersistence();
    const db2 = new FakeDb();
    const linkCols = "(exam_id,question_id,sort_order)";
    for (const row of [["e_1", "q_1", 1], ["e_1", "q_2", 2]]) {
      await db2.query(
        "INSERT INTO exam_question_links (exam_id,question_id,sort_order) VALUES (?,?,?)",
        row
      );
    }
    engine2.seedBaseline("exam_question_links", linkCols, [
      ["e_1", "q_1", 1],
      ["e_1", "q_2", 2]
    ]);
    const links = [
      { examId: "e_1", questionId: "q_1" },
      { examId: "e_1", questionId: "q_2" }
    ];
    const registered2 = new Map<string, Array<string | string[]>>();
    const remainingLinks = filterCompositeRowsAndMarkDeleted(
      {
        markRowsDeleted: (table: string, ids: Array<string | string[]>) => {
          registered2.set(table, ids);
        }
      },
      "exam_question_links",
      links,
      (link) => link.examId !== "e_1",
      (link) => [link.examId, link.questionId]
    );
    assert.equal(remainingLinks.length, 0);
    const cleared = await persist(
      engine2,
      db2,
      "exam_question_links",
      linkCols,
      [],
      { explicitDeletedKeys: registered2.get("exam_question_links") }
    );
    assert.equal(cleared.deleted, 2, "复合主键显式删光必须落库");
    assert.equal(db2.rows("exam_question_links").length, 0);

    // 13 类集合播种：加载后删一行第一次 persist 就落库
    const engine3 = new IncrementalPersistence();
    const db3 = new FakeDb();
    engine3.begin();
    db3.beginTx();
    await persistMemoryCollection(db3, def, pages, { engine: engine3 });
    db3.commitTx();
    engine3.commit();
    const restarted = new IncrementalPersistence();
    seedMemoryCollectionBaseline(restarted, def, pages);
    restarted.begin();
    db3.beginTx();
    await persistMemoryCollection(db3, def, pages.slice(0, 2), {
      engine: restarted
    });
    db3.commitTx();
    restarted.commit();
    assert.equal(db3.rows("site_pages").length, 2, "播种后首次删除落库");
    console.log("✓ 删光显式登记落库 / 复合主键删光 / 集合播种");
  }

  // 11) 集合指纹整表跳过（2026-12-20 批量写入中档修复）：
  // 新建/原地同长度编辑/删除/嵌套改动必改指纹；未变跳过；
  // 失败 discard 后指纹不前进；重启播种后未变跳过、删除落库。
  {
    const items = [
      { id: "w_1", name: "听澜写入1220甲", tags: ["a"], meta: { level: 1 } },
      { id: "w_2", name: "听澜写入1220乙", tags: [], meta: { level: 2 } }
    ];
    const fp0 = fingerprintCollection(items);
    assert.ok(fp0);
    assert.equal(fingerprintCollection(structuredClone(items)), fp0, "同内容指纹一致");
    items[0].name = "听澜写入1220丙"; // 同长度原地编辑
    assert.notEqual(fingerprintCollection(items), fp0, "同长度原地编辑必须改指纹");
    items[0].name = "听澜写入1220甲";
    items[0].tags.push("b"); // 嵌套数组改动
    assert.notEqual(fingerprintCollection(items), fp0, "嵌套改动必须改指纹");
    items[0].tags.pop();
    items.push({ id: "w_3", name: "新", tags: [], meta: { level: 3 } });
    assert.notEqual(fingerprintCollection(items), fp0, "新建必须改指纹");
    items.pop();
    items.splice(1, 1);
    assert.notEqual(fingerprintCollection(items), fp0, "删除必须改指纹");
    const cyclic: Record<string, unknown> = { id: "c" };
    cyclic.self = cyclic;
    assert.equal(fingerprintCollection([cyclic]), null, "循环引用放弃指纹按已变更处理");

    // 跟踪器事务语义 + 跨集合联动（改 A 不影响 B 的跳过判定）
    const tracker = new CollectionFingerprintTracker();
    tracker.seed("customers", fp0);
    tracker.seed("deals", "deal-fp");
    assert.equal(tracker.isUnchanged("customers", fp0), true);
    assert.equal(tracker.isUnchanged("deals", "deal-fp"), true, "跨集合互不影响");
    tracker.begin();
    tracker.stage("customers", "fp-new");
    assert.equal(tracker.isUnchanged("customers", "fp-new"), true, "暂存期内按新指纹判");
    tracker.discard();
    assert.equal(tracker.isUnchanged("customers", fp0), true, "回滚后指纹不前进");
    assert.equal(tracker.isUnchanged("customers", "fp-new"), false, "失败变更下次必重比");
    tracker.begin();
    tracker.stage("customers", "fp-new");
    tracker.commit();
    assert.equal(tracker.isUnchanged("customers", "fp-new"), true, "提交后新指纹生效");
    assert.equal(tracker.isUnchanged("unknown_table", "fp-new"), false, "无基线不跳过");
    assert.equal(tracker.isUnchanged("customers", null), false, "指纹为空不跳过");

    // 重启：新引擎+新跟踪器播种后，未变跳过、第一次删除落库
    const dbR = new FakeDb();
    const colsR = "(id,name)";
    const rowsR = [["r_1", "甲"], ["r_2", "乙"]];
    for (const row of rowsR) {
      await dbR.query("INSERT INTO widgets_r (id,name) VALUES (?,?)", row);
    }
    const engineR = new IncrementalPersistence();
    engineR.seedBaseline("widgets_r", colsR, rowsR);
    const trackerR = new CollectionFingerprintTracker();
    trackerR.seed("widgets_r", fingerprintCollection(rowsR));
    assert.equal(
      trackerR.isUnchanged("widgets_r", fingerprintCollection(structuredClone(rowsR))),
      true,
      "重启后未变可跳过"
    );
    const afterDelete = rowsR.slice(0, 1);
    assert.equal(
      trackerR.isUnchanged("widgets_r", fingerprintCollection(afterDelete)),
      false,
      "重启后删除必改指纹"
    );
    const delStats = await persist(engineR, dbR, "widgets_r", colsR, afterDelete);
    assert.equal(delStats.deleted, 1);
    assert.equal(dbR.rows("widgets_r").length, 1, "重启后删除落库不复活");
    console.log("✓ 集合指纹整表跳过（新建/同长度编辑/删除/嵌套/跨集合/回滚/重启）");
  }

  console.log("incremental-persistence-test: 全部通过");
}

await main();
