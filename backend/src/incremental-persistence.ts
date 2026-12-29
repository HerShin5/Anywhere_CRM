import { createHash } from "node:crypto";

/**
 * 大修第 3 件：数据层增量落库引擎（快照 diff）。
 *
 * 背景：persistAll 原来每次保存把 89 张表整表 DELETE + 全量 INSERT
 * （外加 13 类内存集合专表同样的全表重写），数据量越大每次保存越慢，
 * 且内存一旦异常为空，整表删除会把 DB 一起清空。
 *
 * 选型（为什么是快照 diff，不是脏跟踪）：
 * - 脏跟踪要改 378 处 persist 调用方和 226 处删除点（filter/splice
 *   直接改数组），漏改一处就丢数据或删不掉，风险最高；
 * - 快照 diff 只改 replaceRows/upsertRows 这一个收口：调用方接口
 *   完全不变，映射函数（字段→列）原样复用，只对映射后的行值做
 *   哈希，与「上次成功落库的基线」比对，只写新增/变更/删除行。
 *
 * 删除护栏（推广删账号的显式登记原则）：
 * - 删除候选只来自两个登记册：基线登记（本进程成功落库过、现在
 *   内存里没了的行）和显式登记（markRowsDeleted 登记的 id）。
 *   绝不按「DB 有、内存没有」推断删除——加载失败/内存为空时，
 *   DB 里没进过基线的行一条都不会被删；
 * - 空集合护栏：基线有 ≥2 行而当前集合为空、且无显式登记覆盖时，
 *   判定为疑似内存异常，拒绝推断删除并冻结该表基线（下次写入
 *   按首次写入 upsert 全量对齐），宁可重启后数据回来，不可误删。
 *   逐个删到只剩 0 条（基线 1→0）是正常删除，照常同步；
 *   一次删光多条请走显式登记。
 * - 首次写入（该表尚无基线）：只对齐当前行、绝不推断删除，成功后
 *   建立基线。正常启动时基线由启动加载数据播种（seedBaseline），
 *   首次 persist 就是真 diff，重启后第一次删除也能落库；只有没播种
 *   成功/基线被空集合护栏冻结的表才走首次写入对齐。
 *
 * 撞键语义（审计第 2 轮修复）：INSERT 撞键只允许主键冲突时按主键
 * UPDATE 对齐（旁路写入自愈）；撞二级唯一键（如 users.email）说明
 * 这行与 DB 里另一行冲突，绝不许用 ON DUPLICATE KEY UPDATE 把
 * 另一行整行覆盖（静默合并/串号），必须报错让事务回滚。判定方法：
 * 撞键后按主键查 DB——主键行存在才是主键冲突（或同行更新时再撞
 * 二级键，由 UPDATE 本身报错）；主键行不存在，冲突必然来自二级
 * 唯一键，直接抛错。users 无邮箱落 NULL（唯一键允许多个 NULL），
 * 建第二个无邮箱账号不再撞第一个的空串邮箱。
 *
 * 事务一致性：基线变更先暂存（begin/commit/discard），与调用方
 * 的 DB 事务同生共死——commit 后才应用到基线，rollback 直接丢弃
 * 暂存，失败不毒化（与 persistence-guard 的内存回滚配合：内存
 * 回滚到上次成功快照，基线也停留在上次成功状态，下一次 diff
 * 自然干净）。
 *
 * 写入形态：
 * - 新增行：批量 INSERT（分批，避免超 max_allowed_packet）；
 * - 变更行：逐行 UPDATE ... WHERE 主键（不用 ON DUPLICATE KEY
 *   UPDATE，避免唯一键交换时误更新到另一行；真冲突就让事务
 *   失败回滚，fail-safe）；
 * - 删除行：批量 DELETE WHERE 主键 IN (...)，且在 INSERT 之前
 *   执行，先释放唯一键值；
 * - 首次写入/撞键对齐：批量 INSERT，撞键逐行甄别（见上），
 *   只有主键冲突才 UPDATE，二级唯一键冲突报错。
 *
 * 已知代价（如实说明）：映射里含随机 IV 加密的列（users 的
 * smtp/imap/dkim 密文、13 类集合里带 secret 的行）每次哈希都
 * 不同，这些行每次 persist 都会被 UPDATE 一次（users 和带密钥
 * 的配置行数量都很小，可接受）；映射里用当前时间兜底的日期列
 * 同理。正确性不受影响，只是少省一点写。
 */

export interface IncrementalExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface IncrementalSyncOptions {
  /** 主键列数（列清单前 N 列），默认 1；exam_question_links 为 2。 */
  keyColumnCount?: number;
  /** 显式登记删除的键值（单主键传 id 字符串；复合主键传数组）。 */
  explicitDeletedKeys?: Array<string | unknown[]>;
  /**
   * 是否允许按基线推断删除。users 传 false：删账号只认显式登记
   * 并走 IAM 依赖级联（deleteExplicitUsers），这里只做增量 upsert。
   */
  allowInferredDeletes?: boolean;
  logWarn?: (message: string) => void;
}

export interface IncrementalSyncStats {
  table: string;
  firstWrite: boolean;
  inserted: number;
  updated: number;
  deleted: number;
  /** 空集合护栏拦下、未执行的推断删除数。 */
  skippedDeletes: number;
  unchanged: number;
}

/** 复合主键表登记：表名 → 主键列数。其余表主键都是列清单第一列。 */
const TABLE_KEY_COLUMN_COUNT: Record<string, number> = {
  exam_question_links: 2
};

const WRITE_CHUNK_SIZE = 200;

type RowMap = Map<string, string>; // 键字符串 -> 行值哈希

function serializeValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (Buffer.isBuffer(value)) return `buffer:${value.toString("base64")}`;
  switch (typeof value) {
    case "string":
      return `s:${JSON.stringify(value)}`;
    case "number":
      return `n:${Object.is(value, -0) ? "0" : String(value)}`;
    case "boolean":
      return `b:${value ? "1" : "0"}`;
    case "bigint":
      return `bi:${value.toString()}`;
    case "object": {
      if (Array.isArray(value)) {
        return `a:[${value.map(serializeValue).join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      return `o:{${keys
        .map((key) => `${JSON.stringify(key)}:${serializeValue(record[key])}`)
        .join(",")}}`;
    }
    default:
      return `x:${String(value)}`;
  }
}

export function hashRowValues(values: unknown[]): string {
  // 快路径：全原始值（绝大多数行）用原生 JSON 序列化再 sha256，
  // 比逐值 serializeValue 拼接快约一倍；含对象/Date/Buffer/
  // undefined 时走原序列化，保证 undefined 与 null 等可区分。
  const primitive = values.every(
    (value) =>
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
  );
  return createHash("sha256")
    .update(
      primitive
        ? JSON.stringify(values)
        : values.map(serializeValue).join("\u0001")
    )
    .digest("hex");
}

function keyString(keyValues: unknown[]): string {
  return JSON.stringify(
    keyValues.map((value) =>
      value === null || value === undefined ? "" : String(value)
    )
  );
}

function parseColumns(columns: string): string[] {
  return columns
    .slice(1, -1)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

interface PreparedRow {
  key: string;
  keyValues: unknown[];
  hash: string;
  values: unknown[];
}

export class IncrementalPersistence {
  private baseline = new Map<string, RowMap>();
  private staged: Map<string, RowMap | null> | null = null;

  /** 事务开始：后续 syncRows 的基线变更只暂存，不立即生效。 */
  begin(): void {
    if (this.staged) {
      throw new Error("增量落库基线暂存已开启，不允许嵌套事务");
    }
    this.staged = new Map();
  }

  /** DB 事务 commit 成功后调用：暂存基线正式生效。 */
  commit(): void {
    if (!this.staged) return;
    for (const [table, rowMap] of this.staged) {
      if (rowMap === null) this.baseline.delete(table);
      else this.baseline.set(table, rowMap);
    }
    this.staged = null;
  }

  /** DB 事务 rollback 后调用：丢弃暂存，基线保持上次成功状态。 */
  discard(): void {
    this.staged = null;
  }

  /** 新 store 启动时调用：清掉旧基线，随后用加载数据播种。 */
  reset(): void {
    this.baseline.clear();
    this.staged = null;
  }

  /**
   * 用启动时从 DB 加载的数据播种基线（审计第 2 轮修复）：内存与 DB
   * 此刻一致，基线即「上次成功落库状态」，重启后第一次 persist 就是
   * 真 diff——第一次删除能落库、不复活。播种只记哈希不发 SQL；
   * 加载子集（如带 LIMIT 的集合）也安全：没进基线的 DB 行永远不会
   * 被推断删除。重复主键与 syncRows 同语义抛错，调用方应捕获并
   * 退回首次写入对齐（不许播种失败拖垮启动）。
   */
  seedBaseline(
    table: string,
    columns: string,
    rows: unknown[][],
    options: { keyColumnCount?: number } = {}
  ): void {
    void columns;
    const keyCount =
      options.keyColumnCount ?? TABLE_KEY_COLUMN_COUNT[table] ?? 1;
    const rowMap: RowMap = new Map();
    for (const values of rows) {
      const key = keyString(values.slice(0, keyCount));
      if (rowMap.has(key)) {
        throw new Error(
          `增量落库基线播种 ${table} 存在重复主键 ${key}，拒绝播种`
        );
      }
      rowMap.set(key, hashRowValues(values));
    }
    this.baseline.set(table, rowMap);
  }

  /** 本事务已同步的表（commit 前调用，用于只清已消费的显式登记）。 */
  stagedTables(): string[] {
    return this.staged ? [...this.staged.keys()] : [];
  }

  /** 仅供测试/排查：某表基线行数（无基线返回 -1）。 */
  baselineSize(table: string): number {
    return this.baseline.get(table)?.size ?? -1;
  }

  private stageBaseline(table: string, rowMap: RowMap | null): void {
    if (this.staged) {
      this.staged.set(table, rowMap);
    } else if (rowMap === null) {
      // 无暂存上下文 = 调用方 autocommit，立即生效。
      this.baseline.delete(table);
    } else {
      this.baseline.set(table, rowMap);
    }
  }

  private currentBaseline(table: string): RowMap | undefined {
    if (this.staged?.has(table)) {
      return this.staged.get(table) ?? undefined;
    }
    return this.baseline.get(table);
  }

  /**
   * 把一张表的当前全量行增量同步到 DB。rows 是映射后的列值数组，
   * columns 是 "(id,col2,...)" 形式的列清单（与原 replaceRows 一致）。
   * 调用方负责事务：syncRows 只发 SQL，不 begin/commit。
   */
  async syncRows(
    executor: IncrementalExecutor,
    table: string,
    columns: string,
    rows: unknown[][],
    options: IncrementalSyncOptions = {}
  ): Promise<IncrementalSyncStats> {
    const names = parseColumns(columns);
    const keyCount =
      options.keyColumnCount ?? TABLE_KEY_COLUMN_COUNT[table] ?? 1;
    const keyNames = names.slice(0, keyCount);
    const allowInferredDeletes = options.allowInferredDeletes !== false;
    const logWarn =
      options.logWarn ?? ((message: string) => console.error(message));

    const prepared: PreparedRow[] = [];
    const current: RowMap = new Map();
    for (const values of rows) {
      const keyValues = values.slice(0, keyCount);
      const key = keyString(keyValues);
      if (current.has(key)) {
        // 与原全表 INSERT 撞主键同语义：整事务失败，不静默吞行。
        throw new Error(
          `增量落库 ${table} 存在重复主键 ${key}，拒绝写入`
        );
      }
      const hash = hashRowValues(values);
      current.set(key, hash);
      prepared.push({ key, keyValues, hash, values });
    }

    const explicitKeys = new Set<string>();
    const explicitKeyValues = new Map<string, unknown[]>();
    for (const entry of options.explicitDeletedKeys ?? []) {
      const keyValues = Array.isArray(entry) ? entry : [entry];
      const key = keyString(keyValues);
      if (!current.has(key)) {
        explicitKeys.add(key);
        explicitKeyValues.set(key, keyValues);
      }
    }

    const base = this.currentBaseline(table);
    const stats: IncrementalSyncStats = {
      table,
      firstWrite: base === undefined,
      inserted: 0,
      updated: 0,
      deleted: 0,
      skippedDeletes: 0,
      unchanged: 0
    };

    if (base === undefined) {
      // 首次写入：无基线可比，只对齐当前行 + 显式登记删除，
      // 绝不推断删除（加载失败/内存为空时 DB 行原样保留）。
      // 对齐也守撞键语义：主键冲突 UPDATE，二级唯一键冲突报错，
      // 绝不覆盖另一行。
      if (explicitKeys.size) {
        stats.deleted = await this.deleteKeys(
          executor,
          table,
          keyNames,
          [...explicitKeys].map((key) => explicitKeyValues.get(key)!)
        );
      }
      const aligned = await this.insertOrUpdateByPrimaryKey(
        executor,
        table,
        names,
        keyCount,
        prepared
      );
      stats.inserted = aligned.inserted;
      stats.updated = aligned.updated;
      this.stageBaseline(table, current);
      return stats;
    }

    const inserts: PreparedRow[] = [];
    const updates: PreparedRow[] = [];
    for (const row of prepared) {
      const previousHash = base.get(row.key);
      if (previousHash === undefined) inserts.push(row);
      else if (previousHash !== row.hash) updates.push(row);
      else stats.unchanged += 1;
    }

    let inferredDeleteKeys: string[] = [];
    if (allowInferredDeletes) {
      inferredDeleteKeys = [...base.keys()].filter(
        (key) => !current.has(key) && !explicitKeys.has(key)
      );
    }
    let freezeBaseline = false;
    if (
      prepared.length === 0 &&
      base.size >= 2 &&
      inferredDeleteKeys.length > 0
    ) {
      // 空集合护栏：疑似内存异常/加载失败，拒绝推断删除。
      // 冻结基线：下次写入按首次写入 upsert 对齐，杜绝集合被
      // 部分恢复后把旧行当「已删除」批量清掉。
      stats.skippedDeletes = inferredDeleteKeys.length;
      inferredDeleteKeys = [];
      freezeBaseline = true;
      logWarn(
        `[incremental-persist] ${table} 当前集合为空但基线有 ${base.size} 行，` +
          `拒绝推断删除 ${stats.skippedDeletes} 行（疑似内存异常；` +
          `如确需删光请显式登记 markRowsDeleted）`
      );
    }

    const deleteKeyValues: unknown[][] = [
      ...inferredDeleteKeys.map(
        (key) => JSON.parse(key) as unknown[]
      ),
      ...[...explicitKeys].map((key) => explicitKeyValues.get(key)!)
    ];
    if (deleteKeyValues.length) {
      stats.deleted = await this.deleteKeys(
        executor,
        table,
        keyNames,
        deleteKeyValues
      );
    }
    if (inserts.length) {
      try {
        await this.insertRows(executor, table, names, inserts);
        stats.inserted = inserts.length;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        // 撞键逐行甄别（审计第 2 轮修复）：旁路写入（覆盖记忆转换、
        // IAM 直写等）先把行插进 DB 又刷回内存时撞的是主键，逐行
        // 按主键 UPDATE 对齐自愈；撞二级唯一键（与 DB 另一行冲突）
        // 直接报错回滚，绝不整表 upsert 把另一行覆盖成这一行。
        logWarn(
          `[incremental-persist] ${table} 新增行撞唯一键，` +
            `逐行甄别：主键冲突对齐、二级唯一键冲突报错`
        );
        const aligned = await this.insertOrUpdateByPrimaryKey(
          executor,
          table,
          names,
          keyCount,
          inserts
        );
        stats.inserted = aligned.inserted;
        stats.updated += aligned.updated;
      }
    }
    for (const row of updates) {
      const affected = await this.updateRow(
        executor,
        table,
        names,
        keyCount,
        row
      );
      if (affected === 0) {
        // DB 行已被旁路删除、或旁路已写入相同值（UPDATE 无变化
        // affectedRows 也是 0）：单行补插/按主键对齐，内存为准；
        // 若二级唯一键已被另一行占用，报错不覆盖。
        await this.insertOrUpdateByPrimaryKey(
          executor,
          table,
          names,
          keyCount,
          [row]
        );
      }
    }
    stats.updated += updates.length;

    this.stageBaseline(table, freezeBaseline ? null : current);
    return stats;
  }

  private async deleteKeys(
    executor: IncrementalExecutor,
    table: string,
    keyNames: string[],
    keyValuesList: unknown[][]
  ): Promise<number> {
    let deleted = 0;
    for (
      let start = 0;
      start < keyValuesList.length;
      start += WRITE_CHUNK_SIZE
    ) {
      const chunk = keyValuesList.slice(start, start + WRITE_CHUNK_SIZE);
      if (keyNames.length === 1) {
        const placeholders = chunk.map(() => "?").join(", ");
        await executor.query(
          `DELETE FROM ${table} WHERE ${keyNames[0]} IN (${placeholders})`,
          chunk.map((keyValues) => keyValues[0])
        );
      } else {
        const tuples = chunk
          .map(() => `(${keyNames.map(() => "?").join(", ")})`)
          .join(", ");
        await executor.query(
          `DELETE FROM ${table} WHERE (${keyNames.join(", ")}) IN (${tuples})`,
          chunk.flat()
        );
      }
      deleted += chunk.length;
    }
    return deleted;
  }

  private async insertRows(
    executor: IncrementalExecutor,
    table: string,
    names: string[],
    rows: PreparedRow[]
  ): Promise<void> {
    for (let start = 0; start < rows.length; start += WRITE_CHUNK_SIZE) {
      const chunk = rows.slice(start, start + WRITE_CHUNK_SIZE);
      const placeholders = chunk
        .map((row) => `(${row.values.map(() => "?").join(",")})`)
        .join(",");
      await executor.query(
        `INSERT INTO ${table} (${names.join(",")}) VALUES ${placeholders}`,
        chunk.flatMap((row) => row.values)
      );
    }
  }

  /**
   * 插入一批行，撞键时逐行甄别冲突来源（审计第 2 轮修复）：
   * - 主键冲突（DB 里已有同主键行，旁路写入/首次对齐）：按主键
   *   UPDATE 对齐这一行；
   * - 二级唯一键冲突（主键行不存在、唯一键值被另一行占用）：抛错，
   *   绝不覆盖另一行（旧版整表 ON DUPLICATE KEY UPDATE 会把另一行
   *   整行改成新行数据，静默合并/串号，如第二个无邮箱账号覆盖
   *   第一个）。
   * 先整批 INSERT（正常路径一条 SQL）；只有撞键才逐行重试甄别。
   */
  private async insertOrUpdateByPrimaryKey(
    executor: IncrementalExecutor,
    table: string,
    names: string[],
    keyCount: number,
    rows: PreparedRow[]
  ): Promise<{ inserted: number; updated: number }> {
    let inserted = 0;
    let updated = 0;
    for (let start = 0; start < rows.length; start += WRITE_CHUNK_SIZE) {
      const chunk = rows.slice(start, start + WRITE_CHUNK_SIZE);
      try {
        await this.insertRows(executor, table, names, chunk);
        inserted += chunk.length;
        continue;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
      // 批量查出本批哪些主键已在 DB：已存在的按主键 UPDATE 对齐，
      // 不存在的再 INSERT；INSERT 还撞键的，主键不在 DB，冲突必然
      // 来自二级唯一键，报错不覆盖另一行。
      const existingKeys = await this.existingPrimaryKeys(
        executor,
        table,
        names,
        keyCount,
        chunk
      );
      const fresh: PreparedRow[] = [];
      for (const row of chunk) {
        if (!existingKeys.has(row.key)) {
          fresh.push(row);
          continue;
        }
        // 主键冲突：只更新同主键这一行。UPDATE 若再撞二级唯一键
        // （把唯一字段改成另一行的值），由 DB 报错、事务回滚。
        await this.updateRow(executor, table, names, keyCount, row);
        updated += 1;
      }
      if (!fresh.length) continue;
      try {
        await this.insertRows(executor, table, names, fresh);
        inserted += fresh.length;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        // 逐行定位是哪一行撞二级唯一键，报清主键方便排查；
        // 能插的行先插上，最终抛错由调用方事务整体回滚。
        for (const row of fresh) {
          try {
            await this.insertRows(executor, table, names, [row]);
            inserted += 1;
          } catch (rowError) {
            if (!isDuplicateKeyError(rowError)) throw rowError;
            const conflict = new Error(
              `增量落库 ${table} 行 ${row.key} 与数据库中另一行撞二级唯一键，` +
                `拒绝覆盖另一行（请检查唯一字段是否重复，如邮箱/用户名/单号）`
            ) as Error & { code: string; errno: number };
            conflict.code = "ER_DUP_ENTRY";
            conflict.errno = 1062;
            throw conflict;
          }
        }
      }
    }
    return { inserted, updated };
  }

  private async existingPrimaryKeys(
    executor: IncrementalExecutor,
    table: string,
    names: string[],
    keyCount: number,
    rows: PreparedRow[]
  ): Promise<Set<string>> {
    const keyNames = names.slice(0, keyCount);
    const where =
      keyCount === 1
        ? `${keyNames[0]} IN (${rows.map(() => "?").join(", ")})`
        : `(${keyNames.join(", ")}) IN (${rows
            .map(() => `(${keyNames.map(() => "?").join(", ")})`)
            .join(", ")})`;
    const result = (await executor.query(
      `SELECT ${keyNames.join(", ")} FROM ${table} WHERE ${where}`,
      rows.flatMap((row) => row.keyValues)
    )) as [Array<Record<string, unknown>>, unknown] | undefined;
    const resultRows = Array.isArray(result?.[0]) ? result[0] : [];
    return new Set(
      resultRows.map((row) =>
        keyString(keyNames.map((name) => row[name]))
      )
    );
  }

  private async updateRow(
    executor: IncrementalExecutor,
    table: string,
    names: string[],
    keyCount: number,
    row: PreparedRow
  ): Promise<number> {
    const setNames = names.slice(keyCount);
    if (!setNames.length) return 1;
    const assignments = setNames.map((name) => `${name} = ?`).join(", ");
    const where = names
      .slice(0, keyCount)
      .map((name) => `${name} = ?`)
      .join(" AND ");
    const result = (await executor.query(
      `UPDATE ${table} SET ${assignments} WHERE ${where}`,
      [...row.values.slice(keyCount), ...row.keyValues]
    )) as [{ affectedRows?: number }, unknown] | undefined;
    return Number(result?.[0]?.affectedRows ?? 1);
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  const candidate = error as { code?: string; errno?: number } | null;
  return candidate?.code === "ER_DUP_ENTRY" || candidate?.errno === 1062;
}

/**
 * 集合内容指纹（2026-12-20 批量写入中档修复）。
 *
 * 为什么不用「集合版本号」：全仓 474 处 persist 调用都是先原地改
 * 集合（push/splice/字段赋值）再调 persist()，没有统一变更入口，
 * 版本号漏 bump 一处就漏写一整表，风险不可接受。
 * 内容指纹对集合做全量遍历哈希：新建、删除、原地编辑（哪怕同
 * 长度改一个字）、嵌套数组/对象改动都会改变指纹；指纹与上次
 * 成功落库一致才允许整表跳过比对。代价是每次 persist 仍要遍历
 * 一遍数据算指纹，但省掉 structuredClone 全量克隆、逐行映射、
 * 逐行 sha256 与 DB 回读比对（实测见 AGENTS 记录）。
 *
 * 哈希用双 32 位 cyrb53 风格混合（约 53 位有效强度）：指纹只与
 * 「上次成功值」单点比较，碰撞概率约 2^-53/次变更，非对抗场景
 * 可接受；循环引用/读取异常返回 null，调用方必须按「已变更」
 * 处理（不跳过），宁可慢不可漏。
 */
export function fingerprintCollection(items: unknown): string | null {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const seen = new Set<object>();
  const feedCode = (code: number) => {
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  };
  const feedString = (value: string) => {
    // 内联混合（不逐字调闭包）：指纹遍历是 persist 热路径。
    h1 = Math.imul(h1 ^ 0x73, 2654435761);
    h2 = Math.imul(h2 ^ 0x73, 1597334677);
    h1 = Math.imul(h1 ^ value.length, 2654435761);
    h2 = Math.imul(h2 ^ value.length, 1597334677);
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
  };
  const numView = new DataView(new ArrayBuffer(8));
  const feedNumber = (value: number) => {
    // 数字走位混合，不拼 "n:..." 字符串：指纹遍历里数字字段很多，
    // 少分配临时字符串。-0 与 0 同指纹（与原 String(-0)="0" 一致）。
    feedCode(0x6e);
    numView.setFloat64(0, value === 0 ? 0 : value);
    feedCode(numView.getUint32(0));
    feedCode(numView.getUint32(4));
  };
  const feed = (value: unknown): boolean => {
    if (value === null) { feedCode(0x4e); return true; }
    switch (typeof value) {
      case "undefined": feedCode(0x55); return true;
      case "boolean": feedCode(value ? 0x54 : 0x46); return true;
      case "number": feedNumber(value); return true;
      case "bigint": feedString(`bi:${value.toString()}`); return true;
      case "string": feedString(value); return true;
      case "symbol":
      case "function": feedString(`x:${String(value)}`); return true;
      case "object": break;
      default: feedString(`x:${String(value)}`); return true;
    }
    const obj = value as object;
    if (value instanceof Date) {
      feedString(`d:${value.getTime()}`);
      return true;
    }
    if (Buffer.isBuffer(value)) {
      feedCode(0x62);
      feedCode(value.length);
      for (const byte of value) feedCode(byte);
      return true;
    }
    if (seen.has(obj)) return false; // 循环引用：放弃指纹，按已变更处理
    seen.add(obj);
    try {
      if (Array.isArray(value)) {
        feedCode(0x61);
        feedCode(value.length);
        for (const item of value) {
          if (!feed(item)) return false;
        }
        feedCode(0x62);
        return true;
      }
      if (value instanceof Map) {
        feedCode(0x6d);
        feedCode(value.size);
        for (const [k, v] of value) {
          if (!feed(k) || !feed(v)) return false;
        }
        return true;
      }
      if (value instanceof Set) {
        feedCode(0x65);
        feedCode(value.size);
        for (const item of value) {
          if (!feed(item)) return false;
        }
        return true;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      feedCode(0x6f);
      feedCode(keys.length);
      for (const key of keys) {
        feedString(key);
        if (!feed(record[key])) return false;
      }
      feedCode(0x70);
      return true;
    } finally {
      seen.delete(obj);
    }
  };
  try {
    if (!feed(items)) return null;
  } catch {
    return null;
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}-${(h1 >>> 0).toString(16)}`;
}

/**
 * 集合指纹登记册：记录每张表「上次成功落库时的内容指纹」。
 * 与 IncrementalPersistence 基线同事务语义：begin 后 stage 只暂存，
 * commit 才生效，rollback discard——落库失败时指纹不前进，
 * 下次 persist 必然重新比对该表，不会把失败变更当已落库跳过。
 */
export class CollectionFingerprintTracker {
  private baseline = new Map<string, string>();
  private staged: Map<string, string> | null = null;

  begin(): void {
    if (this.staged) {
      throw new Error("集合指纹暂存已开启，不允许嵌套事务");
    }
    this.staged = new Map();
  }

  commit(): void {
    if (!this.staged) return;
    for (const [table, fingerprint] of this.staged) {
      this.baseline.set(table, fingerprint);
    }
    this.staged = null;
  }

  discard(): void {
    this.staged = null;
  }

  reset(): void {
    this.baseline.clear();
    this.staged = null;
  }

  /** 启动播种：加载进内存的数据即 DB 现状，指纹直接登记为基线。 */
  seed(table: string, fingerprint: string | null): void {
    if (fingerprint) this.baseline.set(table, fingerprint);
  }

  /** 指纹与上次成功落库一致（且有基线）才可整表跳过。 */
  isUnchanged(table: string, fingerprint: string | null): boolean {
    if (!fingerprint) return false;
    const current = this.staged?.has(table)
      ? this.staged.get(table)
      : this.baseline.get(table);
    return current !== undefined && current === fingerprint;
  }

  /** 同步成功后暂存新指纹，随事务 commit 生效。 */
  stage(table: string, fingerprint: string | null): void {
    if (!fingerprint) return;
    if (this.staged) this.staged.set(table, fingerprint);
    else this.baseline.set(table, fingerprint);
  }
}
