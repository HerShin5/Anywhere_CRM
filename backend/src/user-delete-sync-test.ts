/**
 * 止血第 2 件回归：删账号重启复活。
 *
 * persistAll 对 users 只 upsert 不删，routes/iam.ts 删内存后 persist，
 * DB 行还在，重启 loadUsers 又把账号读回来。
 * 修复后删除只认显式登记的 id（markUsersDeleted），本测试用假连接
 * 模拟 DB users 表验证三条护栏：
 * 1) 删一个 -> DB 行没了（重启 load 不回来），其他人不受影响；
 * 2) 内存 users 为空但没有显式登记 -> 一条删除 SQL 都不发，
 *    DB 用户一个不少（防加载失败误删全部）；
 * 3) 登记的 id 仍在内存里（删了又恢复）-> 跳过不删。
 */
import assert from "node:assert/strict";
import { deleteExplicitUsers } from "./mysql-store.js";

class FakeConnection {
  dbUsers = new Set<string>(["u_admin", "u_sales_1", "u_sales_2"]);
  queries: string[] = [];

  async query(sql: string, params: unknown[] = []): Promise<unknown> {
    this.queries.push(sql);
    if (sql.startsWith("DELETE FROM users WHERE id IN")) {
      for (const id of params) this.dbUsers.delete(String(id));
    }
    return [[], []];
  }

  /** 模拟重启 loadUsers：DB 里剩谁，谁就回来。 */
  loadUserIdsAfterRestart(): string[] {
    return [...this.dbUsers].sort();
  }
}

async function main() {
  // 1) 删一个，重启不复活
  {
    const connection = new FakeConnection();
    const deleted = await deleteExplicitUsers(
      connection,
      ["u_sales_1"],
      new Set(["u_admin", "u_sales_2"])
    );
    assert.deepEqual(deleted, ["u_sales_1"]);
    assert.deepEqual(connection.loadUserIdsAfterRestart(), [
      "u_admin",
      "u_sales_2"
    ]);
    // 依赖行先删、users 本行最后删（外键顺序）
    const tables = connection.queries.map(
      (sql) => sql.match(/^DELETE FROM (\w+)/)?.[1]
    );
    assert.deepEqual(tables, [
      "member_permission_grants",
      "member_role_assignments",
      "organization_memberships",
      "authorization_revisions",
      "tenant_memberships",
      "platform_operators",
      "users"
    ]);
  }

  // 2) 内存为空、无显式登记：绝不删 DB 用户
  {
    const connection = new FakeConnection();
    const deleted = await deleteExplicitUsers(connection, [], new Set());
    assert.deepEqual(deleted, []);
    assert.equal(connection.queries.length, 0, "不许发任何删除 SQL");
    assert.deepEqual(connection.loadUserIdsAfterRestart(), [
      "u_admin",
      "u_sales_1",
      "u_sales_2"
    ]);
  }

  // 3) 登记 id 仍在内存：跳过
  {
    const connection = new FakeConnection();
    const deleted = await deleteExplicitUsers(
      connection,
      ["u_sales_1"],
      new Set(["u_admin", "u_sales_1", "u_sales_2"])
    );
    assert.deepEqual(deleted, []);
    assert.equal(connection.queries.length, 0);
    assert.equal(connection.dbUsers.size, 3);
  }

  // 4) 重复/空 id 去重过滤
  {
    const connection = new FakeConnection();
    const deleted = await deleteExplicitUsers(
      connection,
      ["u_sales_2", "u_sales_2", ""],
      new Set(["u_admin", "u_sales_1"])
    );
    assert.deepEqual(deleted, ["u_sales_2"]);
    assert.deepEqual(connection.loadUserIdsAfterRestart(), [
      "u_admin",
      "u_sales_1"
    ]);
  }

  console.log(
    "user-delete-sync-test: 删一个不复活 + 内存为空不误删 + 在内存不删 全过"
  );
}

await main();
