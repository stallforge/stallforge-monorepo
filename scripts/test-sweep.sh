#!/usr/bin/env bash
# Usage: scripts/test-sweep.sh preflight | leak-check | sweep. Exit: 0 clean, 1 leak or cap exceeded, 2 NOT RUN.
# Acts ONLY on the label key stallforge-test or the prefix sft- / sft_. Never a prune, never an unfiltered remove.
set -u
MODE="${1:-}"
KEY="stallforge-test"
TMP_ROOT="${TMPDIR:-${TEMP:-/tmp}}"
TMP_ROOT="${TMP_ROOT%/}"
ADMIN_URL="${STALLFORGE_TEST_ADMIN_URL:-}"
DB_RE='^sft_[0-9a-f]{8}_[a-z0-9_]+$'
NOT_RUN=0
LEAKS=0
CAPS=0
ACTION=check
say() { printf '%s sweep: %s\n' "$(date -u +%H:%M:%S)" "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
docker_ready() { have docker && docker info >/dev/null 2>&1; }

list_containers() { docker ps -aq --filter "label=${KEY}"; }
list_volumes() { docker volume ls -q --filter "label=${KEY}"; }
list_networks() { docker network ls -q --filter "label=${KEY}"; }
list_dirs() { find "$TMP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'sft-*' 2>/dev/null; }
list_dbs() {
  local out
  out="$(psql "$ADMIN_URL" -Atqc "select datname from pg_database where datname like 'sft\_%'")" || return 1
  printf '%s\n' "$out" | grep -E "$DB_RE"
  return 0
}
rm_containers() { xargs -r docker rm -f -v; }
rm_volumes() { xargs -r docker volume rm -f; }
rm_networks() { xargs -r docker network rm; }
rm_dirs() {
  local d
  while IFS= read -r d; do case "$d" in "$TMP_ROOT"/sft-*) rm -rf -- "$d" ;; esac; done
}
rm_dbs() {
  local db
  while IFS= read -r db; do
    if [[ "$db" =~ $DB_RE ]]; then psql "$ADMIN_URL" -qc "drop database if exists \"${db}\" with (force)"; fi
  done
}

category() { # $1 name, $2 lister, $3 remover
  local items count
  if ! items="$($2 2>&1)"; then say "NOT RUN $1: listing failed: $(printf '%s' "$items" | head -1)"; NOT_RUN=1; return; fi
  count=$(printf '%s\n' "$items" | grep -c .)
  if [ "$count" -eq 0 ]; then say "$1: none"; return; fi
  if [ "$ACTION" = sweep ]; then
    say "$1: removing ${count}"
    printf '%s\n' "$items" | $3 || true
    count=$($2 2>/dev/null | grep -c .)
    [ "$count" -eq 0 ] || { say "$1: ${count} remain after sweep"; LEAKS=$((LEAKS + count)); }
  else
    say "LEAK $1: ${count} remain"
    printf '%s\n' "$items" | sed 's/^/  /'
    LEAKS=$((LEAKS + count))
  fi
}

categories() {
  if docker_ready; then
    category containers list_containers rm_containers
    category volumes list_volumes rm_volumes
    category networks list_networks rm_networks
  else
    say "NOT RUN containers, volumes, networks: docker is not available"
    NOT_RUN=1
  fi
  category directories list_dirs rm_dirs
  if [ -z "$ADMIN_URL" ]; then say "databases: no admin URL configured, nothing to check"
  elif ! have psql; then say "NOT RUN databases: psql is not installed"; NOT_RUN=1
  else category databases list_dbs rm_dbs
  fi
}

check_caps() {
  local v running cap="${STALLFORGE_TEST_MAX_CONTAINERS:-2}"
  for v in STALLFORGE_TEST_MAX_CONTAINERS STALLFORGE_TEST_MAX_SUITES; do
    if [ -n "${!v:-}" ] && ! [[ "${!v}" =~ ^[1-9][0-9]*$ ]]; then say "FAILED: ${v} must be a positive integer"; exit 1; fi
  done
  if docker_ready; then
    running=$(docker ps -q --filter "label=${KEY}" | grep -c .)
    if [ "$running" -gt "$cap" ]; then say "FAILED: ${running} labeled containers run, the cap is ${cap}"; CAPS=1; fi
  fi
}

case "$MODE" in
  leak-check) ACTION=check ;;
  sweep) ACTION=sweep ;;
  preflight) check_caps; ACTION=sweep ;;
  *) say "usage: scripts/test-sweep.sh preflight | leak-check | sweep"; exit 64 ;;
esac
categories
if [ "$LEAKS" -gt 0 ] || [ "$CAPS" -gt 0 ]; then say "FAILED: ${LEAKS} labeled resource(s) remain, caps exceeded: ${CAPS}"; exit 1; fi
if [ "$NOT_RUN" -gt 0 ]; then say "NOT RUN: at least one category could not be checked"; exit 2; fi
say "ok: no labeled resources remain"
