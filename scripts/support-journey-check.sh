#!/usr/bin/env bash
# STAGE 1, THE GATE: THE SUPPORT DEPARTMENT DOES OUTWARD WORK ON A LOCAL PLANE.
#
#   ./scripts/support-journey-check.sh                                          # the gate
#   SUPPORT_JOURNEY_PLANT=deny-instead-of-approve ./scripts/support-journey-check.sh    # must go red at step 5
#   SUPPORT_JOURNEY_PLANT=answered-by-twin ./scripts/support-journey-check.sh           # must go red at step 5
#   SUPPORT_JOURNEY_PLANT=tenant-b-borrows-a-bearer ./scripts/support-journey-check.sh  # must go red at step 7
#   SUPPORT_JOURNEY_LIST_PLANTS=1 ./scripts/support-journey-check.sh            # prints the plant names (after the cluster)
#
# `npm run check:support-journey` is this file. docs/loop/COMPANY-OS-PLAN.md
# names its exit code as the one that decides Stage 1.
#
# On a throwaway Postgres cluster with every migration applied, the REAL
# `workspace` and `answer` handlers served over 127.0.0.1:
#
#   1. companies A and B open by first sign-in (both are signup admins), and A
#      hires a Customer Operations employee (hire_agent, department_id 'cs');
#   2. a customer writes (the fake connector's inbox) and A's case_intake with
#      source "connector" opens exactly one case — a DATABASE count — and a
#      second pull opens none;
#   3. the support employee drafts (case_draft, the scripted template): the
#      check says PASS, one approvals row exists, unanswered, kind judgment,
#      risk high, pattern case_reply:<draft_id>, and it is in A's `os`
#      judgment items — the source Needs You reads. Two dishonest bodies
#      ("We guarantee a full refund within 24 hours." and BACKLOG #137's
#      "With no delay you will be refunded.") are each refused 422
#      draft_refused_by_check and add no approval;
#   4. approval is required and nothing is sent without it: case_send_approved
#      before their answer is 409 approval_pending, B aiming at A's case and
#      draft is 404, the fake sent nothing, and the database holds 0 outbound
#      case_messages;
#   5. exactly one send after approval: A approves through the `answer`
#      function; two concurrent case_send_approved calls and a retry leave
#      exactly one message in the fake's outbox AND exactly one outbound row in
#      the database, and the body sent hashes to the approval's body_sha256;
#   6. case_close closes the case with verdict PASS in the database, and a
#      second close is 409; case_send_approved on the closed case is 409
#      case_closed with 0 new outbound rows and 0 new fake sends; and
#      `select distinct verdict from customer_cases` ⊆ {PASS, FAIL, UNVERIFIED},
#      `select distinct status from case_drafts` ⊆ the six draft statuses;
#   7. B is blind: B's case_list and `os` name none of A's ids or the
#      customer's address, B's judgment items hold no A approval, SQL counts of
#      customer_cases, case_drafts and case_messages for B are 0, and the
#      handlers made 0 outbound network calls.
#
# NO EMAIL IS SENT, AND EVERY RUN SAYS SO. The connector is
# `test/harness/support-journey/fake-connector.mjs` (fake://support-outbox),
# installed through `supabase/functions/_shared/support-connector.ts`
# installSupportConnector — the rig-only door — and it has no network. The
# draft is the product's scripted template, not a model. Every run prints
#   drafter: scripted template · connector: fake://support-outbox — no email is sent
#
# PLANTED DEFECTS (SUPPORT_JOURNEY_PLANT). Each perturbs the run so the gate
# MUST go red at the named step. A planted run ALWAYS exits 1 — never 0, and
# never any other code but usage's 2 — so the exit code cannot say whether the
# plant was caught. The LAST LINE does, in exactly one of two shapes:
#   PLANT <name>: CAUGHT at step <n>
#   PLANT <name>: NOT CAUGHT — <never armed | planting failed | the product let it through>
# CAUGHT means the plant was armed on a run with no red before it, and its own
# step then went red by a check (a rig crash is not a refusal). Grep the last
# line, never the exit code: with step 2 already red, "it exits 1" would hold
# for every plant and prove nothing (BACKLOG #143).
#   deny-instead-of-approve    A answers deny; step 5 must find no send.
#   answered-by-twin           raw SQL marks the approval answered approve with
#                              answered_by 'twin'; only their own yes sends, so
#                              step 5 must find no send.
#   tenant-b-borrows-a-bearer  B's step-7 calls carry A's bearer; step 7 must
#                              see A's case through them and go red.
#
# COMPOSED, NOT FORKED. The cluster is `scripts/migrations-apply-check.sh`, run
# in full and lent through ST_KEEP_CLUSTER exactly as
# `scripts/stranger-journey-check.sh` and `scripts/local-plane-check.sh` borrow
# it. Every row goes through `scripts/local-plane/pg-supabase-client.js`, via
# `test/harness/stranger-journey/plane-client.js` (reused, not copied: this
# directory's deno.json maps the supabase-js specifier to it).
#
# DENO PERMISSIONS — THE RULED SET. read, write, env, net=127.0.0.1, and
# --allow-run=psql: the local plane runs one `psql` per statement over the unix
# socket, and nothing else is spawned. This is the ruled permission for this
# gate (BACKLOG #143 asked for it to be written down or removed; it is kept,
# because it is narrower than the stranger journey's bare --allow-run).
#
# EXIT — 0/1/2/3, and nothing else ever leaves this script
#   0  every one of the seven steps was measured and every check in it held;
#      never under a plant
#   1  a check failed or a step was never reached — never 0 on a skipped step;
#      EVERY planted run (read its last line for CAUGHT); and any code the
#      journey exits with outside 0/1/3 — a deno crash is 1, never a new code
#   3  NOT_MEASURED — deno, node, psql, initdb, pg_ctl or shasum is not on this
#      machine, or the migration gate could not build a cluster (under a plant
#      this is 1, with the last line NOT CAUGHT — never armed)
#   2  usage — an argument this script does not know (never read as a run)
#
# Touches nothing outside its own mktemp directory and the cluster's, both
# removed on EXIT. Never starts Docker. Never contacts a hosted plane: the
# handlers' outbound fetch is refused and counted, and the database is a unix
# socket.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

PLANT="${SUPPORT_JOURNEY_PLANT:-}"

# Every exit after the usage check comes through here. Under a plant it is
# always 1, and the last line is the plant's verdict.
finish() {
  if [ -n "$PLANT" ]; then
    [ -n "${2:-}" ] && echo "PLANT $PLANT: NOT CAUGHT — $2"
    exit 1
  fi
  exit "$1"
}

not_measured() {
  echo "? NOT_MEASURED — $1"
  echo "  Nothing about the support journey was observed. Exit 3 (1 under a plant)."
  finish 3 "never armed"
}

for arg in "$@"; do
  echo "✗ unknown argument: $arg — this script takes none (plants are SUPPORT_JOURNEY_PLANT=…). Exit 2 (usage; nothing ran)."
  exit 2
done

# Homebrew's postgres and deno, where this machine keeps them.
[ -d /opt/homebrew/bin ] && PATH="/opt/homebrew/bin:$PATH"
export PATH
for tool in deno node psql initdb pg_ctl shasum; do
  command -v "$tool" >/dev/null 2>&1 || not_measured "$tool is not on PATH"
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/st-support-journey-XXXXXX")"
WORK="$(cd "$WORK" && pwd -P)"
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

echo "══ the cluster, via the gate that already owns it ═════════════════════════"
mig_log="$WORK/migrations.log"
if ! ST_KEEP_CLUSTER="$CLUSTER_ENV" bash "$ROOT/scripts/migrations-apply-check.sh" >"$mig_log" 2>&1; then
  if grep -q "is not on PATH\|could not build its throwaway cluster" "$mig_log"; then
    tail -n 8 "$mig_log" | sed 's/^/   /'
    not_measured "the migration gate could not build a cluster on this machine"
  fi
  tail -n 30 "$mig_log" | sed 's/^/   /'
  echo "✗ scripts/migrations-apply-check.sh failed — the plane this journey needs does not stand up. Exit 1."
  finish 1 "never armed"
fi
tail -n 1 "$mig_log" | sed 's/^/   /'
[ -f "$CLUSTER_ENV" ] || { echo "✗ the migration gate passed but handed over no cluster. Exit 1."; finish 1 "never armed"; }
# shellcheck disable=SC1090
. "$CLUSTER_ENV"
export ST_PG_SOCK ST_PG_PORT ST_PG_DB
enc="$(psql -h "$ST_PG_SOCK" -p "$ST_PG_PORT" -U postgres -d "$ST_PG_DB" -At -c 'show server_encoding')"
[ "$enc" = "UTF8" ] || { echo "✗ CANNOT GRADE — server_encoding=$enc, not UTF8 (see local-plane-check.sh). Exit 3 (1 under a plant)."; finish 3 "never armed"; }

export ST_JOURNEY_WORK="$WORK"
journey_log="$WORK/journey.log"
deno run \
  --allow-read --allow-write --allow-env --allow-net=127.0.0.1 --allow-run=psql \
  --no-check \
  --config "$ROOT/test/harness/support-journey/deno.json" \
  "$ROOT/test/harness/support-journey/journey.js" | tee "$journey_log"
rc=${PIPESTATUS[0]}
journey_rc=$rc
# The journey exits 0 or 1. Anything else — a deno crash, a stray code — is 1.
case $rc in 0|1|3) ;; *) echo "✗ journey exited $rc, outside 0/1/2/3"; rc=1;; esac
if [ -n "$PLANT" ]; then
  # The journey's own account ends in its PLANT line. If it died before that,
  # the line is written here: armed (the journey left plant-armed behind) or not.
  last="$(tail -n 1 "$journey_log" 2>/dev/null || true)"
  if [ "$journey_rc" = 1 ] && [[ "$last" == "PLANT $PLANT: "* ]]; then exit 1; fi
  echo "✗ the journey ended (exit $journey_rc) without its account of the plant; a crash is not a refusal"
  if [ -f "$WORK/plant-armed" ]; then finish 1 "the product let it through"; fi
  finish 1 "never armed"
fi
exit "$rc"
