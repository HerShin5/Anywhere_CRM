#!/bin/bash
# Anywhere_CRM 每日定时备份：明文、留 7 天、仅 root。
# 备份本体不挂进容器；只把元数据状态写到单独目录供维护中心只读识别。
set -Eeuo pipefail
umask 077
DIR=/root/backups-daily
STATUS_DIR=/root/backups-daily-status
mkdir -p "$DIR" "$STATUS_DIR"
chmod 700 "$DIR"
chmod 711 "$STATUS_DIR"
TS=$(date +%Y%m%d-%H%M%S)
OUT="$DIR/db-$TS.sql.gz"
TMP="$OUT.partial"
docker exec anywherecrm-mysql-1 sh -ec 'MYSQL_PWD="$(cat /run/secrets/mysql_root_password)" exec mysqldump -u root --single-transaction --routines --triggers --databases "$MYSQL_DATABASE"' | gzip -c > "$TMP"
gzip -t "$TMP"
chmod 600 "$TMP"
mv "$TMP" "$OUT"
find "$DIR" -name 'db-*.sql.gz' -mtime +7 -delete
SIZE=$(stat -c%s "$OUT")
COMPLETED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
STATUS_TMP="$STATUS_DIR/.status.json.partial"
printf '{"completedAt":"%s","fileName":"%s","fileSize":%s,"retentionDays":7,"schedule":"每天 03:00"}\n' \
  "$COMPLETED_AT" "$(basename "$OUT")" "$SIZE" > "$STATUS_TMP"
chmod 644 "$STATUS_TMP"
mv "$STATUS_TMP" "$STATUS_DIR/status.json"
echo "$(date '+%F %T %Z') OK $OUT $SIZE bytes" >> "$DIR/backup.log"
