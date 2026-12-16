#!/bin/sh
set -eu

read_secret() {
  value="$(cat "$1")"
  [ -n "$value" ] || { echo "Secret is empty: $1" >&2; exit 1; }
  printf '%s' "$value"
}

# 最小权限（2026-12-16 独立服务密钥）：communication 只需要 PLUGIN_TOKEN_SECRET，
# 只读拆分后的 communication_runtime_env。刻意不再回落到完整 crm_runtime_env——
# 那会把 JWT_SECRET 等全部后端密钥交给插件，插件被攻陷即可伪造任意用户会话。
# 文件里若还留着 JWT_SECRET/CRM_JWT_SECRET（旧部署），直接拒绝启动并提示替换，
# 避免「以为已隔离、其实密钥还在容器里」。
if [ ! -f /run/secrets/communication_runtime_env ]; then
  echo "communication_runtime_env is required (must contain only PLUGIN_TOKEN_SECRET)" >&2
  exit 1
fi
if grep -Eq '^(JWT_SECRET|CRM_JWT_SECRET)=' /run/secrets/communication_runtime_env; then
  echo "communication_runtime_env must not contain JWT_SECRET/CRM_JWT_SECRET; replace it with PLUGIN_TOKEN_SECRET only" >&2
  exit 1
fi
export $(cat /run/secrets/communication_runtime_env | xargs)
unset JWT_SECRET CRM_JWT_SECRET
if [ -z "${PLUGIN_TOKEN_SECRET:-}" ] || [ "${#PLUGIN_TOKEN_SECRET}" -lt 32 ]; then
  echo "PLUGIN_TOKEN_SECRET (at least 32 characters) is required in communication_runtime_env" >&2
  exit 1
fi

# DB 双账号：只有 *-migrate 容器挂了 mysql_migration_password secret，
# 存在即切到迁移账号（DDL）；常驻容器没有该 secret，继续用运行时账号。
if [ -f /run/secrets/mysql_migration_password ]; then
  export DB_USER="${MYSQL_MIGRATION_USER:-anywhere_crm_migrate}"
  export DB_APP_PASSWORD="$(read_secret /run/secrets/mysql_migration_password)"
else
  export DB_APP_PASSWORD="$(read_secret /run/secrets/mysql_password)"
fi
export SESSION_MASTER_KEY="$(read_secret /run/secrets/communication_session_key)"
export DATABASE_URL="$(node -e '
  const url = new URL("mysql://placeholder/");
  url.username = process.env.DB_USER;
  url.password = process.env.DB_APP_PASSWORD;
  url.hostname = process.env.DB_HOST;
  url.port = process.env.DB_PORT;
  url.pathname = `/${process.env.DB_NAME}`;
  process.stdout.write(url.toString());
')"
unset DB_APP_PASSWORD

if [ "${MIGRATE_FROM_POSTGRES:-false}" = "true" ]; then
  export LEGACY_POSTGRES_PASSWORD="$(read_secret /run/secrets/postgres_password)"
  export SOURCE_DATABASE_URL="$(node -e '
    const url = new URL("postgresql://placeholder/");
    url.username = process.env.LEGACY_POSTGRES_USER;
    url.password = process.env.LEGACY_POSTGRES_PASSWORD;
    url.hostname = process.env.LEGACY_POSTGRES_HOST;
    url.port = process.env.LEGACY_POSTGRES_PORT;
    url.pathname = `/${process.env.LEGACY_POSTGRES_DB}`;
    process.stdout.write(url.toString());
  ')"
  unset LEGACY_POSTGRES_PASSWORD
fi

exec "$@"
