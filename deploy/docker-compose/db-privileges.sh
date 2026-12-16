#!/usr/bin/env bash
# DB 账号最小权限（2026-12-16 安全深挖剩余项）。幂等，可重复执行。
#
# 背景：运行时账号 anywhere_crm_app 原为整库 ALL PRIVILEGES。应用现状：
#   - backend 每次启动跑 ensure*（CREATE TABLE IF NOT EXISTS / ALTER 补列补索引），
#     备份/导入功能内也会 ensure 任务表，所以运行时暂时离不开 DDL；
#   - communication 生产 AUTO_MIGRATE=false，运行时零 DDL；
#   - 全仓无 DROP TABLE/TRUNCATE/VIEW/TRIGGER/EVENT/存储程序/LOAD DATA/OUTFILE。
#
# 两阶段：
#   apply    第一阶段（默认）：运行时账号收紧为显式清单
#            SELECT/INSERT/UPDATE/DELETE/CREATE/ALTER/INDEX/REFERENCES/SHOW VIEW
#            （仅本库；无 DROP、无 GRANT OPTION、无 FILE/SUPER、无跨库）；
#            另建迁移账号 anywhere_crm_migrate（多 DROP，供 RENAME/迁移），
#            密码 secret 只挂 *-migrate 容器，常驻容器拿不到。
#   phase2   第二阶段：运行时账号再收紧到纯 DML+SHOW VIEW。
#            前置：deploy.env 设 CRM_SCHEMA_ENSURE=false 且已用迁移账号跑过
#            backend-migrate（表结构齐全），否则缺表会在业务请求时报错。
#   rollback 回滚到现状：运行时账号恢复整库 ALL PRIVILEGES，删除迁移账号。
#            （同时把 deploy.env 的 CRM_SCHEMA_ENSURE 改回 true 并重启 backend。）
#   show     打印两个账号的 SHOW GRANTS。
#
# 用法：./db-privileges.sh [apply|phase2|rollback|show]
# 密码只从 $SECRETS_DIR 的 secret 文件读，不写进仓库；迁移 secret 不存在时自动生成。
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
load_env

mode="${1:-apply}"
DB_NAME="${MYSQL_DATABASE:?deploy.env 缺 MYSQL_DATABASE}"
RUNTIME_USER="${MYSQL_USER:-anywhere_crm_app}"
MIGRATE_USER="${MYSQL_MIGRATION_USER:-anywhere_crm_migrate}"

# 标识符与密码要拼进 SQL，先严格校验字符集，宁可报错也不拼出怪 SQL。
for ident in "$DB_NAME" "$RUNTIME_USER" "$MIGRATE_USER"; do
  [[ "$ident" =~ ^[A-Za-z0-9_]+$ ]] || die "标识符含非法字符，拒绝执行：$ident"
done

read_password() {
  local file="$SECRETS_DIR/$1" value
  [[ -s "$file" ]] || die "缺少 secret 文件：$file（先运行 configure.sh）"
  value="$(cat "$file")"
  [[ "$value" =~ ^[A-Za-z0-9]+$ ]] || die "secret $1 不是纯字母数字（configure.sh 生成的是 hex），为避免 SQL 转义问题拒绝自动执行，请手动按 db-privileges.sql 操作"
  printf '%s' "$value"
}

ensure_migration_secret() {
  local file="$SECRETS_DIR/mysql_migration_password"
  if [[ ! -s "$file" ]]; then
    require_command openssl
    openssl rand -hex 32 > "$file"
    # 与 configure.sh 一致：root 拥有、应用容器组（gid 1000）可读。
    chown 0:1000 "$file" 2>/dev/null || true
    chmod 0640 "$file"
    log "已生成迁移账号密码 secret：$file"
  fi
}

wait_mysql() {
  local i
  for i in $(seq 1 30); do
    if compose exec -T mysql sh -ec \
      'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" mysqladmin ping -h 127.0.0.1 -u root --silent' \
      >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  die "MySQL 未就绪（root ping 不通），先确认 mysql 容器 healthy 再重试"
}

run_root_sql() {
  compose exec -T mysql sh -ec \
    'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" exec mysql -u root --batch'
}

# 第一阶段运行时清单。SHOW VIEW 只读元数据，供 mysqldump 备份时识别视图。
RUNTIME_PRIVS_PHASE1="SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, SHOW VIEW"
RUNTIME_PRIVS_PHASE2="SELECT, INSERT, UPDATE, DELETE, SHOW VIEW"
# 迁移账号比运行时多 DROP（RENAME TABLE 与迁移清理需要），仍无 GRANT OPTION/FILE/SUPER/跨库。
MIGRATE_PRIVS="SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, DROP, SHOW VIEW"

apply_grants() {
  local runtime_privs="$1"
  ensure_migration_secret
  local runtime_pw migrate_pw
  runtime_pw="$(read_password mysql_password)"
  migrate_pw="$(read_password mysql_migration_password)"
  wait_mysql
  run_root_sql <<SQL
CREATE USER IF NOT EXISTS '$RUNTIME_USER'@'%' IDENTIFIED BY '$runtime_pw';
ALTER USER '$RUNTIME_USER'@'%' IDENTIFIED BY '$runtime_pw';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$RUNTIME_USER'@'%';
GRANT $runtime_privs ON \`$DB_NAME\`.* TO '$RUNTIME_USER'@'%';
CREATE USER IF NOT EXISTS '$MIGRATE_USER'@'%' IDENTIFIED BY '$migrate_pw';
ALTER USER '$MIGRATE_USER'@'%' IDENTIFIED BY '$migrate_pw';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$MIGRATE_USER'@'%';
GRANT $MIGRATE_PRIVS ON \`$DB_NAME\`.* TO '$MIGRATE_USER'@'%';
FLUSH PRIVILEGES;
SQL
}

case "$mode" in
  apply)
    apply_grants "$RUNTIME_PRIVS_PHASE1"
    log "已应用第一阶段最小权限：运行时 $RUNTIME_USER = $RUNTIME_PRIVS_PHASE1（仅 $DB_NAME）；迁移 $MIGRATE_USER 已就绪"
    ;;
  phase2)
    if [[ "${CRM_SCHEMA_ENSURE:-true}" != "false" ]]; then
      die "phase2 前置未满足：deploy.env 需先设 CRM_SCHEMA_ENSURE=false，并已用迁移账号跑过 backend-migrate。当前 CRM_SCHEMA_ENSURE=${CRM_SCHEMA_ENSURE:-未设（默认 true）}，运行时仍会跑 ensure DDL，收紧到纯 DML 会导致启动失败"
    fi
    apply_grants "$RUNTIME_PRIVS_PHASE2"
    log "已应用第二阶段：运行时 $RUNTIME_USER = $RUNTIME_PRIVS_PHASE2（纯 DML，仅 $DB_NAME）"
    ;;
  rollback)
    wait_mysql
    run_root_sql <<SQL
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$RUNTIME_USER'@'%';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$RUNTIME_USER'@'%';
DROP USER IF EXISTS '$MIGRATE_USER'@'%';
FLUSH PRIVILEGES;
SQL
    warn "已回滚：$RUNTIME_USER 恢复整库 ALL PRIVILEGES，迁移账号已删除。记得把 deploy.env 的 CRM_SCHEMA_ENSURE 改回 true 并重启 backend；*-migrate 容器在重新 apply 前会因迁移账号不存在而连不上库"
    ;;
  show)
    wait_mysql
    run_root_sql <<SQL
SHOW GRANTS FOR '$RUNTIME_USER'@'%';
SHOW GRANTS FOR '$MIGRATE_USER'@'%';
SQL
    ;;
  *)
    die "用法：$0 [apply|phase2|rollback|show]"
    ;;
esac
