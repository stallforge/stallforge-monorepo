#!/bin/sh
# Runs once on first start of the official image (docker-entrypoint-initdb.d).
set -eu
read_secret() {
  [ -r "$1" ] || { echo "missing secret file: $1" >&2; exit 1; }
  tr -d '\r\n' < "$1"
}
OWNER_PW=$(read_secret /run/secrets/pg_owner_password)
RUNTIME_PW=$(read_secret /run/secrets/pg_runtime_password)
[ -n "$OWNER_PW" ] && [ -n "$RUNTIME_PW" ] || { echo "empty role secret" >&2; exit 1; }
DB="${APP_DB_NAME:-app}"
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v owner_pw="$OWNER_PW" -v runtime_pw="$RUNTIME_PW" -v db="$DB" <<'SQL'
CREATE ROLE app_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE PASSWORD :'owner_pw';
CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'runtime_pw';
CREATE DATABASE :"db" OWNER app_owner;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO app_owner, app_runtime;
\connect :"db"
ALTER SCHEMA public OWNER TO app_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_runtime;
SQL
