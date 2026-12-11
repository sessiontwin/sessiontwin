#!/usr/bin/env bash
# THE TWIN LOOP, END TO END, ON ONE MACHINE.
#
#   engineering PASS → product_changed → one question → a machine cannot answer
#   → the founder does → the objective is admitted → the writer is handed WHY
#   → the work is verified → the Twin folds again and does not loop.
#
# Composed, not rebuilt. The cluster and every migration come from
# `scripts/migrations-apply-check.sh` run IN FULL, lent through ST_KEEP_CLUSTER
# exactly as `scripts/local-plane-check.sh` borrows it; the handler interception
# and the translated supabase client come from `scripts/local-plane/`. This
# script runs no initdb and reimplements neither.
#
#   ./scripts/twin-chain-check.sh
#
# A PASS HERE IS: the loop ran, against a real PostgreSQL cluster that enforced
# its own constraints and triggers, through the real handler source on disk.
#
# A PASS HERE IS NOT A DEPLOY. There is no PostgREST (it is translated), no
# GoTrue, no edge-runtime, no network hop and no isolate boundary. Whether the
# HOSTED project behaves this way is UNVERIFIED — only `supabase db push` and a
# deploy answer that, and both are the founder's. Nor did any model run: the
# chain proves the company asks, waits for a human, hands over the right context
# and records the outcome. It says nothing about the quality of any copy.
#
# Touches nothing but $TMPDIR. Never connects to any hosted database.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/st-twin-chain-XXXXXX")"
CLUSTER_ENV="$WORK/cluster.env"
FAKE_REPO="$WORK/repo"
mkdir -p "$FAKE_REPO"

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

for tool in deno node psql; do
  command -v "$tool" >/dev/null 2>&1 || { echo "✗ $tool is required and not on PATH"; exit 2; }
done

echo "══ stage 1/2 — the cluster, via the gate that already owns it ═════════════"
ST_KEEP_CLUSTER="$CLUSTER_ENV" bash "$ROOT/scripts/migrations-apply-check.sh" >/dev/null
[ -f "$CLUSTER_ENV" ] || { echo "✗ the migration gate passed but handed over no cluster"; exit 1; }
# shellcheck disable=SC1090
. "$CLUSTER_ENV"
export ST_PG_SOCK ST_PG_PORT ST_PG_DB
export ST_FAKE_REPO="$FAKE_REPO"
echo "   every migration applied; cluster handed over"

# The handlers below count characters in JavaScript (UTF-16 code units) and the
# database counts them in char_length. Those agree only on a UTF8 cluster, and
# under SQL_ASCII postgres counts BYTES — which would make every comparison in
# stage 2 a green about nothing. Asked at the point of use, not inherited.
plane_encoding="$(psql -h "$ST_PG_SOCK" -p "$ST_PG_PORT" -U postgres -d "$ST_PG_DB" -At -c 'show server_encoding')"
if [ "$plane_encoding" != "UTF8" ]; then
  echo "✗ CANNOT GRADE — server_encoding=$plane_encoding, not UTF8."
  exit 2
fi

echo
echo "══ stage 2/2 — the Twin loop, on the real handlers, against that cluster ══"

# --no-check: this RUNS the handlers, it does not type-check them. `deno check`
# is a different gate and reporting a type error as a chain failure would blame
# the loop for something it did not do.
rc=0
deno run \
  --allow-read --allow-write --allow-env --allow-run \
  --no-check \
  --config "$ROOT/scripts/local-plane/deno.json" \
  "$ROOT/scripts/local-plane/twin-chain.js" || rc=$?

exit "$rc"
