#!/bin/bash
# Clean-clone acceptance for stwin — run from the repo root or CI.
#
#   bash scripts/accept-clean-clone.sh
#
# Verifies a fresh clone passes npm test with FLOOR tests. Optional folder-level
# doc check when DOCS_FOLDER points at the workspace root (parent of stwin).
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT"
RUN="$(mktemp -d)"
FLOOR=1096
DOCS_FOLDER="${DOCS_FOLDER:-}"

fail() { echo "ACCEPT: FAIL at step [$1] — $2"; echo "evidence: $RUN"; exit 1; }

[ -d "$SRC/.git" ] || fail "inputs" "missing $SRC/.git"

git clone --quiet "$SRC" "$RUN/stwin" > "$RUN/clone.log" 2>&1; rc=$?
[ "$rc" -eq 0 ] || fail "clone" "git clone exit $rc (see clone.log)"

cd "$RUN/stwin" || fail "clone" "cannot enter clone"

if [ -f package-lock.json ]; then
  npm ci > "$RUN/ci.log" 2>&1; rc=$?
  [ "$rc" -eq 0 ] || fail "npm ci" "exit $rc (see ci.log)"
fi

npm test > "$RUN/test.log" 2>&1; test_rc=$?

TESTS="$(grep -m1 '^# tests ' "$RUN/test.log" | awk '{print $3}')"
FAILS="$(grep -m1 '^# fail '  "$RUN/test.log" | awk '{print $3}')"

case "$TESTS" in ''|*[!0-9]*) fail "npm test" "HARNESS FAILURE — no TAP summary (exit $test_rc)";; esac
case "$FAILS" in ''|*[!0-9]*) fail "npm test" "HARNESS FAILURE — unreadable fail count (exit $test_rc)";; esac

if [ "$test_rc" -ne 0 ] || [ "$FAILS" -ne 0 ]; then
  grep -m 20 "not ok" "$RUN/test.log"
  fail "npm test" "PRODUCT FAILURE — $FAILS failed of $TESTS (exit $test_rc)"
fi

if [ "$TESTS" -lt "$FLOOR" ]; then
  fail "npm test" "HARNESS FAILURE — only $TESTS tests; expected $FLOOR"
fi

if [ -n "$DOCS_FOLDER" ] && [ -f "$DOCS_FOLDER/check-folder-docs.sh" ]; then
  bash "$DOCS_FOLDER/check-folder-docs.sh" > "$RUN/docs.log" 2>&1; rc=$?
  if [ "$rc" -eq 2 ]; then
    cat "$RUN/docs.log"
    fail "folder-docs" "HARNESS FAILURE — docs could not be checked"
  elif [ "$rc" -ne 0 ]; then
    cat "$RUN/docs.log"
    fail "folder-docs" "folder docs contradict the repo"
  fi
fi

echo "ACCEPT: PASS — $TESTS tests, $FAILS failed, clean clone at $(git rev-parse --short HEAD)"
echo "evidence: $RUN"
exit 0
