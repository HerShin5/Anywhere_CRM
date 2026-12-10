#!/bin/sh
set -eu

read_secret() {
  value="$(cat "$1")"
  [ -n "$value" ] || { echo "Secret is empty: $1" >&2; exit 1; }
  printf '%s' "$value"
}

export $(cat /run/secrets/crm_runtime_env | xargs)

export DB_APP_PASSWORD="$(read_secret /run/secrets/mysql_password)"
# 常驻 backend 不再挂载初始管理员口令/凭据表（最小权限）；仅 migrate/首次播种时存在。
if [ -f /run/secrets/initial_admin_password ]; then
  export INITIAL_ADMIN_PASSWORD="$(read_secret /run/secrets/initial_admin_password)"
fi
if [ -f /run/secrets/admin_credentials ]; then
  export SERVICE_CRM_ADMIN_CREDENTIALS_FILE=/run/secrets/admin_credentials
fi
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

exec "$@"
