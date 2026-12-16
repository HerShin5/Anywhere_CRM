#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
load_env

target="${1:-}"
[[ -n "$target" ]] || die "用法：$0 /opt/service-crm/shared/backups/时间戳[.tar.gz.gpg]"
decrypted_dir=""
# 加密整包（backup.sh 默认产物）：先用私钥解密解包到备份目录下的临时目录再走原流程。
# 私钥来源：SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE 指向私钥文件（临时导入、用完删），
# 或服务器 keyring 里已导入的私钥。私钥平时不要放服务器，恢复时临时拿来、用完删掉。
if [[ -f "$target" && "$target" == *.tar.gz.gpg ]]; then
  command -v gpg >/dev/null || die "恢复加密备份需要 gpg（装 gnupg）"
  package="$(cd "$(dirname "$target")" && pwd)/$(basename "$target")"
  [[ "$package" == "$BACKUP_DIR/"* ]] || die "只允许恢复 Service CRM 备份目录中的备份"
  decrypted_dir="$(mktemp -d "$BACKUP_DIR/.restore-decrypted.XXXXXX")"
  chmod 0700 "$decrypted_dir"
  gpg_home=""
  if [[ -n "${SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE:-}" ]]; then
    [[ -s "$SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE" ]] || die "私钥文件读不到：$SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE"
    gpg_home="$(mktemp -d)"
    chmod 0700 "$gpg_home"
    GNUPGHOME="$gpg_home" gpg --batch --quiet --import "$SERVICE_CRM_BACKUP_GPG_PRIVATE_KEY_FILE" \
      || die "私钥导入失败"
  fi
  log "解密加密备份包（需要备份私钥）"
  if ! GNUPGHOME="${gpg_home:-$HOME/.gnupg}" gpg --batch --yes --decrypt "$package" \
      | tar -xzf - -C "$decrypted_dir"; then
    [[ -n "$gpg_home" ]] && rm -rf "$gpg_home"
    find "$decrypted_dir" -depth -delete
    die "加密备份解密/解包失败（私钥不对或包损坏）"
  fi
  [[ -n "$gpg_home" ]] && rm -rf "$gpg_home"
  # 包内只有一个时间戳目录
  inner="$(find "$decrypted_dir" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [[ -n "$inner" ]] || { find "$decrypted_dir" -depth -delete; die "加密备份包内没有备份目录"; }
  target="$inner"
fi
[[ -d "$target" ]] || die "用法：$0 /opt/service-crm/shared/backups/时间戳[.tar.gz.gpg]"
target="$(cd "$target" && pwd)"
[[ "$target" == "$BACKUP_DIR/"* ]] || die "只允许恢复 Service CRM 备份目录中的备份"
[[ -s "$target/mysql.sql.gz" ]] || die "备份不完整，缺少统一 MySQL 备份 mysql.sql.gz"
[[ -s "$target/uploads.tar.gz" ]] || die "备份不完整，缺少上传文件备份 uploads.tar.gz"
[[ -s "$target/communication-media.tar.gz" ]] || die "备份不完整，缺少 Communication 媒体备份 communication-media.tar.gz"
[[ -s "$target/SHA256SUMS" ]] || die "备份不完整，缺少 SHA256SUMS"
(cd "$target" && sha256sum -c SHA256SUMS >/dev/null) || die "备份文件完整性校验失败"
gzip -t "$target/mysql.sql.gz" || die "MySQL 备份压缩文件已损坏"
gzip -t "$target/uploads.tar.gz" || die "上传文件备份已损坏"
gzip -t "$target/communication-media.tar.gz" || die "Communication 媒体备份已损坏"

legacy_postgres_started=false
cleanup_legacy_postgres() {
  if [[ "$legacy_postgres_started" == true ]]; then
    compose --profile legacy-migration stop postgres >/dev/null 2>&1 || true
    compose --profile legacy-migration rm -f postgres >/dev/null 2>&1 || true
  fi
}
cleanup_decrypted() {
  if [[ -n "${decrypted_dir:-}" && -d "$decrypted_dir" ]]; then
    find "$decrypted_dir" -depth -delete 2>/dev/null || true
  fi
}
trap 'cleanup_legacy_postgres; cleanup_decrypted' EXIT

warn "恢复会覆盖 Service CRM 自己的统一 MySQL 数据库，但不会操作其他容器或数据库"
read -r -p "输入 RESTORE-SERVICE-CRM 确认：" confirmation
[[ "$confirmation" == "RESTORE-SERVICE-CRM" ]] || die "已取消"

export SERVICE_CRM_RELEASE_ID="$(cat "$STATE_DIR/current-release" 2>/dev/null || release_id)"
log "覆盖前先备份当前统一 MySQL"
"$SCRIPT_DIR/backup.sh"
compose stop gateway backend communication

restore_volume() {
  local volume_name="$1"
  local archive_name="$2"
  local mountpoint=""
  mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "$volume_name" 2>/dev/null || true)"
  [[ -n "$mountpoint" && -d "$mountpoint" ]] || die "找不到数据卷：$volume_name"
  find "$mountpoint" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  tar -xzf "$target/$archive_name" -C "$mountpoint"
}

log "恢复 Service CRM MySQL"
# 不再 GRANT ALL：DROP DATABASE 会清掉该库的库级授权，导入后由
# db-privileges.sh apply 按最小权限清单重授运行时+迁移两个账号。
compose exec -T mysql sh -ec \
  'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" mysql -u root -e "DROP DATABASE IF EXISTS \`$MYSQL_DATABASE\`; CREATE DATABASE \`$MYSQL_DATABASE\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"'
gzip -dc "$target/mysql.sql.gz" | compose exec -T mysql sh -ec \
  'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" exec mysql -u root'
"$SCRIPT_DIR/db-privileges.sh" apply

log "恢复上传文件与 Communication 媒体"
restore_volume anywherecrm_uploads_data uploads.tar.gz
restore_volume anywherecrm_communication_media communication-media.tar.gz

compose --profile tools run --rm backend-migrate
compose --profile tools run --rm communication-migrate

legacy_dump=""
if [[ -s "$target/postgres.dump" ]]; then
  legacy_dump="$target/postgres.dump"
elif [[ -s "$target/legacy-postgres.dump" ]]; then
  legacy_dump="$target/legacy-postgres.dump"
fi
if [[ -n "$legacy_dump" ]]; then
  warn "检测到旧双数据库备份，将先恢复 PostgreSQL 快照，再迁入统一 MySQL"
  compose --profile legacy-migration up -d --wait postgres
  legacy_postgres_started=true
  compose --profile legacy-migration exec -T postgres sh -ec \
    'PGPASSWORD="$(cat /run/secrets/postgres_password)" dropdb -U "$POSTGRES_USER" --if-exists "$POSTGRES_DB" && PGPASSWORD="$(cat /run/secrets/postgres_password)" createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
  compose --profile legacy-migration exec -T postgres sh -ec \
    'PGPASSWORD="$(cat /run/secrets/postgres_password)" pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
    < "$legacy_dump"
  compose --profile tools --profile legacy-migration run --rm \
    -e MIGRATE_FROM_POSTGRES=true \
    communication-migrate \
    node dist-server/server/scripts/migrate-postgres-to-mysql.js --apply --resume-completed
  cleanup_legacy_postgres
  legacy_postgres_started=false
fi

compose up -d --no-build communication backend gateway
wait_for_url "http://127.0.0.1:${SERVICE_CRM_HTTP_PORT}/api/health" 60 \
  || die "恢复后应用未通过健康检查"
log "恢复完成"
