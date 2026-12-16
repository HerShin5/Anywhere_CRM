# 数据库结构变更规范：冻结 ensure，新增走正式迁移

> 生效：2026-12-16。适用范围：`backend/`（CRM 主库）。WhatsApp 插件
> （`whatsapp-plugin/`）已经有版本化迁移（`communication_schema_migrations`），
> 不受本文冻结约束，本文反而以它为范本。

## 一句话版

以前加表、加列靠往启动代码里塞 `ensure*Schema()` / `ensureColumn()`，
每次启动都把全部 DDL 试跑一遍：方便，但没有版本号、没有执行记录、
出问题不知道哪一步坏了、也分不清"这张表是哪个版本加的"。
**从现在起这条路冻结：存量 ensure 原样保留、只许删不许加；
新表、新列、新索引一律走正式的版本化迁移（见第 3 节）。**

## 1. 现状（冻结的基线）

截至 2026-12-16，`backend/src`（不含 `*-test.ts`）的 ensure 表面积是：

| 指标 | 数量 | 含义 |
| --- | ---: | --- |
| `schemaEnsureDefinitions` | 27 | `ensure*Schema/Tables/Indexes` 函数定义 |
| `schemaEnsureCallSites` | 60 | 上述函数（含 `ensureIamBusinessTenantProjection`）的调用点 |
| `ddlHelperCallSites` | 431 | `ensure*Column/Index/Constraint/ForeignKey` 调用点 |
| `createTableIfNotExists` | 230 | `CREATE TABLE IF NOT EXISTS` 语句 |
| `alterTableStatements` | 60 | `ALTER TABLE` 语句 |

这些 ensure 被两处手工维护的清单调用，改一处容易漏另一处：

- 正常启动：`backend/src/mysql-store.ts` 的初始化路径（约第 769 行起，
  含 `ensureMemoryCollectionsSchema`、`initModuleStatePersistence`）；
- 增量迁移入口：同文件的 `migrateMysqlSchema()`（约第 2457 行起），
  带 `GET_LOCK('anywhere_mysql_schema_migration')` 迁移锁、迁移前后
  表/列计数与核心表（`users/customers/leads/deals`）行数校验，
  并往 `anywhere_schema_migrations` 写一行
  `(schema_version, release_id, tables_before/after, columns_before/after)`。

注意 `anywhere_schema_migrations` 目前是**发布记录**，不是逐条迁移台账：
`schema_version` 是单个字符串常量
（`SERVICE_CRM_MYSQL_SCHEMA_VERSION`，当前 `1.4.32-sender-mailbox-signature`），
无法回答"某张表是哪条迁移、什么时候加的"。

`backend/schema.mysql.sql` 是结构快照（供测试建库），不是迁移台账；
结构变更后要同步更新它，但它不能替代迁移。

## 2. 冻结规则（CI 强制）

`scripts/check-ensure-baseline.mjs` 按上表口径计数，与
`scripts/ensure-baseline.json` 对比，CI 的 build-test job 在装依赖前先跑它
（连同其单元测试 `scripts/check-ensure-baseline.test.mjs`）。
**任一计数与基线不一致，CI 直接红。** 计数是文本级正则，
注释/字符串里写了同样的调用形式也会被数进去——这是故意的保守口径，
改注释措辞即可，不要为此改脚本。

冻结的含义：

- ❌ 新增 `ensure*Schema/Tables/Indexes` 函数或调用点；
- ❌ 在已有 ensure 里新增 `ensureColumn/ensureIndex/...` 调用；
- ❌ 新增 `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE` 到启动或迁移路径；
- ✅ 修已有 ensure 的 bug（不改变计数）；删 ensure（计数变小）；
- ✅ 纯逻辑的 `ensure*`（如 `ensureProspectVerificationReport`、
  `ensureSiteCollections`）不在冻结范围内，脚本也不会数它们。

计数变小（删了 ensure）时，同一提交里跑
`node scripts/check-ensure-baseline.mjs --update` 更新基线，
并在 `AGENTS.md` 记录行里写清删了什么、为什么。
**禁止为了让 CI 变绿而无理由 `--update` 抬高基线**；抬高基线只允许
第 4 节的例外流程。

## 3. 新表 / 新列 / 新索引：正式迁移规范

新结构变更按下面的规矩做（迁移运行器代码尚未落地，见第 5 节；
在运行器落地前，新结构需求先按本规范写好迁移文件并评审，
不要退回去加 ensure）：

### 3.1 文件与命名

- 位置：`backend/migrations/`，一文件一迁移，文件名
  `NNNN_<snake_case_说明>.sql`（如 `0007_add_supplier_rating.sql`），
  `NNNN` 单调递增、永不复用、永不改已发布的迁移文件内容
  （改了就等于历史被篡改；写错了用新迁移纠正）。
- 每个文件头部注释写清：目的、关联需求/提交、影响表、
  是否需要回填数据、预计锁表/耗时、回滚方式（见 3.4）。

### 3.2 写法要求

- **只做 expand（扩张）**：加表、加可空列、加带默认值的列、加索引。
  删列、改列类型、加非空约束属于 contract 阶段，必须等旧代码
  完全下线后用单独迁移做，且要大哥确认。
- **可重入**：MySQL DDL 会隐式提交、不能靠事务回滚，所以每一步
  先查 `information_schema` 判断列/索引是否已存在（参考
  whatsapp-plugin 迁移器的做法），失败后重跑安全。
- **数据回填与 DDL 分开**：回填用单独的迁移或脚本，分批执行，
  写清批次大小和可中断/续跑方式；不要在加列的同一语句里
  全表更新大表。
- 新表必须带租户隔离列（`team_id`）和必要的唯一键/索引，
  并明确它归哪个模块所有；禁止无主表。
- 标识符只允许字母、数字、下划线（与现有 `assertValidIdentifier`
  口径一致）；禁止在迁移里写死业务数据、账号或密钥。

### 3.3 执行与台账

- 迁移在部署流程里、**新版本应用启动之前**单独执行
  （沿用现有 `GET_LOCK` 迁移锁，同一时间只允许一个迁移进程），
  不再挂在应用每次启动的路径上。
- 台账表记录逐条迁移：`version`（NNNN）、`name`、文件校验和
  （checksum）、`applied_at`、执行耗时、执行者/发布号。
  已应用迁移的 checksum 与文件不一致时直接报错停下，不许悄悄跳过。
  （现 `anywhere_schema_migrations` 是发布记录；运行器落地时
  新增逐条台账表，旧表保留作发布记录，不删历史。）
- 每次结构变更同步：`SERVICE_CRM_MYSQL_SCHEMA_VERSION` 按
  `主.次.补丁-说明` 递增、`backend/schema.mysql.sql` 快照更新、
  `AGENTS.md` 记录一行。

### 3.4 验证与回滚

- 上线前在两种库上验证：①空库从零跑完全部迁移；
  ②用生产结构快照（脱敏）模拟升级。两边都要核对表/列计数与
  核心表行数（沿用 `migrateMysqlSchema` 现有的前后校验思路）。
- 迁移前备份（沿用现有备份流程），备份没成功不许跑迁移。
- MySQL DDL 没有真正的 down migration：回滚 = 恢复备份，
  或写一条新的 forward-fix 迁移纠正。迁移文件里必须预先写明
  选哪种，不许临场决定。
- 部署后查台账表确认版本号与发布包一致，再放行应用启动。

## 4. 例外流程（紧急情况）

线上故障急需加列/加索引、等不及迁移运行器时，可以临时加 ensure，
但必须同时满足：大哥明确批准；同一提交 `--update` 抬高基线；
`AGENTS.md` 记录行写清原因和**移除期限**（补正式迁移后删掉
临时 ensure、基线降回去）。没有移除期限的例外不予合并。

## 5. 落地路线（未做完的部分，别假装做完）

本文与 CI 守卫是第一步（冻结 + 规范），以下还没做，
需要单独排期、单独验证、单独部署，不在本批范围内：

1. 后端迁移运行器：扫描 `backend/migrations/`、逐条台账表、
   checksum 校验、与现有 `migrateMysqlSchema()` 的衔接；
2. 把存量 27 个 ensure 逐步收敛：先把启动路径与
   `migrateMysqlSchema()` 两份手工清单合成一份注册表
   （纯数据清单 + 顺序），再逐个把 ensure 换成正式迁移，
   每删一个 ensure 就降一次基线；
3. `backend/update-db.mjs` 这类一次性脚本清理（历史遗留，
   不要再往里加东西）。

### 关于"拆一小块纯逻辑"

本批没有拆 `mysql-store.ts`（约 1.58 万行）里的业务逻辑，原因：
本批定位是 CI + 文档、不部署生产，拆业务代码却不上线验证，
只会攒下"改了但没验"的风险。本批实际拆出的纯逻辑是守卫脚本本身：
计数/比对逻辑（`countEnsureMetrics` / `diffMetrics` /
`isCountedSourcePath`，纯函数）与文件 IO 分离，并有单元测试覆盖。
下一个值得拆的纯逻辑候选是上面路线第 2 条的 ensure 注册表清单
（两份手工清单合一，先抽纯数据 + 顺序测试，再动调用方），
等迁移运行器排期时一起做、一起真验。
