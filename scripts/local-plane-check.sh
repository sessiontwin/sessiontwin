#!/usr/bin/env bash
# THE WHOLE LOOP, ON ONE MACHINE, WITH NOTHING DEPLOYED.
#
#   hire_agent → skill_create → skill_grant → enqueue → claim → step → close
#   → verify → learnings, and the granted skill out to real files on disk.
#
# AND, SINCE 2026-08-31, IT IS THE DECIDER FOR ACCEPTANCE CRITERION 7. §14 of
# chain.js exercises `employee_create` — the one call that does hire_agent +
# skill_create + skill_grant + schedule_create together — and asserts what the
# criterion actually names: an agents row AND a skill bundle granted, the
# second half proved by a REAL claim carrying all three skills to a worker.
# `docs/ACCEPTANCE-23.md` row 7 names this command; the number it should be
# read against is what §14 prints, not what this script's final line says about
# the run as a whole.
#
# The Verdict and all five evidence columns are written by the REAL `verify`
# handler. They were written by raw SQL in this rig until 2026-08-30, with a
# comment saying no handler wrote them — true when it was written, false within
# hours (`3f68810`), and a stand-in left standing in front of the product it was
# built to measure. See chain.js's header.
#
#   ./scripts/local-plane-check.sh
#   ./scripts/local-plane-check.sh --wire-check   # + one planted defect per
#                                                 #   assertion, each expected
#                                                 #   to be refused
#
# ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
#
# On 2026-08-30 this repository held 44 written migrations of which ZERO were
# applied to the hosted project, and a set of edge functions that were written
# and not deployed. Everything built that week — the skill inlet, the verdict
# evidence columns, the learnings action, UNVERIFIED/UNKNOWN — had never once
# executed against a database. The gap read as "blocked on a maintainer", and
# most of it was not: `scripts/migrations-apply-check.sh` already stands a
# cluster up and applies all 44 from empty. If the handlers can be pointed at
# THAT cluster, the whole chain runs here, offline, with nothing deployed.
#
# READ THAT FIRST SENTENCE AS MOTIVE, NOT AS A MEASUREMENT (noted 2026-09-01).
# "of which ZERO were applied to the hosted project" was never measured by
# anything in this repository — no file here contacts that plane, by design.
# It is the origin of a belief that was then repeated into this script's closing
# banner, into chain.js twice, and out into documents that planned work around
# it. The reasoning it motivates stands on its own and needs no such claim: this
# chain is worth running because it exercises the handlers locally, whatever the
# hosted plane happens to hold. The sentence is left in place, dated and marked,
# because deleting it would hide where the belief came from — but nothing may
# cite it, and no number in this file's OUTPUT is typed by hand any more.
#
# ── WHAT IS COMPOSED AND WHAT IS NEW ────────────────────────────────────────
#
# COMPOSED, not rebuilt:
#   · the cluster and the 44 migrations — `scripts/migrations-apply-check.sh`,
#     run IN FULL (every one of its assertions, unchanged), then lent through
#     ST_KEEP_CLUSTER. This script never runs initdb.
#   · the way the handlers are driven — the `Deno.serve` interception in
#     `test/harness/supabase-plane/run.js` and the deno.json specifier remap.
#   · the disk side — morning's own `materializeSkills` and `packDigest`.
#
# NEW, because nothing did it:
#   · `local-plane/pg-supabase-client.js` — the supabase-js builder translated
#     to SQL against the real cluster, so `.rpc()` runs the MIGRATION'S OWN
#     function instead of a hand copy of its WHERE clause.
#   · `local-plane/recompute-digest.sh` — a second, independent implementation
#     of the pack digest, in shell.
#
# ── WHAT A PASS HERE IS AND IS NOT ──────────────────────────────────────────
#
# A pass here is: real Postgres, every migration applied, the real handler
# source, real files on disk. That is strictly more than any harness in this
# repository proved before it.
#
# A pass here is NOT a deploy and says nothing about the hosted project. There
# is no PostgREST (it is translated), no GoTrue, no edge-runtime and no network
# hop. `supabase functions serve` was measured as unusable on this machine on
# 2026-08-30: it requires Docker and there is no container runtime installed at
# all. Nor is there an isolate boundary: `workspace`, `report` and `verify` are
# imported into ONE deno process, so verify's independence is proved as LOGIC
# (it reads `passed` out of storage and refuses a browser credential) and not as
# process separation. And the missing-column fallback is reached by RENAMING the
# five columns on a cluster that has them, which is Postgres's 42703 and not
# PostgREST's PGRST204. Whether the DEPLOYED project behaves this way is
# UNVERIFIED and only a real deploy answers it — that is the founder's call and
# this script must never be quoted as if it had made it. The run prints all of
# this at the end too; a limit stated only in a comment is a limit nobody reads.
#
# Touches nothing but $TMPDIR. Never connects to any hosted database: the
# client refuses any ST_PG_SOCK that is not a unix socket directory.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/st-local-plane-XXXXXX")"
CLUSTER_ENV="$WORK/cluster.env"
FAKE_REPO="$WORK/repo"
mkdir -p "$FAKE_REPO"

# The cluster is not ours until migrations-apply-check.sh hands it over, and
# from that moment we own the shutdown — including when the chain below throws.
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

for tool in deno node psql shasum; do
  command -v "$tool" >/dev/null 2>&1 || { echo "✗ $tool is required and not on PATH"; exit 2; }
done

echo "══ stage 1/2 — the cluster, via the gate that already owns it ═════════════"
echo "   (scripts/migrations-apply-check.sh, in full — every assertion it makes)"
echo
ST_KEEP_CLUSTER="$CLUSTER_ENV" bash "$ROOT/scripts/migrations-apply-check.sh"

[ -f "$CLUSTER_ENV" ] || { echo "✗ the migration gate passed but handed over no cluster"; exit 1; }
# shellcheck disable=SC1090
. "$CLUSTER_ENV"
export ST_PG_SOCK ST_PG_PORT ST_PG_DB
export ST_FAKE_REPO="$FAKE_REPO"

# ── THE BORROWED CLUSTER IS ASKED ITS UNIT AT THE POINT OF USE (2026-09-01) ──
#
# migrations-apply-check.sh now refuses to hand over a cluster that is not UTF8,
# so on the only path that exists today this can never fire. It is here anyway,
# and the reason is the one thing this script does that the other does not: the
# REAL edge handlers run below, and they validate lengths in JavaScript, where a
# string's length is UTF-16 code units. Postgres's char_length agrees with that
# for the BMP and disagrees for astral characters — and agrees with NEITHER
# under SQL_ASCII, where it counts bytes. The whole value of stage 2 is that
# handler and database are checked against each other; if the database is
# measuring in bytes, that comparison is void and every green below is a green
# about nothing. `f748faf` is exactly this class of bug, and it could not have
# gone red on the cluster this script ran on until today.
#
# So it asks the database it was handed, not the script that handed it over.
# Line 54 says "this script never runs initdb" — true, and that is precisely why
# an inherited property must be verified rather than assumed. Exit 2, matching
# the missing-tool refusal above: the rig cannot grade, which is not a verdict
# on the chain.
plane_encoding="$(psql -h "$ST_PG_SOCK" -p "$ST_PG_PORT" -U postgres -d "$ST_PG_DB" -At -c 'show server_encoding')"
if [ "$plane_encoding" != "UTF8" ]; then
  echo "✗ CANNOT GRADE — the handed-over cluster reports server_encoding=$plane_encoding, not UTF8."
  echo "  The handlers below count characters; this database would count bytes. Comparing"
  echo "  them proves nothing, so the chain is not run. See the initdb comment in"
  echo "  scripts/migrations-apply-check.sh."
  exit 2
fi
echo "   cluster unit confirmed at the point of use: server_encoding=$plane_encoding"

echo
echo "══ stage 2/2 — the chain, on the real handlers, against that cluster ══════"

# --no-check: this runs the handlers, it does not type-check them. `deno check`
# over supabase/functions is a different gate and pretending to be it here would
# report a type error as a chain failure.
# `set -e` would abort before `rc=$?` could be read, and an exit code nobody
# read is the shape of the bug that bit twice today — a piped or swallowed
# status reported as a pass.
chain() {
  deno run \
    --allow-read --allow-write --allow-env --allow-run \
    --no-check \
    --config "$ROOT/scripts/local-plane/deno.json" \
    "$ROOT/scripts/local-plane/chain.js"
}

rc=0
chain || rc=$?

# ── WIRE-CHECK ───────────────────────────────────────────────────────────────
#
# `--wire-check` re-runs the chain once per planted defect, on this same
# cluster, and each of those runs is expected to go RED. A GREEN run with a
# defect in place is reported as a failure of the wire-check, because an
# assertion nobody has watched refuse is not an assertion.
#
# The defects live in the cluster and in the throwaway repo — this lane's own
# things. The stronger product mutations (making `missionVerdictState` answer
# PASS on absence; making `close` write its own verdict row; making
# `verdictEvidenceColumns` return {} while still reporting a full
# `evidence_recorded`) are in `supabase/functions/**`, which is edge-hand's, and
# an out-of-lane edit is not made here even as one to be restored. They are
# named in chain.js so the gap is on the record rather than implied.
#
# `evidence-only-in-the-response` is the one that guards the new §10: it empties
# the five columns in the cluster AFTER verify has answered 200 with a full
# `evidence_recorded`. A rig that graded the response body instead of the
# database would stay green through it — which would make calling the real
# handler no improvement over the SQL insert it replaced.
#
# The chain exits 0 when it CAUGHT its planted defect and 1 when it did not,
# and a mutated run never prints the word PASS — see chain.js.
# THE `rc -eq 0` GUARD THAT USED TO BE ON THIS LINE IS GONE (2026-09-01).
#
# It read `[ "$1" = "--wire-check" ] && [ "$rc" -eq 0 ]`, so the wire-check ran
# only once everything already passed — which is to say, never in the state a
# repository is actually in when someone reaches for it. Measured that morning:
# a stale §10/§11 fixture put four checks red, and `--wire-check` therefore did
# nothing at all, silently, printing not one word about the seven defects it had
# not planted. §14's green — the whole of acceptance criterion 7 — had never once
# been watched refuse, and nothing said so. A wire-check that mutes itself
# exactly when the suite is unhealthy is worse than none: it reports its own
# absence as agreement.
#
# THE GUARD WAS ALSO ALREADY REDUNDANT. It dated from when a mutated run passed
# on `failures > 0`, where a pre-existing red would indeed have been read as a
# defect caught. `MUTATION_EXPECT` (chain.js) replaced that on 2026-08-31: a
# mutated run now passes only when the NAMED check went red, and every other red
# is printed under "are NOT evidence here". The discrimination lives there, so
# nothing is lost by planting defects on a red tree — and everything is lost by
# not planting them.
#
# So the wire-check now runs whenever it is asked for. When the clean run was
# red it says so first, because a reader must not mistake the collateral reds
# below for the defect under test.
if [ "${1:-}" = "--wire-check" ]; then
  echo
  echo "══ wire-check — one planted defect per run, each expected to go RED ═══════"
  if [ "$rc" -ne 0 ]; then
    echo "   ⚠ the CLEAN run above was RED (exit $rc). Each defect below is still judged"
    echo "     only by whether the check it NAMES went red; the pre-existing reds are"
    echo "     listed per run as \"NOT evidence here\". Fix them, then read this again."
  fi
  wire_failed=0
  # THE LIST COMES FROM chain.js, WHICH IS WHERE THE DEFECTS ARE DEFINED.
  #
  # This loop used to name the nine defects itself. `MUTATION_EXPECT` in
  # chain.js names them too, and the two drifted the first time a section was
  # added: §15 registered two defects there and this file planted neither, so
  # `--wire-check` printed "every planted defect was refused" over a wire it had
  # never touched. One list now, read from the file that owns it.
  #
  # AND PLANTING NOTHING IS NOT PASSING. If that read ever comes back empty —
  # a rename, a moved constant, a chain.js that will not start — the loop would
  # run zero times and this whole block would report success having tested
  # nothing, which is the exact failure it exists to catch one level down.
  defects="$(ST_LOCAL_PLANE_LIST_MUTATIONS=1 chain 2>/dev/null || true)"
  n_defects="$(printf '%s\n' "$defects" | grep -c '^[a-z][a-z0-9-]*$' || true)"
  if [ "$n_defects" -eq 0 ]; then
    echo "   ✗ could not read the mutation list from chain.js — planting nothing is not passing"
    exit 1
  fi
  echo "   ${n_defects} defect(s) registered in chain.js MUTATION_EXPECT"
  for defect in $defects; do
    echo
    echo "── planting: $defect"
    dout="$WORK/wire-$defect.txt"
    drc=0
    ST_LOCAL_PLANE_MUTATE="$defect" chain > "$dout" 2>&1 || drc=$?
    grep -E "^  ✗" "$dout" | sed 's/^/     /' | head -6 || true
    # A CRASH IS NOT A GREEN, AND MUST NOT BORROW THAT SENTENCE.
    #
    # This read any non-zero exit from `chain` as "NOT CAUGHT — every check
    # passed with the defect in place". That sentence is a MEASUREMENT: it says
    # the assertion ran and stayed green. When chain dies for an unrelated
    # reason — and on 2026-09-05 this machine had 2.5Gi of disk left, load 7.9
    # and 168MB of free RAM, which crashed a run inside stage 1 — nothing about
    # the check was observed at all, and the run printed that it was.
    #
    # Measured the same day: `digest-compared-to-itself` read NOT CAUGHT once,
    # then caught 8/8 on repeat. The check was never broken; this line was.
    #
    # Both branches still fail the wire-check, because an unmeasured defect must
    # not pass. Only the WORD changes, which is the whole of §38: UNKNOWN and
    # FAILED are different findings and the fix for each is different.
    if [ "$drc" -eq 0 ]; then
      echo "   ✓ caught — $(grep -c '^  ✗' "$dout") check(s) went red"
    elif grep -q "THE GATE DID NOT NOTICE" "$dout"; then
      echo "   ✗ NOT CAUGHT — every check passed with the defect in place"
      wire_failed=1
    else
      echo "   ? INCONCLUSIVE — chain exited $drc without reaching a verdict on this defect."
      echo "     Nothing was measured about it. Its last line was:"
      tail -n 2 "$dout" | sed 's/^/       /'
      wire_failed=1
    fi
  done
  [ "$wire_failed" -eq 0 ] || { echo; echo "✗ wire-check failed"; exit 1; }
  echo
  echo "wire-check: every planted defect was refused."
fi

echo
echo "══════════════════════════════════════════════════════════════════════════"
# ── THE BANNER SAYS ONLY WHAT THIS RUN OBSERVED (rewritten 2026-09-01) ───────
#
# It used to end with a flat factual claim about a remote system:
#
#     "Nothing was deployed; none of these migrations are applied to the hosted
#      plane."
#
# NOTHING IN THIS SCRIPT HAD EVER LOOKED. That sentence was hardcoded prose about
# a database this gate is architecturally forbidden to contact — §13 of chain.js
# asserts `0 real fetch call(s)` and that property is worth more than the
# sentence was. It was printed on every green run, including runs whose repair
# depended on migrations it claimed were not applied.
#
# It is the third instance of one defect class found in a single evening: a
# claim about the hosted plane, written into an artifact, believed, and never
# run. The other two were in documents. THIS ONE WAS IN A GATE'S OWN OUTPUT,
# which is the worse place for it — a gate's output is what people trust when
# they have stopped reading documents, and §38 No Fiction binds hardest here.
#
# THE PURPOSE OF THE BANNER SURVIVES INTACT AND MUST. A local Postgres run
# genuinely does not prove the deployed project behaves this way, and saying so
# loudly is the honest half. What is removed is only the fabricated specific.
#
# WHY IT REFUSES TO CHARACTERISE THE PLANE RATHER THAN DERIVING THE TRUTH.
# Deriving it means `supabase migration list --linked` — a credentialled network
# call to production, inside a gate whose central property is that it makes
# none. That trade is not worth it: a checker that reaches production to print a
# footnote can fail, hang, leak, or write, and every one of those is a worse
# outcome than an unanswered question. So the banner states what the run
# MEASURED and then declines, in both directions, to say anything about a system
# it never contacted. "All applied" would repeat the defect exactly as much as
# "none applied" did; the fix is not a better guess, it is refusing to guess.
#
# AND NO NUMBER HERE IS TYPED BY HAND. `migration_files` counts the repository's
# own files at run time, so the one quantity the banner states cannot go stale
# the way "55 migrations are written" and "44 written migrations" already did in
# this same file and its chain. A sentence about state that is not derived from
# state is a sentence that will be wrong later.
migration_files="$(find "$ROOT/supabase/migrations" -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')"
if [ "$rc" -eq 0 ] && [ -z "${ST_LOCAL_PLANE_MUTATE:-}" ]; then
  echo "PASS (local, participant-executed) — real Postgres, real handlers, real files."
  echo
  echo "WHAT THIS RUN OBSERVED: it applied this repository's $migration_files migration files to a"
  echo "throwaway local cluster, and ran the handler source in this working tree against it."
  echo
  echo "UNVERIFIED — that the DEPLOYED project behaves this way. This run made ZERO"
  echo "network calls (chain.js §13 asserts it), so it did not look at the hosted"
  echo "project even once. Whether that plane has these migrations applied, has these"
  echo "handlers deployed, or has neither, is UNKNOWN TO THIS RUN — in BOTH directions."
  echo "This banner will not characterise a system it never contacted. Reading that"
  echo "plane, and deploying to it, are both the founder's."
fi
exit "$rc"
