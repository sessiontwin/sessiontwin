#!/usr/bin/env bash
# The ten minutes, end to end. Nothing here is simulated: real files, real git,
# real tests, a real kill -9, a real independent verdict.
#
# ISOLATION POSTURE: none needed, and that is a measured claim rather than an
# omission. Every `node "$HERE/participant.js"` below is started by THIS shell,
# in the operator's own process, so no participant launch is being isolated and
# `STWIN_*` isolation variables would read on nothing. `demo/unattended.sh` is
# the script that calls `stwin run`, and it is the one that carries the
# exemption — see the block above its `run` line.
#
# Verified 2026-08-11 on a host with `stwin-agent` (uid 502) provisioned: this
# script completes, while `demo/unattended.sh` did not. If a step here ever
# grows a `stwin run`, it inherits auto-detection and will break the same way.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export STWIN_HOME="$(dirname "$HERE")"
export STWIN_REPO="${STWIN_REPO:-$HERE/repo}"
# An array, not a string: a command string expands by word-splitting, so a
# repository path containing a space (every iCloud, Dropbox and "My Documents"
# layout) handed node a truncated path and the demo died with MODULE_NOT_FOUND.
STWIN=(node "$STWIN_HOME/bin/stwin.js")

dim() { printf '\033[2m%s\033[0m\n' "$1"; }
hdr() { printf '\n\033[1m── %s ─────────────────────────────────────\033[0m\n\n' "$1"; }
pause() { [ "${FAST:-}" = 1 ] || sleep "${1:-2}"; }

# ── reset to a clean pre-migration repo ──────────────────────────────────
bash "$HERE/bootstrap.sh" "$STWIN_REPO" || exit 1
cd "$STWIN_REPO"
export STWIN_STEP_MS=${STWIN_STEP_MS:-700} STWIN_INFLIGHT_MS=0

hdr "1. a mission, not a session"
"${STWIN[@]}" start "eliminate deprecated new Buffer() across the codebase"
pause

hdr "2. it cannot do the thing you are afraid of"
dim "the agent tries to clean up old production backups:"
node "$HERE/participant.js" forbidden
pause

hdr "3. the kill"
dim "starting work. it will be killed mid-effect."
# Kill this run's own participant by pid, and log to this run's own file.
#
# This was `pkill -9 -f "participant.js work"` writing to `/tmp/stwin-demo.log`:
# a pattern kill across the whole machine, and one shared log path. It killed
# participants belonging to other checkouts — during this repository's own
# review it killed processes in three unrelated clones and in the author's
# working copy — and two concurrent runs overwrote each other's log. Both
# produce failures that look exactly like a defect in the product, which is the
# one thing a harness must never do.
# `mktemp -t stwin-demo` is BSD-only. GNU coreutils requires X's in the
# template and fails with "too few X's", leaving DEMO_LOG empty — so
# `node participant.js work >"$DEMO_LOG"` redirected to nothing, the
# participant never started, and no effect ever reached the world. That is
# the whole reason `bash test/chaos.sh 10` failed 10 out of 10 on Linux with
# `in-flight-effect-not-probed` while passing on every macOS machine: there
# was no in-flight effect because there was no participant. This form works
# on both.
DEMO_LOG="${DEMO_LOG:-$(mktemp "${TMPDIR:-/tmp}/stwin-demo.XXXXXX")}"
STWIN_INFLIGHT_MS=4000 node "$HERE/participant.js" work >"$DEMO_LOG" 2>&1 &
DEMO_PARTICIPANT=$!

# Wait for the ledger, not for the clock.
#
# This was `sleep 3` against the participant's 4000ms in-flight window, so the
# kill landed inside that window only if the participant reached it within three
# seconds. On this machine it always did. On a loaded Linux runner it did not:
# the kill arrived before any EffectStarted, so there was no in-flight effect,
# nothing to probe, and `not retried` — the line the whole moment exists to
# produce — was never printed. `bash test/chaos.sh 10` failed 10 out of 10 on
# Linux with `in-flight-effect-not-probed` and passed 6 out of 6 here.
#
# The condition being waited for is a fact in the ledger: an EffectStarted whose
# id has no matching EffectResolved. That is the definition of "in flight", it is
# the same definition the runtime recovers against, and it does not care how fast
# the machine is. Progress is ledger movement — the product's own doctrine,
# applied to the harness that demonstrates it.
LEDGER="$STWIN_REPO/.stwin/events.jsonl"
inflight() {
  [ -f "$LEDGER" ] || return 1
  node -e '
    const fs=require("fs");
    const ev=fs.readFileSync(process.argv[1],"utf8").split("\n").filter(Boolean).map(JSON.parse);
    const started=new Set(), resolved=new Set();
    for (const e of ev) {
      if (e.type==="EffectStarted")  started.add(e.payload.id);
      if (e.type==="EffectResolved") resolved.add(e.payload.id);
    }
    process.exit([...started].some((id)=>!resolved.has(id)) ? 0 : 1);
  ' "$LEDGER" 2>/dev/null
}
for _ in $(seq 1 200); do          # up to 20s, in 100ms steps
  inflight && break
  kill -0 "$DEMO_PARTICIPANT" 2>/dev/null || break   # it exited; stop waiting
  sleep 0.1
done
if ! inflight; then
  # Refuse loudly rather than kill nothing and narrate a probe that cannot
  # happen (R7). A demo that silently shows the wrong thing is worse than one
  # that stops.
  printf '\033[31m  ✗ no effect ever reached in-flight — nothing to kill mid-write\033[0m\n'
  printf '\033[2m    the participant log is at %s\033[0m\n' "$DEMO_LOG"
  kill -9 "$DEMO_PARTICIPANT" 2>/dev/null || true
  exit 1
fi
printf '\033[31m  $ kill -9 %s\033[0m\n' "$DEMO_PARTICIPANT"
kill -9 "$DEMO_PARTICIPANT" 2>/dev/null || true
wait "$DEMO_PARTICIPANT" 2>/dev/null || true
"${STWIN[@]}" status | head -12
pause

hdr "4. recovery — and who finishes it is not our decision"
"${STWIN[@]}" resume
pause

WHO=${WHO:-gpt-5-codex}
printf '\033[1m  → %s\033[0m\n' "$WHO"
"${STWIN[@]}" resume --as "$WHO"
pause

hdr "5. it finishes, and claims it is done"
STWIN_AS="$WHO" STWIN_NO_RECORD=1 node "$HERE/participant.js" work
pause

hdr "6. repair, then a verdict it does not control"
STWIN_AS="$WHO" node "$HERE/participant.js" repair
pause

hdr "7. what happened while you were asleep"
"${STWIN[@]}" report
"${STWIN[@]}" log --effects | tail -6

printf '\n\033[2m  the log is a plain file — read it, tamper with it, watch the chain break:\033[0m\n'
printf '\033[2m  %s/.stwin/events.jsonl\033[0m\n\n' "$STWIN_REPO"
