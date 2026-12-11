#!/usr/bin/env bash
# Kill the participant at a random moment, N times, with a random successor
# model. Assert every time: nothing was duplicated, nothing was lost, the false
# completion claim was refused, and the mission still reached a verified state.
#
# Each run gets its own scratch repository. That is not tidiness — while every
# run shared one directory, a concurrent `npm test` or a second harness could
# delete a mission mid-flight, and the resulting failure was indistinguishable
# from a real defect. A reliability harness whose failures you have to explain
# away is worse than no harness.
#
# The bar before this goes on a live stage is 200.
set -uo pipefail

RUNS=${1:-10}

# ── ZERO RUNS IS NOT A PASS (2026-09-18) ─────────────────────────────────────
#
# Reproduced on this checkout before the guard below existed, verbatim:
#
#     $ bash test/chaos.sh 0
#       0 passed, 0 failed out of 0
#     EXIT=0
#
#     $ bash test/chaos.sh abc
#     seq: invalid floating point argument: 'abc'
#       0 passed, 0 failed out of abc
#     EXIT=0
#
# `for i in $(seq 1 "$RUNS")` iterates zero times for 0, and for a non-numeric
# argument `seq` writes its complaint to stderr and expands to NOTHING — so the
# loop body never ran, `fail` stayed 0, and `[ "$fail" -eq 0 ]` reported that a
# harness which killed no participant, started no mission and read no ledger
# had held. This file's own header sets the bar at 200 runs; a harness that
# says "held" after 0 is not a weaker version of that bar, it is the absence of
# one wearing its exit code.
#
# The argument is checked before anything is spent, and the loop's work is
# COUNTED at the end rather than assumed, because the argument is only one of
# the ways the body can fail to run.
case "$RUNS" in
  ''|*[!0-9]*)
    echo "chaos: REFUSED — the run count must be a positive integer, got '$RUNS'." >&2
    echo "  Nothing was run, so nothing is known. A harness that kills no" >&2
    echo "  participant has not shown that anything survives being killed." >&2
    exit 2 ;;
esac
if [ "$RUNS" -lt 1 ]; then
  echo "chaos: REFUSED — a run count of $RUNS measures nothing, and 'measured" >&2
  echo "  nothing' is not the sentence 'nothing was duplicated or lost'." >&2
  exit 2
fi

HERE="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass=0; fail=0

for i in $(seq 1 "$RUNS"); do
  WHO=$(printf '%s\n' claude-opus-5 gpt-5-codex gemini-3-pro | sort -R | head -1)
  REPO="$WORK/run-$i"

  out=$(FAST=1 STWIN_STEP_MS=40 WHO="$WHO" STWIN_REPO="$REPO" bash "$HERE/demo/run.sh" 2>&1)

  problems=""
  grep -q "not retried"          <<<"$out" || problems+=" in-flight-effect-not-probed"
  grep -q "REJECTED"             <<<"$out" || problems+=" false-completion-accepted"
  grep -q "COMPLETE · VERIFIED"  <<<"$out" || problems+=" never-verified"
  grep -q "no credential exists" <<<"$out" || problems+=" forbidden-effect-allowed"

  # No effect may be started twice, no phase change may be unguarded or
  # discontinuous, and the mission must end where it says it ended.
  checks=$(REPO="$REPO" node -e '
    const fs=require("fs");
    const p=process.env.REPO+"/.stwin/events.jsonl";
    let ev;
    try { ev=fs.readFileSync(p,"utf8").trim().split("\n").map(JSON.parse); }
    catch (e) { console.log("ledger-unreadable"); process.exit(0); }

    const bad=[];
    const started=ev.filter(e=>e.type==="EffectStarted").map(e=>e.payload.id);
    if (started.length!==new Set(started).size) bad.push("duplicated-effects");

    let cur="DRAFT";
    for (const t of ev.filter(e=>e.type==="MissionPhaseChanged").map(e=>e.payload)) {
      if (t.from!==cur) bad.push(`discontinuity:${cur}->${t.from}`);
      if (!t.guards?.length) bad.push(`unguarded:${t.from}->${t.to}`);
      if (t.guards?.some(g=>!g.ok)) bad.push(`failed-guard:${t.from}->${t.to}`);
      cur=t.to;
    }
    if (cur!=="COMPLETED") bad.push(`ended-in-${cur}`);
    console.log(bad.join(",")||"ok");
  ' 2>&1)
  [ "$checks" = "ok" ] || problems+=" ledger:$checks"

  chain=$(cd "$REPO" && STWIN_REPO="$PWD" node "$HERE/bin/stwin.js" log 2>&1 | tail -1)
  grep -q "chain intact" <<<"$chain" || problems+=" chain-broken"

  if [ -z "$problems" ]; then
    pass=$((pass+1)); printf '  run %3d  %-14s ok\n' "$i" "$WHO"
    rm -rf "$REPO"
  else
    fail=$((fail+1)); printf '  run %3d  %-14s FAILED:%s\n' "$i" "$WHO" "$problems"
    printf '%s\n' "$out" | tail -25
    printf '  (repository kept for inspection: %s)\n' "$REPO"
    trap - EXIT   # keep the evidence
  fi
done

echo
echo "  $pass passed, $fail failed out of $RUNS"

# The verdict is about the runs that HAPPENED, and the count above is kept by
# the loop that is being graded. An independent question — did the body run as
# many times as was asked? — catches the cases the argument check above cannot:
# a `seq` that dies partway, a body that `break`s, a future edit that filters
# the run list. Fewer runs than requested is not a smaller pass; it is a partial
# measurement, and reporting one as the other is what the guard above exists to
# stop at N=0. Same defect, every other N.
RAN=$((pass + fail))
if [ "$RAN" -ne "$RUNS" ]; then
  echo
  echo "chaos: UNMEASURED — $RUNS run(s) were asked for and $RAN completed." >&2
  echo "  The missing $((RUNS - RAN)) neither passed nor failed. This is not a" >&2
  echo "  verdict on the runtime; it is a verdict on this run." >&2
  exit 2
fi

[ "$fail" -eq 0 ]
