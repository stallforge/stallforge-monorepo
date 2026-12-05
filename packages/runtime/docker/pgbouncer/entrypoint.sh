#!/bin/sh
# Build the PgBouncer user list from secret files into a memory filesystem path.
set -eu
read_secret() {
  [ -r "$1" ] || { echo "missing secret file: $1" >&2; exit 1; }
  tr -d '\r\n' < "$1"
}
OWNER_PW=$(read_secret /run/secrets/pg_owner_password)
RUNTIME_PW=$(read_secret /run/secrets/pg_runtime_password)
SUPER_PW=$(read_secret /run/secrets/pg_super_password)
{
  printf '"app_owner" "%s"\n' "$OWNER_PW"
  printf '"app_runtime" "%s"\n' "$RUNTIME_PW"
  printf '"postgres" "%s"\n' "$SUPER_PW"
} >/tmp/userlist.txt
chmod 600 /tmp/userlist.txt
exec pgbouncer /etc/pgbouncer/pgbouncer.ini
