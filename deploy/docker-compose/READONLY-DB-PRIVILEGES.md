# 容器只读根文件系统 + DB 账号最小权限（2026-12-16 安全深挖剩余项）

## 1. 每容器只读方案与写路径依据

| 容器 | 只读 | tmpfs | 既有 volume/bind | 写路径依据 |
|---|---|---|---|---|
| gateway | 原已 `read_only` | `/tmp`、`/var/cache/nginx`（原有） | — | nginx 缓存/临时 |
| backend | ✅ 本批 | `/tmp` 256m、`/home/node` 128m(uid1000)、`/app/.data` 64m(uid1000) | `uploads_data:/app/uploads`、`/opt/service-crm/shared/backend-data:/app/backend/.data` | 上传/单据/OCR/文件存储全在 uploads；入口密钥与应用内备份在 `backend/.data`（bind）；临时文件全走 `os.tmpdir()`（Office 转换含 LibreOffice profile、Excel 预览、OCR、备份一次性 GNUPGHOME、搜客抓取）；fontconfig 缓存与 auto-updater 配置在 HOME 下；cli-ai 工作区在 `/app/.data/cli-workspace`。日志走 stdout |
| communication | ✅ 本批 | `/tmp` 128m、`/home/node` 128m、`/app/whatsapp-plugin/.data` 64m | `communication_media:/data/media` | 媒体在 volume；WhatsApp 会话态加密存 DB（baileys-auth-store），不落盘；cli-engine 工作区在 cwd/.data（不可写自动退 tmpdir）；生产 `SESSION_MASTER_KEY` 必填，dev-master.key 落盘路径不触发；PGlite 仅非 MySQL 模式 |
| backend-migrate / communication-migrate | ✅ 本批 | 同各自运行时 | — | 迁移只写 DB；provision 凭据文件走 secret 路径（本就只读挂载） |
| mysql | ✅ 本批 | `/tmp` 64m、`/var/run/mysqld` 16m(uid999)、`/var/lib/mysql-files` 16m(uid999) | `mysql_data:/var/lib/mysql` | 数据在 volume；mysqld 写 socket/pid 目录与 tmpdir；mysql-files 是 secure_file_priv 目录（应用不用 INTO OUTFILE，小 tmpfs 兜底）。`cap_drop: ALL` + `cap_add: CHOWN/DAC_OVERRIDE/SETGID/SETUID`（官方入口 root 启动、chown 后 gosu 降 mysql 用户所需最小集） |
| postgres（legacy-migration profile） | 未动 | — | `postgres_data` | 仅旧数据迁移时临时启用，本批不碰；如需同等加固单独验证 |

注意：tmpfs 用量计入容器 `mem_limit`，size 是上限防写爆内存，不是预分配。
backend/communication 原已有 `cap_drop: ALL` + `no-new-privileges`，本批未改。

## 2. DB 权限清单

现状问题：运行时账号 `anywhere_crm_app` 整库 `ALL PRIVILEGES`。
全仓核查结论：无 DROP TABLE/TRUNCATE/VIEW/TRIGGER/EVENT/存储程序/
LOAD DATA/INTO OUTFILE；DDL 只有 CREATE TABLE（291 处）、ALTER TABLE
（106 处，ADD/MODIFY 列、索引、DROP INDEX/CHECK）、CREATE/DROP INDEX、
1 处 RENAME TABLE（旧表改名，在迁移路径）。
backend 每次启动跑 ensure*、备份/导入功能内 ensure 任务表，
且 `CREATE TABLE IF NOT EXISTS` 表已存在也要求 CREATE 权限，
所以第一阶段运行时账号保留 DDL 子集；communication 生产零 DDL。

| 账号 | 权限（仅 `anywhere_crm_prod.*`） | 谁用 |
|---|---|---|
| `anywhere_crm_app`（运行时，第一阶段） | SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, SHOW VIEW | backend、communication 常驻容器 |
| `anywhere_crm_app`（运行时，第二阶段） | SELECT, INSERT, UPDATE, DELETE, SHOW VIEW | 同上，`CRM_SCHEMA_ENSURE=false` 后 |
| `anywhere_crm_migrate`（迁移） | 上第一阶段 + DROP | 仅 `*-migrate` 容器（密码 secret 只挂它们，入口脚本凭 secret 存在与否切换账号） |

不给任何账号：GRANT OPTION、FILE、SUPER、PROCESS、RELOAD、
LOCK TABLES（备份 `--single-transaction --skip-lock-tables`）、
TRIGGER/EVENT（应用不建，mysqldump 已加 `--skip-triggers/--skip-routines/--skip-events`）、
跨库与全局权限。GET_LOCK、SET FOREIGN_KEY_CHECKS、SELECT @@log_bin、
information_schema 查询不需要额外权限。

脚本：`db-privileges.sh [apply|phase2|rollback|show]`（幂等，密码只读 secret 文件，
迁移 secret 不存在时自动生成）；SQL 版清单 `db-privileges.sql`、
回滚 `db-privileges-rollback.sql`。`install.sh` 已在 mysql 启动后、
backend-migrate 前自动 `apply`；`restore.sh` 不再 GRANT ALL，
导入后自动 `apply` 重授（DROP DATABASE 会清库级授权）。

第二阶段代码门控：`CRM_SCHEMA_ENSURE=false` 时 backend 启动跳过全部
ensure DDL、备份/导入 ensure 任务表也跳过；`backend-migrate` 已补齐
此前只在运行时建的四组表（memory collections、module_state、
备份/导入任务表），迁移账号一遍建全。

## 3. 部署步骤（存量生产）

1. 备份（照旧流程），部署新镜像/compose 前先在服务器执行一次
   `./db-privileges.sh apply`（生成迁移 secret、建迁移账号、收紧运行时账号）。
   这一步对正在运行的旧容器无影响：运行时账号密码不变、权限清单覆盖其全部用法。
2. 正常部署新版本（install.sh 升级路径会自动再 apply 一次，幂等）。
   注意 compose 新增 secret 文件引用，步骤 1 没做就跑 `*-migrate` 会因
   secret 文件不存在报错——常驻容器不受影响。
3. 验证（见下）全过后再考虑第二阶段：
   a. deploy.env 设 `CRM_SCHEMA_ENSURE=false`；
   b. 跑一遍 `compose --profile tools run --rm backend-migrate`（迁移账号建全表）；
   c. 重启 backend，确认日志有「跳过运行时 schema ensure」且健康；
   d. `./db-privileges.sh phase2` 收紧运行时到纯 DML；
   e. 再重启 backend + communication，复验健康与备份/导入功能。

## 4. 部署时验证清单（本地无 docker，以下未验，部署时逐项真验）

- [ ] `docker compose config` 通过（preflight 已含）。
- [ ] 四容器 healthy；`docker inspect` 确认 ReadonlyRootfs=true、CapDrop/CapAdd 符合预期。
- [ ] mysql 日志无权限/只读报错；`./db-privileges.sh show` 两账号授权与清单一致。
- [ ] backend 日志无 ensure 权限错误（1142/1143）；登录、建客户、上传文件、
      Office 文件预览转换（LibreOffice profile 在 tmpfs）、应用内备份跑一遍并下载校验。
- [ ] communication 健康；WhatsApp 会话不掉线（会话态在 DB，重启不应重扫码）；
      发一条带媒体消息验证 /data/media 写入。
- [ ] 容器内 `touch /app/x`（backend）、`touch /etc/x`（mysql）应报 Read-only file system；
      `touch /tmp/x` 应成功。
- [ ] 第二阶段翻开关后重复备份/导入/上传/预览验证。

## 5. 回滚

- 只读根：compose 里删对应服务的 `read_only`/`tmpfs`（mysql 另删 cap_drop/cap_add）
  后 `compose up -d` 该服务；数据都在 volume，不受影响。
- DB 权限：`./db-privileges.sh rollback`（运行时恢复整库 ALL、删迁移账号），
  同时 deploy.env `CRM_SCHEMA_ENSURE` 改回 `true` 并重启 backend。
  回滚后 `*-migrate` 在重新 apply 前连不上库（迁移账号已删），属预期。

## 6. 残余风险（明说）

- 第一阶段运行时账号仍有 CREATE/ALTER：被攻陷时可改表结构
  （如 ALTER DROP COLUMN、加列加索引）破坏数据，但不能 DROP TABLE/
  TRUNCATE 整表、不能跨库、不能提权转授。翻第二阶段后运行时纯 DML，
  残余风险只剩业务数据本身的读写删（应用功能面决定，DB 层无法再收）。
- 迁移账号有 DROP 且能改全部表结构：靠「secret 只挂一次性 migrate 容器、
  常驻容器拿不到」隔离；服务器 root/secret 文件泄露则双账号同时失守，
  与现状 root 密码同级，不新增暴露面。
- mysql 只读根 + cap 收紧未在本地实测（本机无 docker）：官方入口在
  数据目录已初始化时只读根可启动是常见跑法，但首次初始化（空 volume）
  路径未验；新装环境若 mysql 起不来，先按第 5 节回滚 mysql 一项再排查。
- tmpfs 计入内存上限：大文件 Office 转换 + 备份并发时 /tmp 256m 上限
  可能让转换失败（报错可见、不静默）；观察后可调 size 与 BACKEND_MEMORY_LIMIT。
- `SET FOREIGN_KEY_CHECKS=0`（导入功能）与 mysqldump 在收紧账号下的
  实际表现需部署时真跑备份/导入确认（第 4 节清单已含）。
