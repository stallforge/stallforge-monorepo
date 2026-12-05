#!/usr/bin/env bash
# Done gate. Exit 0: all passed. 1: a step failed. 2: a step was NOT RUN (never counted as passed).
set -u
cd "$(dirname "$0")/.." || exit 1
ACTIONLINT_PIN="1.7.7" # verify
ZIZMOR_PIN="1.5.2"     # verify
ACT_PIN="0.2.99"       # verify
JOBS="lint typecheck unit contract route-policy import-boundary conformance-sqlite conformance-pg18"
LOG_DIR=".test-logs/ci-local"
mkdir -p "$LOG_DIR"
PASSED=0
FAILED=0
NOTRUN=0
have() { command -v "$1" >/dev/null 2>&1; }
say() { printf '%s\n' "$*"; }
pass() { PASSED=$((PASSED + 1)); say "PASS     $1"; }
notrun() { NOTRUN=$((NOTRUN + 1)); say "NOT RUN  $1 ($2)"; }
fail() { FAILED=$((FAILED + 1)); say "FAIL     $1"; tail -n 40 "$2" | sed 's/^/    /'; }
step() { # $1 name, rest: command
  local name="$1" log
  shift
  log="$LOG_DIR/${name//:/-}.log"
  if "$@" >"$log" 2>&1; then pass "$name"; else fail "$name" "$log"; fi
}
pinned() { # $1 tool, $2 pin, $3 version output
  case "$3" in *"$2"*) return 0 ;; *) notrun "$1" "version differs from the pin ${2}"; return 1 ;; esac
}
sweeper() { # $1 mode
  local log="$LOG_DIR/sweep-$1.log"
  bash scripts/test-sweep.sh "$1" >"$log" 2>&1
  case "$?" in 0) pass "sweep:$1" ;; 2) notrun "sweep:$1" "see $log" ;; *) fail "sweep:$1" "$log" ;; esac
}

if have actionlint; then pinned actionlint "$ACTIONLINT_PIN" "$(actionlint -version 2>&1)" && step actionlint actionlint
else notrun actionlint "not installed"; fi
if have zizmor; then pinned zizmor "$ZIZMOR_PIN" "$(zizmor --version 2>&1)" && step zizmor zizmor .github/workflows
else notrun zizmor "not installed"; fi
if [ -e node_modules/.bin/biome ]; then step biome npx --no-install biome check --error-on-warnings .
else notrun biome "dependencies are not installed"; fi

sweeper preflight
if [ "$FAILED" -gt 0 ]; then say "stopped: a step failed before the jobs started"
elif ! have act; then notrun act "not installed"
elif ! docker info >/dev/null 2>&1; then notrun act "docker is not available"
elif pinned act "$ACT_PIN" "$(act --version 2>&1)"; then
  for job in $JOBS; do step "act:$job" act pull_request -W .github/workflows/ci.yml -j "$job"; done
  sweeper leak-check
fi

say "ci-local: passed=${PASSED} failed=${FAILED} not-run=${NOTRUN}"
if [ "$FAILED" -gt 0 ]; then exit 1; fi
if [ "$NOTRUN" -gt 0 ]; then exit 2; fi
exit 0
