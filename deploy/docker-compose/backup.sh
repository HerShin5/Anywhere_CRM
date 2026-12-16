#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"
load_env

timestamp="$(date +%Y%m%d-%H%M%S)"
target="$BACKUP_DIR/$timestamp"
install -d -m 0700 "$target"

compose ps --status running mysql --quiet | grep -q . \
  || die "统一 MySQL 未运行，拒绝生成不完整备份"
log "备份 Service CRM 统一 MySQL（包含 CRM 与 Communication）"
compose exec -T mysql sh -ec \
  'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" exec mysqldump -u root --single-transaction --routines --triggers --databases "$MYSQL_DATABASE"' \
  | gzip -c > "$target/mysql.sql.gz"
gzip -t "$target/mysql.sql.gz" || die "MySQL 备份压缩文件校验失败"

archive_volume() {
  local volume_name="$1"
  local archive_name="$2"
  local mountpoint=""
  mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "$volume_name" 2>/dev/null || true)"
  [[ -n "$mountpoint" && -d "$mountpoint" ]] || die "找不到数据卷：$volume_name"
  tar -C "$mountpoint" -czf "$target/$archive_name" .
  gzip -t "$target/$archive_name" || die "数据卷备份损坏：$archive_name"
}

if ! docker volume inspect anywherecrm_uploads_data >/dev/null 2>&1; then
  log "首次创建上传文件持久卷"
  docker volume create \
    --label com.docker.compose.project=anywherecrm \
    --label com.docker.compose.volume=uploads_data \
    anywherecrm_uploads_data >/dev/null
  legacy_backend_container="$(compose ps --quiet backend 2>/dev/null || true)"
  if [[ -n "$legacy_backend_container" ]]; then
    uploads_mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' anywherecrm_uploads_data)"
    if docker cp "$legacy_backend_container:/app/uploads/." "$uploads_mountpoint/" >/dev/null 2>&1; then
      log "已把旧后端容器中的上传文件迁入持久卷"
    else
      warn "旧后端容器没有可迁移的 /app/uploads，使用空上传卷继续"
    fi
  fi
fi

log "备份上传文件、Logo、公章、签名与 Communication 媒体"
archive_volume anywherecrm_uploads_data uploads.tar.gz
archive_volume anywherecrm_communication_media communication-media.tar.gz

cp -p "$ENV_FILE" "$target/deploy.env"
cp -a "$SECRETS_DIR" "$target/secrets"
chmod -R go-rwx "$target"
(cd "$target" && find . -type f ! -name SHA256SUMS -print \
  | LC_ALL=C sort \
  | while IFS= read -r file; do sha256sum "$file"; done \
  > SHA256SUMS)
# 备份加密（2026-12-11 起默认开启）：整包用 GPG 公钥加密成 <时间戳>.tar.gz.gpg 并删除
# 明文目录。公钥默认用本目录 backup-public-key.asc（非秘密，可进仓库）；私钥永不上服务器，
# 由大哥离线保管，恢复步骤见 BACKUP-ENCRYPTION.md。
#   SERVICE_CRM_BACKUP_GPG_RECIPIENT=<指纹>     改用服务器 keyring 里已导入的公钥
#   SERVICE_CRM_BACKUP_GPG_PUBLIC_KEY_FILE=<路径> 改用指定公钥文件
#   SERVICE_CRM_BACKUP_GPG_DISABLED=true        主动关加密（明文含 secrets 副本，慎用）
# 配置了加密却缺 gpg/公钥时直接失败（fail-closed），绝不静默生成明文备份。
if [[ "${SERVICE_CRM_BACKUP_GPG_DISABLED:-}" == "true" ]]; then
  warn "备份未加密（已显式关闭 GPG，含 secrets 明文副本）：$target"
  log "备份完成：$target"
else
  command -v gpg >/dev/null || die "备份加密已启用但服务器没有 gpg（装 gnupg，或显式 SERVICE_CRM_BACKUP_GPG_DISABLED=true 关加密）"
  gpg_home=""
  recipient="${SERVICE_CRM_BACKUP_GPG_RECIPIENT:-}"
  if [[ -z "$recipient" ]]; then
    public_key_file="${SERVICE_CRM_BACKUP_GPG_PUBLIC_KEY_FILE:-$SCRIPT_DIR/backup-public-key.asc}"
    [[ -s "$public_key_file" ]] || die "找不到备份加密公钥文件：$public_key_file（或显式 SERVICE_CRM_BACKUP_GPG_DISABLED=true 关加密）"
    recipient="$(gpg --batch --with-colons --show-keys "$public_key_file" 2>/dev/null | awk -F: '$1=="fpr"{print $10; exit}')"
    [[ "$recipient" =~ ^[0-9A-Fa-f]{40}$ ]] || die "备份加密公钥文件解析不出指纹：$public_key_file"
    gpg_home="$(mktemp -d)"
    chmod 0700 "$gpg_home"
    GNUPGHOME="$gpg_home" gpg --batch --quiet --import "$public_key_file" \
      || { rm -rf "$gpg_home"; die "备份加密公钥导入失败：$public_key_file"; }
  fi
  if ! tar -C "$BACKUP_DIR" -czf - "$timestamp" \
      | GNUPGHOME="${gpg_home:-$HOME/.gnupg}" gpg --batch --yes --trust-model always --encrypt \
          --recipient "$recipient" \
          --output "$BACKUP_DIR/$timestamp.tar.gz.gpg"; then
    [[ -n "$gpg_home" ]] && rm -rf "$gpg_home"
    rm -f "$BACKUP_DIR/$timestamp.tar.gz.gpg"
    die "备份 GPG 加密失败，明文目录保留在 $target 供排查（未删除）"
  fi
  [[ -n "$gpg_home" ]] && rm -rf "$gpg_home"
  find "$target" -depth -delete
  log "备份完成（GPG 加密，收件指纹 $recipient）：$BACKUP_DIR/$timestamp.tar.gz.gpg"
fi

retention="${SERVICE_CRM_BACKUP_RETENTION_COUNT:-10}"
[[ "$retention" =~ ^[0-9]+$ ]] && (( retention >= 2 && retention <= 100 )) \
  || die "SERVICE_CRM_BACKUP_RETENTION_COUNT 必须是 2 到 100 之间的整数"
kept=0
while IFS= read -r candidate; do
  name="$(basename "$candidate")"
  [[ "$name" =~ ^[0-9]{8}-[0-9]{6}(\.tar\.gz\.gpg)?$ ]] || continue
  kept=$((kept + 1))
  if (( kept > retention )); then
    if [[ -d "$candidate" ]]; then find "$candidate" -depth -delete; else rm -f "$candidate"; fi
    log "已清理超过保留数量的旧备份：$name"
  fi
done < <(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 \( -type d -o -name '*.tar.gz.gpg' \) -print | LC_ALL=C sort -r)
