#!/usr/bin/env bash
# The 7PM command.
#
# One human action — `stwin run` — and then nobody touches the keyboard. The
# supervisor launches a participant, watches it, reconciles what it leaves
# behind when it exits, adjudicates its work against the contract, sends it back
# to repair what failed, and stops only when an independent verifier agrees.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export STWIN_HOME="$(dirname "$HERE")"
export STWIN_REPO="${STWIN_REPO:-$HERE/repo}"
export STWIN_SUPERVISED=1 STWIN_STEP_MS="${STWIN_STEP_MS:-60}"
# An array, not a string: a command string expands by word-splitting, so a
# repository path containing a space (every iCloud, Dropbox and "My Documents"
# layout) handed node a truncated path and the demo died with MODULE_NOT_FOUND.
STWIN=(node "$STWIN_HOME/bin/stwin.js")

bash "$HERE/bootstrap.sh" "$STWIN_REPO" || exit 1
cd "$STWIN_REPO"

printf '\n\033[1m── 19:00 · you declare the mission and leave ─────────────────\033[0m\n\n'
"${STWIN[@]}" start "eliminate deprecated new Buffer() across the codebase"

# ── THE ONE EXEMPTION, AND WHY IT IS THIS NARROW ─────────────────────────────
#
# The participant below is a shell script that ships inside this package. It is
# our own code, it is tracked in git, and it does nothing an isolated OS user
# protects anyone from. Every REAL participant — claude-code, cursor, codex —
# keeps the production default and is unaffected by anything in this file.
#
# MEASURED 2026-08-11 on this machine, minutes after `stwin-agent` (uid 502) was
# provisioned exactly as scripts/provision-participant-user.sh instructs:
#
#     Error: Cannot find module '…/demo/participant.js'
#     ✗ abandon  script exited 1 without recording any work, 2 times running
#
# The file exists and is tracked. `stwin run` inherited auto-detection, launched
# the demo's own participant as uid 502, and uid 502 cannot traverse the
# operator's iCloud home — so provisioning the security feature broke the
# product's own overnight demo, and blamed the participant for it. This script
# declared no isolation posture at all, which is how it came to inherit one.
#
# TWO VARIABLES, BECAUSE PERMISSION IS NOT SELECTION. `ALLOW` only ever
# PERMITTED same-uid; it never asked for it, so auto-detect still chose
# `stwin-agent`. `SAME_UID` is the half that suppresses DETECTION — and only
# detection. With isolation required and no user resolved the launch is still
# refused exactly as it is today, so the worst these two can do to a production
# machine is stop it. They cannot turn a refusal into a launch.
#
# The narrowness is structural, not a promise:
#
#   · a PREFIX on one command, never `export`ed — every other command in this
#     script, `stwin status`, `stwin report`, and `stwin selfcheck` in the
#     operator's shell, still see the machine's real posture and still report it
#   · the subject is `$HERE/participant.js`, derived from where this script
#     itself lives. There is no environment override for it, so the exemption
#     cannot be pointed at arbitrary code
#   · nothing is written to disk and no default changes; the exemption dies with
#     this process
STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 \
  "${STWIN[@]}" run --failover script --script "$HERE/participant.js" --stall-ms 30000
rc=$?

printf '\n\033[1m── 07:00 · what happened while you were asleep ───────────────\033[0m\n'
"${STWIN[@]}" report
"${STWIN[@]}" status | head -8

# Derived from the ledger, never asserted.
#
# This line was `printf '  human inputs consumed overnight: 0'` — a literal, in
# the demo the README points at from a chapter titled "Don't trust a word of
# this". It would have printed 0 on a night that woke you six times. The number
# was already being measured four lines below the `head -8` above, and thrown
# away.
#
# Counted after the mission enters EXECUTING, because `stwin start` is itself a
# human action and the claim is about the night, not the evening.
# `\x1b`, not `\033`: a legacy octal escape is a SyntaxError inside a template
# literal, so the first version of this printed nothing at all — which is what
# replacing a `printf` with a measurement is supposed to risk, and why the
# behavioural half of the guard exists.
node -e '
  const evs = require("fs").readFileSync(process.argv[1], "utf8")
    .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const started = evs.findIndex((e) => e.type === "MissionPhaseChanged" && e.payload?.to === "EXECUTING");
  if (started < 0) { process.stdout.write("\x1b[2m  the mission never began executing\x1b[0m\n\n"); process.exit(0); }
  const n = evs.slice(started + 1).filter((e) => e.actor === "human").length;
  process.stdout.write(`\x1b[2m  human inputs consumed overnight: ${n}\x1b[0m\n\n`);
' "$STWIN_REPO/.stwin/events.jsonl"
exit $rc
