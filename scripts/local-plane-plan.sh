#!/usr/bin/env bash
# The plan-proposal walk (scripts/local-plane/plan-proposal.js) on the real
# workspace and answer handlers, against a cluster built by the migration gate.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/st-plan-XXXXXX")"
CLUSTER_ENV="$WORK/cluster.env"
cleanup() {
  if [ -f "$CLUSTER_ENV" ]; then
    # shellcheck disable=SC1090
    . "$CLUSTER_ENV"
    pg_ctl -D "$ST_PG_DATA" -m immediate stop >/dev/null 2>&1 || true
    rm -rf "$ST_PG_TMP"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT
ST_KEEP_CLUSTER="$CLUSTER_ENV" bash "$ROOT/scripts/migrations-apply-check.sh" >/dev/null
# shellcheck disable=SC1090
. "$CLUSTER_ENV"
export ST_PG_SOCK ST_PG_PORT ST_PG_DB
deno run --allow-read --allow-write --allow-env --allow-run --no-check \
  --config "$ROOT/scripts/local-plane/deno.json" \
  "$ROOT/scripts/local-plane/plan-proposal.js"
