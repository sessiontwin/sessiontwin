#!/bin/bash
# ready-check — the bar this repository has to clear, as a command.
#
# "Perfect" and "no bugs" are not conditions a runtime can evaluate. This
# product refuses a contract like that at the door, and a bar written for it has
# to hold itself to the same rule: every condition below is something a process
# can decide, and every one of them has been watched to fail.
#
# It is not the suite. `npm test` says the code does what its tests say. This
# says the PRODUCT is in a state a stranger could pick up: the accepted state is
# the tree, the documented numbers are the measured ones, a repository cannot be
# bricked, a refusal cannot be a dead end, and an install into a repo that has
# never seen this tool does what the README claims.
#
# Every check captures its own exit code directly — never through a pipe, which
# reports the last stage and not the command (`${PIPESTATUS[0]}` is empty under
# zsh, and a verification script using it once captured no exit codes at all
# while printing output that read as success).
#
# WHAT THIS BAR DELIBERATELY DOES NOT INCLUDE, and why:
#   · performance. No latency or memory threshold. Nothing here is measured
#     against a clock the product controls, and a threshold nobody derived is a
#     number that gets raised when it fails.
#   · other machines. Node versions, Linux, Windows. CI owns the 18-cell matrix;
#     this command runs on one machine and must not pretend otherwise.
#   · the 200-run chaos bar. It is the stated bar before a live stage and it is
#     an hour long. Keeping it out of a gate that has to be runnable is a
#     deliberate cost, and it is why `chaos-nightly` exists.
#   · "no bypasses exist". Not evaluable. Two adversarial reviews found sixteen
#     in one day's work; a condition asserting there are none would be the most
#     confident false statement in the repository.
#   · anything about users, adoption or revenue. Real, and not this command's
#     business — a green bar here says the product works, never that it matters.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FOLDER="$(cd "$ROOT/.." && pwd)"
WORK="$(mktemp -d)"
FAILED=0
CHECKS=0
UNEXERCISED=0

pass() { CHECKS=$((CHECKS + 1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
fail() { CHECKS=$((CHECKS + 1)); FAILED=$((FAILED + 1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }
note() { printf '    \033[2m%s\033[0m\n' "$1"; }
head2() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# A CONDITION THIS MACHINE CANNOT EXERCISE IS NOT A CONDITION THAT HELD.
#
# `note` prints dim text and touches no counter, which is right for a detail
# hung off a fail. It was also being used for something else: R10 announces
# "from a path containing a space", and on a checkout without one it printed
#
#     this checkout has no space in its path — the historic failure cannot
#     be exercised here
#
# in grey, incremented nothing, and the run went on to print READY. Every
# condition in this file is claimed to have "been watched to fail"; that one
# had not been watched at all, and the verdict said the bar was clear.
#
# `skip` is not `fail`: the condition did not fail, and turning it into a red
# would make this bar permanently red on every checkout whose path has no space
# — a gate nobody can ever make green is a gate everybody learns to skip. It is
# counted, named in the verdict, and it costs exit 2 ("this machine could not
# certify"), which is neither READY nor NOT READY because neither was measured.
skip() { CHECKS=$((CHECKS + 1)); UNEXERCISED=$((UNEXERCISED + 1)); printf '  \033[33m?\033[0m %s\n' "$1"; }

# ── R0 — the machine is quiet, or nothing below means anything ───────────────
head2 "R0  a verdict requires a quiet machine"
LANES="$(ps ax -o command | grep -E 'stwin\.js run|claude -p # MISSION' | grep -v grep | wc -l | tr -d ' ')"
if [ "$LANES" = "0" ]; then pass "no other write lane is running"
else fail "another write lane is live ($LANES) — every verdict below would be meaningless"
     note "rule 12: one write lane per branch, proven before writing"; fi

# ── R1 — the accepted state is the tree, and it is green ─────────────────────
head2 "R1  a clean clone of the accepted state passes"
bash "$FOLDER/accept.sh" > "$WORK/accept.log" 2>&1; RC=$?
ACC_TESTS="$(grep -o 'ACCEPT: PASS — [0-9]* tests' "$WORK/accept.log" | grep -oE '[0-9]+' | head -1)"
if [ "$RC" -eq 0 ]; then pass "accept.sh — ${ACC_TESTS:-?} tests, 0 failed, on a clone assembled from the carry set"
else fail "accept.sh exited $RC"; note "$(tail -3 "$WORK/accept.log" | tr '\n' ' ')"; fi

# ── R2 — the suite is the same twice ─────────────────────────────────────────
head2 "R2  the same tree gives the same answer twice"
( cd "$ROOT" && npm test ) > "$WORK/t1.log" 2>&1; R1=$?
( cd "$ROOT" && npm test ) > "$WORK/t2.log" 2>&1; R2=$?
N1="$(grep -m1 '^# tests ' "$WORK/t1.log" | awk '{print $3}')"
N2="$(grep -m1 '^# tests ' "$WORK/t2.log" | awk '{print $3}')"
F1="$(grep -m1 '^# fail ' "$WORK/t1.log" | awk '{print $3}')"
F2="$(grep -m1 '^# fail ' "$WORK/t2.log" | awk '{print $3}')"
if [ -z "${N1:-}" ] || [ -z "${N2:-}" ]; then
  fail "HARNESS FAILURE — a run produced no TAP summary; there is no verdict to report"
elif [ "$R1" -eq 0 ] && [ "$R2" -eq 0 ] && [ "$N1" = "$N2" ] && [ "$F1" = "0" ] && [ "$F2" = "0" ]; then
  pass "two runs: $N1 tests, 0 failed, identical counts"
else
  fail "runs disagree or failed — run1 exit $R1 ($N1 tests, $F1 fail) · run2 exit $R2 ($N2 tests, $F2 fail)"
  grep -m3 "^\s*not ok" "$WORK/t1.log" "$WORK/t2.log" 2>/dev/null | while read -r l; do note "$l"; done
fi

# ── R3 — the documented numbers are the measured ones ────────────────────────
head2 "R3  every number a reader can check is the one that was measured"
MEASURED="$N1"
DOCFAIL=0
for f in "$ROOT/README.md" "$FOLDER/PRODUCT.md" "$FOLDER/STRATEGY.md"; do
  [ -f "$f" ] || { fail "missing $f"; DOCFAIL=1; continue; }
  # Strike-through spans are dated corrections, not live claims.
  CLAIMS="$(perl -0pe 's/~~.*?~~//gs; s/[*_`]//g' "$f" \
            | grep -oE '\b[0-9]{3,4}(/[0-9]{3,4})?[ -]tests?\b' | grep -oE '^[0-9]{3,4}' | sort -u)"
  for c in $CLAIMS; do
    [ "$c" = "$MEASURED" ] || { fail "$(basename "$f") claims $c tests; the suite measures $MEASURED"; DOCFAIL=1; }
  done
done
KINDS="$( (cd "$ROOT" && node --input-type=module -e 'import {kinds} from "./src/adapters.js"; console.log(kinds().length)') 2>/dev/null )"
DOCKINDS="$(grep -oE '\b[0-9]{1,3} effect kinds\b' "$ROOT/README.md" | grep -oE '^[0-9]+' | sort -u)"
for c in $DOCKINDS; do
  [ "$c" = "$KINDS" ] || { fail "README claims $c effect kinds; src/adapters.js has $KINDS"; DOCFAIL=1; }
done
[ "$DOCFAIL" -eq 0 ] && pass "test counts and effect kinds agree with the code in README, PRODUCT.md, STRATEGY.md"

# ── R4 — every command the help text promises exists ─────────────────────────
head2 "R4  the help text is a promise the binary keeps"
HELPFAIL=0
HELP="$( (cd "$ROOT" && node bin/stwin.js --help) 2>&1 | sed 's/\x1b\[[0-9;]*m//g' )"
for c in init start run status resume verify complete repair preauth decisions decide twin cost hooks log brief; do
  echo "$HELP" | grep -qE "^\s+$c( |$)" || { fail "--help does not list \`$c\`"; HELPFAIL=1; }
done
[ "$HELPFAIL" -eq 0 ] && pass "every documented command appears in --help"

# ── R5 — a repository cannot be bricked ──────────────────────────────────────
head2 "R5  no state of a repository locks an agent out of it"
BRICK="$WORK/brick"; mkdir -p "$BRICK"; cd "$BRICK" || exit 1
git init -q .; git config user.email r@r.dev; git config user.name r
echo x > f.txt
printf '{"version":1,"constraints":[],"invariants":[],"outcomes":[{"id":"ok","run":"test -f done.txt"}],"independence":"required","maxRepairs":3}' > contract.json
printf '{"defaults":{"unclassified":"REQUIRE_APPROVAL"},"rules":[]}' > stwin.policy.json
git add -A; git commit -qm init
STW="$ROOT/bin/stwin.js"
BRICKFAIL=0
# (a) a refused start leaves nothing behind
node "$STW" start "make done.txt" --budget-usd abc > /dev/null 2>&1
[ -d "$BRICK/.stwin" ] && { fail "a refused start left a mission behind — the repository is bricked (14-a)"; BRICKFAIL=1; }
# (b) an empty ledger is not a mission
node "$STW" start "make done.txt" > /dev/null 2>&1
: > "$BRICK/.stwin/events.jsonl"
node "$STW" status > "$WORK/brick-status.txt" 2>&1
[ $? -eq 0 ] && { fail "an empty ledger reports a mission that was never created (B1a)"; BRICKFAIL=1; }
grep -q "stwin start" "$WORK/brick-status.txt" || { fail "…and does not say how to get out"; BRICKFAIL=1; }
# (c) the hook does not refuse every tool call in that state
printf '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"},"cwd":"%s"}' "$BRICK" \
  | STWIN_BIN="$STW" STWIN_REPO="$BRICK" node "$ROOT/hooks/pre-tool.mjs" > /dev/null 2>&1
[ $? -eq 2 ] && { fail "the hook refuses every tool call in a repo with no mission (B1)"; BRICKFAIL=1; }
[ "$BRICKFAIL" -eq 0 ] && pass "refused start, empty ledger and the hook all leave the repository usable"
cd "$ROOT" || exit 1

# ── R6 — a refusal is never a dead end ───────────────────────────────────────
head2 "R6  every refusal names the command that resolves it"
( cd "$ROOT" && node --test test/attack/a-refusal-names-the-way-out.test.js ) > "$WORK/wayout.log" 2>&1; RC=$?
WF="$(grep -m1 '^# fail ' "$WORK/wayout.log" | awk '{print $3}')"
if [ "$RC" -eq 0 ] && [ "${WF:-1}" = "0" ]; then pass "the refusal corpus: every message names an action or declares itself final"
else fail "a refusal is a dead end"; grep -m3 "^\s*not ok" "$WORK/wayout.log" | while read -r l; do note "$l"; done; fi

# ── R7 — a stranger's first five minutes ─────────────────────────────────────
head2 "R7  a repository that has never seen this tool"
FRESH="$WORK/fresh"; mkdir -p "$FRESH"; cd "$FRESH" || exit 1
git init -q .; git config user.email s@s.dev; git config user.name s
mkdir -p tests
cat > calc.py <<'PY'
def rate(kind):
    return 0.20
PY
cat > tests/test_calc.py <<'PY'
import unittest
from calc import rate
class T(unittest.TestCase):
    def test_v2(self):
        self.assertEqual(rate("v2"), 0.25)
PY
git add -A; git commit -qm init
FRESHFAIL=0
node "$STW" init > "$WORK/fresh-init.log" 2>&1 || { fail "stwin init failed in a fresh repo"; FRESHFAIL=1; }
[ -f "$FRESH/contract.json" ] || { fail "init wrote no contract.json"; FRESHFAIL=1; }
[ -f "$FRESH/stwin.policy.json" ] || { fail "init wrote no stwin.policy.json"; FRESHFAIL=1; }
node "$STW" hooks install --claude > "$WORK/fresh-hooks.log" 2>&1 || { fail "hooks install failed in a fresh repo"; FRESHFAIL=1; }
[ -f "$FRESH/.claude/settings.json" ] || { fail "hooks install wrote no routing"; FRESHFAIL=1; }
[ -f "$FRESH/.stwin/hooks/pre-tool.mjs" ] || { fail "hooks install wrote no scripts"; FRESHFAIL=1; }
node -e 'const c=require("'"$FRESH"'/.stwin/hooks/config.json");process.exit(c.repo?0:1)' 2>/dev/null \
  || { fail "the install does not record which repository it governs"; FRESHFAIL=1; }
node "$STW" start "make rate() return 0.25 for v2" > "$WORK/fresh-start.log" 2>&1 || { fail "stwin start failed in a fresh repo"; FRESHFAIL=1; }
node "$STW" status 2>&1 | grep -q EXECUTING || { fail "a started mission is not EXECUTING"; FRESHFAIL=1; }
[ "$FRESHFAIL" -eq 0 ] && pass "init → hooks install → start → EXECUTING, with no author knowledge"
# …and an install where it cannot work is refused
NOGIT="$WORK/nogit"; mkdir -p "$NOGIT"; cd "$NOGIT" || exit 1
node "$STW" hooks install --claude > "$WORK/nogit.log" 2>&1
if [ $? -eq 0 ]; then fail "hooks install accepted a directory that is not a git repository"
else pass "an install into a non-repository is refused, and nothing is written"; fi
cd "$ROOT" || exit 1

# ── R8 — the suite has no dark corners ───────────────────────────────────────
head2 "R8  nothing in the suite is switched off"
# Scan the TEST FILES, not the directory. The first version grepped `$ROOT/test`
# and found its own two grep patterns in this script — a gate that fires on
# itself, which is the fastest way to teach a reader to ignore it. Caught on the
# first run of this file, which is the point of running it.
TESTFILES="$(ls "$ROOT"/test/*.test.js "$ROOT"/test/attack/*.test.js 2>/dev/null)"
SKIPS="$(grep -n '\.skip(\|{ skip:\|todo: true\|\.todo(' $TESTFILES 2>/dev/null | wc -l | tr -d ' ')"
VACUOUS="$(grep -n 'assert\.ok(true)\|assert(true)' $TESTFILES 2>/dev/null | wc -l | tr -d ' ')"
UNRUN=0
for f in "$ROOT"/test/*.test.js "$ROOT"/test/attack/*.test.js; do
  [ -e "$f" ] || continue
  grep -q "test(" "$f" || { fail "$(basename "$f") contains no tests"; UNRUN=1; }
done
if [ "$SKIPS" = "0" ] && [ "$VACUOUS" = "0" ] && [ "$UNRUN" -eq 0 ]; then
  pass "no skipped tests, no todo tests, no vacuous assertions"
else fail "the suite has $SKIPS skip/todo and $VACUOUS vacuous assertion(s)"; fi

# ── R9 — the product gate, as an operator runs it ────────────────────────────
head2 "R9  the product does what the README says, end to end"
( cd "$ROOT" && bash test/product-check.sh ) > "$WORK/pc.log" 2>&1; RC=$?
PCLINE="$(sed 's/\x1b\[[0-9;]*m//g' "$WORK/pc.log" | grep -aE 'passed ·' | tail -1)"
if [ "$RC" -eq 0 ]; then pass "product-check — ${PCLINE:-ok}"
else fail "product-check exited $RC — ${PCLINE:-no summary}"
     sed 's/\x1b\[[0-9;]*m//g' "$WORK/pc.log" | grep -aE '^  ✗ P' | while read -r l; do note "$l"; done; fi

# ── R10 — the product's own falsification commands ───────────────────────────
#
# Added after this file already passed twice. CLAUDE.md's "before you claim
# something works" list names these explicitly — "the night run and the demo
# pass FROM A PATH CONTAINING A SPACE (they are the product's own falsification
# commands, and they were broken by an unquoted variable for the entire life of
# the project until someone moved the folder)" — and the bar did not have them.
#
# A bar that omits a condition its own repository writes down is a convenient
# bar. This one is stricter than the version that passed, which is the only
# direction a bar is allowed to move once it is green.
#
# The path is not arranged: this repository lives under "app ai", so
# every run here is already the case that used to break.
head2 "R10 the product's own falsification commands, from a path containing a space"
case "$ROOT" in
  *\ *) : ;;
  *) skip "R10's stated condition is NOT exercised here: this checkout's path ($ROOT) contains no space, so the unquoted-variable failure this condition exists for cannot occur in this run"
     note "the commands below still run; what is unproven is that they survive a path with a space" ;;
esac
DEMOFAIL=0
( cd "$ROOT" && npm run demo ) > "$WORK/demo.log" 2>&1 || { fail "npm run demo exited nonzero"; DEMOFAIL=1; }
grep -q "COMPLETE · VERIFIED" "$WORK/demo.log" || { fail "the demo never reached a verified state"; DEMOFAIL=1; }
( cd "$ROOT" && npm run night ) > "$WORK/night.log" 2>&1 || { fail "npm run night exited nonzero"; DEMOFAIL=1; }
grep -q "COMPLETE · VERIFIED" "$WORK/night.log" || { fail "the night did not end verified"; DEMOFAIL=1; }
( cd "$ROOT" && npm run twin ) > "$WORK/twin.log" 2>&1 || { fail "npm run twin exited nonzero"; DEMOFAIL=1; }
# The exit code alone certified nothing until 2026-10-01: twin.sh discarded every
# stwin status and exited 0 with the Twin planted to never approve, and with a
# runtime that failed every call. It now grades its claim from the ledger; the
# line below holds this leg to the same shape as the other two — the verdict the
# script prints, not merely the absence of a nonzero code.
grep -q "VERIFIED · 9 human approvals on the ledger" "$WORK/twin.log" || { fail "the twin never verified that it answered night 10 itself"; DEMOFAIL=1; }
[ "$DEMOFAIL" -eq 0 ] && pass "demo, night and twin all reach a verified end from $(basename "$ROOT")"

# ── verdict ──────────────────────────────────────────────────────────────────
#
# Three states, not two. `READY` used to be printed whenever FAILED was 0, and
# FAILED is 0 in two very different situations: every condition was measured and
# held, and no condition was measured at all. With CHECKS at 0 the old line read
#
#     READY: 0/0 conditions hold
#
# which is a green verdict about an empty measurement — the shape this whole
# file exists to refuse one level down. A bar that can be cleared by not running
# is not a bar.
printf '\n'
if [ "$CHECKS" -eq 0 ]; then
  printf '\033[31mNO VERDICT: not one condition was evaluated\033[0m\n'
  printf '  This run measured nothing, so it is neither READY nor NOT READY.\n'
  printf '\033[2mevidence: %s\033[0m\n' "$WORK"
  exit 2
fi
if [ "$FAILED" -eq 0 ] && [ "$UNEXERCISED" -eq 0 ]; then
  printf '\033[32mREADY: %d/%d conditions hold\033[0m\n' "$CHECKS" "$CHECKS"
  printf '\033[2mevidence: %s\033[0m\n' "$WORK"
  exit 0
fi
if [ "$FAILED" -eq 0 ]; then
  # Nothing failed and something was never asked. Saying READY here would spend
  # the unexercised condition as a held one — the '?' lines above are exactly
  # the conditions this machine is not entitled to certify.
  printf '\033[33mNOT CERTIFIED HERE: %d of %d conditions hold; %d could NOT be exercised on this machine\033[0m\n' \
    "$((CHECKS - UNEXERCISED))" "$CHECKS" "$UNEXERCISED"
  printf '  Each '\''?'\'' line above says what stopped it. Those conditions did not fail —\n'
  printf '  they were never asked, and a bar cannot be cleared by a question nobody put.\n'
  printf '\033[2mevidence: %s\033[0m\n' "$WORK"
  exit 2
fi
printf '\033[31mNOT READY: %d of %d conditions failed\033[0m\n' "$FAILED" "$CHECKS"
if [ "$UNEXERCISED" -ne 0 ]; then
  printf '  and %d further condition(s) could not be exercised here — the '\''?'\'' lines above.\n' "$UNEXERCISED"
fi
printf '\033[2mevidence: %s\033[0m\n' "$WORK"
exit 1
