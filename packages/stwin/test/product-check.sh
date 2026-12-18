#!/usr/bin/env bash
# product-check — the five conditions that decide whether this is a product.
#
#   npm run product-check
#
# Exits 0 only when P1..P5 all hold. Written before any of them passed, and the
# first run failed all five; that order is deliberate (R13 — a gate you have not
# watched refuse is not a gate).
#
# Instrument rules from CLAUDE.md are load-bearing here:
#   · exit codes are captured as `cmd > out 2>&1; rc=$?` — never through a pipe,
#     because ${PIPESTATUS[0]} is empty under zsh and reads as success.
#   · every temp directory is created by this script and removed by this script
#     (R8 — delete only what you created).
#
# Usage:
#   bash test/product-check.sh            # all five
#   bash test/product-check.sh P3         # one condition
#   KEEP=1 bash test/product-check.sh     # leave scratch dirs for inspection

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Suite-outcome vocabulary: green / red / unfinished. The third one had to exist
# — see the file for the run that made it necessary.
# shellcheck source=test/lib/suite-outcome.sh
source "$ROOT/test/lib/suite-outcome.sh"
cd "$ROOT" || exit 2

ONLY="${1:-}"
PASS=0; FAIL=0
declare -a RESULTS=()

# The build that still has the defects, pinned by SHA so it survives main moving.
BAD_BUILD_SHA="9e1ff41"

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/stwin-product-check.XXXXXX")"
# TRAVERSE-ONLY, so an isolated participant can reach the mission repository.
#
# `mktemp -d` always creates 0700, whatever TMPDIR is. P3 launches a participant,
# and when participant isolation is provisioned that participant is a DIFFERENT
# uid — which cannot traverse a 0700 directory owned by the operator. So P3 could
# not pass on an isolated machine in any temp location, and the way it failed
# named the wrong thing entirely: `existsSync(STWIN_BRIEF)` answered false, and
# the run reported "no brief", pointing at the runtime's brief-writing rather
# than at a permission boundary. (Measured 2026-08-21: the brief was present,
# 2507 bytes, written before the launch. `src/participant.js` now probes the
# brief too, so the ABANDONED reason names the uid and the path.)
#
# `0711` is execute-without-read: uid 502 may WALK THROUGH this directory to the
# repository it was given, and still may not LIST what else is in here. That is
# exactly the grant the runtime's own refusal asks for — "grant uid N traverse
# +read on that path" — and it is why this is not a weakening of the gate. P3
# still requires COMPLETE, a PASS verdict, MissionCompleted, and verifier ≠
# executor from the ledger. Nothing about what is asserted changed; the
# participant is merely able to reach the repository it is being tested on.
chmod 0711 "$SCRATCH"
cleanup() { [ "${KEEP:-0}" = "1" ] || rm -rf "$SCRATCH"; }
trap cleanup EXIT

say()  { printf '%s\n' "$*"; }
head_() { printf '\n\033[1m── %s ─────────────────────────────────────\033[0m\n' "$*"; }
ok()   { PASS=$((PASS+1)); RESULTS+=("PASS  $1"); printf '  \033[32m✓ %s\033[0m — %s\n' "$1" "$2"; }
no()   { FAIL=$((FAIL+1)); RESULTS+=("FAIL  $1  — $2"); printf '  \033[31m✗ %s\033[0m — %s\n' "$1" "$2"; }
# `want` decides whether a criterion is graded, so it is also the only place
# that knows whether ANY criterion was. It counts, because the verdict at the
# bottom of this file could not previously tell "five criteria passed" from
# "no criterion ran" — both printed a zero failure count and exited 0. See the
# refusal at the verdict for the reproduction.
SELECTED=0
want() {
  if [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; then SELECTED=$((SELECTED+1)); return 0; fi
  return 1
}

# ─────────────────────────────────────────────────────────────────────────────
# P1 — Acquirable. A stranger with only the README can obtain the code.
# ─────────────────────────────────────────────────────────────────────────────
p1() {
  head_ "P1  acquirable — a stranger with only the README can get the code"

  npm view stwin version > "$SCRATCH/npmview.txt" 2>&1; local rc=$?
  if [ $rc -eq 0 ]; then
    ok P1 "npm view stwin resolves: $(cat "$SCRATCH/npmview.txt")"; return
  fi
  say "  npm view stwin → exit $rc (not published); falling back to the README's clone line"

  # The clone URL must be in the README, and must be the first command a reader meets.
  local url
  url="$(grep -oE 'git clone [^ ]+' README.md | head -1 | awk '{print $3}')"
  if [ -z "$url" ]; then
    no P1 "README contains no 'git clone <url>' line"; return
  fi

  local first_cmd
  first_cmd="$(grep -oE '^(git clone|cd |npm |node |stwin )[^ ]*' README.md | head -1)"
  if [ "${first_cmd%% *}" != "git" ]; then
    no P1 "the README's first command is '$first_cmd', not a git clone"; return
  fi

  # Run it, from an empty directory, exactly as written.
  local dst="$SCRATCH/p1-clone"
  mkdir -p "$dst" && cd "$dst" || { no P1 "could not make an empty dir"; return; }
  git clone "$url" acquired > "$SCRATCH/p1.txt" 2>&1; rc=$?
  cd "$ROOT" || return
  if [ $rc -ne 0 ]; then
    no P1 "git clone $url failed (exit $rc): $(tail -1 "$SCRATCH/p1.txt")"; return
  fi
  if [ ! -f "$dst/acquired/bin/stwin.js" ]; then
    no P1 "clone succeeded but bin/stwin.js is absent"; return
  fi
  say "  git clone $url → works for THIS machine"

  # …but this machine has credentials. P1 is about a STRANGER. Ask the way a
  # stranger's git would: unauthenticated, no keychain, no token. A private
  # repository clones perfectly for its owner and 404s for everyone else, which
  # is precisely the gate that "it worked when I tried it" cannot see.
  # A definitive "no" and a transient "not right now" are different answers, and
  # a gate that conflates them fails on somebody else's uptime. This reported
  #
  #   ✗ P1 — ... returns HTTP 502 unauthenticated — a stranger cannot obtain this
  #
  # about a repository that was public and reachable both a minute before and a
  # minute after. 502 is GitHub having a moment; 404 is the repository being
  # private. Only the second is P1 failing. A gate people learn to ignore because
  # it cries wolf is worse than no gate (R13 from the other direction).
  local code=""
  local attempt
  for attempt in 1 2 3; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 \
            -H 'Authorization:' "${url%.git}" 2>/dev/null)"
    case "$code" in
      200)           break ;;                        # reachable
      000|5*)        say "  unauthenticated probe → HTTP ${code:-000} (transient), retry $attempt/3"
                     sleep $(( attempt * 3 )) ;;     # GitHub, not the repository
      *)             break ;;                        # 404/403 — a real answer
    esac
  done
  if [ "$code" != "200" ]; then
    case "$code" in
      000|5*) no P1 "could not reach ${url%.git} to check public visibility — HTTP ${code:-000} after 3 attempts. This is a transport failure, not a verdict on the repository; re-run." ;;
      *)      no P1 "the clone URL works for you but returns HTTP $code unauthenticated — a stranger cannot obtain this. Fix: make the repository public (gh repo edit --visibility public), or publish to npm." ;;
    esac
    return
  fi
  ok P1 "git clone $url works from an empty directory, and is reachable unauthenticated (HTTP 200)"
}

# ─────────────────────────────────────────────────────────────────────────────
# P2 — The default branch is the reviewed code.
# ─────────────────────────────────────────────────────────────────────────────
p2() {
  head_ "P2  the default branch is the reviewed code"

  git remote get-url origin > /dev/null 2>&1; local rc=$?
  if [ $rc -ne 0 ]; then no P2 "no 'origin' remote exists — there is no default branch to check"; return; fi

  # A configured remote is not a reachable one, and `origin/main` is a LOCAL
  # cached ref that survives the remote being deleted. This check passed for a
  # deleted repository — `git show origin/main:…` happily read the stale ref and
  # reported the default branch was fine when there was no default branch at
  # all. That is the R13 shape exactly: a gate that silently passes licenses the
  # claim. Ask the network, and re-fetch, before believing any origin/* ref.
  git ls-remote --exit-code origin HEAD > "$SCRATCH/lsremote.txt" 2>&1; rc=$?
  if [ $rc -ne 0 ]; then
    no P2 "origin is configured but unreachable — $(tail -1 "$SCRATCH/lsremote.txt" | cut -c1-90). origin/main here is a stale local ref, not a default branch."
    return
  fi
  git fetch -q --prune origin > /dev/null 2>&1

  git show origin/main:bin/stwin.js > "$SCRATCH/main-cli.js" 2>/dev/null; rc=$?
  if [ $rc -ne 0 ]; then no P2 "origin/main has no bin/stwin.js"; return; fi
  git show origin/main:README.md > "$SCRATCH/main-readme.md" 2>/dev/null

  local miss=""
  grep -q 'contractSatisfiedAlready' "$SCRATCH/main-cli.js" || miss="$miss contractSatisfiedAlready"
  grep -q 'validateBundle'           "$SCRATCH/main-cli.js" || miss="$miss validateBundle"
  grep -q '^## Limits$'              "$SCRATCH/main-readme.md" 2>/dev/null || miss="$miss README:limits"

  if [ -n "$miss" ]; then no P2 "origin/main is missing:$miss"; return; fi
  ok P2 "origin/main has both guards and the disclosures ($(git rev-parse --short origin/main))"
}

# ─────────────────────────────────────────────────────────────────────────────
# P3 — The documented path completes on a fresh repo, doing real work.
#
# No fixture, no demo repo. The repo is built here, the contract comes from
# `stwin init` (not hand-written), and the contract is verified BY HAND — by
# running its own command and capturing the exit code — before and after.
# ─────────────────────────────────────────────────────────────────────────────
p3() {
  head_ "P3  the documented path completes on a fresh repo, doing real work"

  local repo="$SCRATCH/p3-repo"
  rm -rf "$repo"; mkdir -p "$repo/tests" || { no P3 "mkdir failed"; return; }

  # A small, ordinary Python project with one genuinely failing test.
  # Nothing here is special-cased by stwin: init infers the command from the layout.
  cat > "$repo/calc.py" <<'PY'
def rate(kind):
    """Tax rate by scheme. v2 is not implemented yet."""
    return 0.20
PY
  cat > "$repo/tests/test_calc.py" <<'PY'
import unittest
from calc import rate

class TestRate(unittest.TestCase):
    def test_v1(self):
        self.assertEqual(rate("v1"), 0.20)

    def test_v2(self):
        self.assertEqual(rate("v2"), 0.25)
PY
  : > "$repo/tests/__init__.py"
  # Identity is passed per-command, not assumed from global config. A CI runner
  # has none, so a bare `git commit` dies with "empty ident name" — this gate
  # passed on the author's machine and failed on every runner, which is the same
  # environment-dependence it exists to catch.
  ( cd "$repo" && git init -q && git add -A \
      && git -c user.email=check@stwin -c user.name=product-check -c commit.gpgsign=false \
             commit -qm "initial" ) || { no P3 "git init/commit failed"; return; }

  local STWIN="$ROOT/bin/stwin.js"

  # ── BY HAND, BEFORE: the contract's own command, run directly ──────────────
  ( cd "$repo" && python3 -m unittest discover -s tests -t . -q ) > "$SCRATCH/p3-before.txt" 2>&1
  local before=$?
  say "  by hand, before: contract command exits $before  (must be non-zero)"
  if [ $before -eq 0 ]; then no P3 "the contract was already true before the run — vacuous"; return; fi

  local head_before; head_before="$( cd "$repo" && git rev-parse HEAD )"

  # ── the documented path ───────────────────────────────────────────────────
  ( cd "$repo" && node "$STWIN" init ) > "$SCRATCH/p3-init.txt" 2>&1; local rc=$?
  say "  stwin init      → exit $rc"
  if [ $rc -ne 0 ]; then no P3 "stwin init failed: $(tail -2 "$SCRATCH/p3-init.txt")"; return; fi
  if [ ! -f "$repo/contract.json" ]; then no P3 "init wrote no contract.json"; return; fi

  ( cd "$repo" && node "$STWIN" start "make rate() return 0.25 for the v2 scheme" ) > "$SCRATCH/p3-start.txt" 2>&1; rc=$?
  say "  stwin start     → exit $rc"
  if [ $rc -ne 0 ]; then no P3 "stwin start refused: $(grep -m1 '✗' "$SCRATCH/p3-start.txt" | tr -d '\033')"; return; fi

  # The participant. `test/helpers/worker.js` prefers a live model and falls
  # back to applying a supplied patch as a governed effect. In this environment
  # it falls back, because `claude -p` answers 401 OAuth access token has been
  # revoked — so what follows exercises the RUNTIME end to end, not a model's
  # autonomy. That distinction is printed on every run so a green P3 cannot be
  # read as more than it is.
  if claude -p "reply with exactly: PONG" --max-turns 1 > "$SCRATCH/p3-model.txt" 2>&1; then
    # `say` is printf '%s\n' — it does NOT interpret escapes, unlike ok()/no()
    # which carry them in the FORMAT string. This line printed the bytes
    # \033[32m literally, mangling the one line that tells a reader whether P3
    # was graded by a live model or by a stand-in.
    printf '  participant     : \033[32mLIVE MODEL\033[0m (claude -p answered)\n'
  else
    # Report the CAUSE, not line one. `claude -p` emits a stdin warning first
    # when stdin is not a TTY, so `head -1` showed "no stdin data received in
    # 3s" where the actual reason was a revoked credential — a gate naming the
    # wrong observable is the same defect as a gate that does not fail (R4).
    local why
    why="$(grep -m1 -E 'API Error|Failed to authenticate|error|not found' "$SCRATCH/p3-model.txt" \
           | sed 's/^[[:space:]]*//' | cut -c1-72)"
    say "  participant     : script stand-in — no live model: ${why:-$(tail -1 "$SCRATCH/p3-model.txt" | cut -c1-72)}"
  fi

  # The patch is supplied by this harness, not baked into the participant, so
  # the participant carries no knowledge of this repository.
  local edit='{"file":"calc.py","message":"implement the v2 rate","content":"def rate(kind):\n    \"\"\"Tax rate by scheme.\"\"\"\n    return 0.25 if kind == \"v2\" else 0.20\n"}'
  # Install the hooks BEFORE the run, not from inside the participant.
  #
  # `worker.js` delegates to a live model, so `governed()` now refuses to launch
  # it into a repo with no hooks — it reads the wrapper's file and sees the
  # `claude` invocation (the O1 fix). That refusal is correct: the repo really
  # was ungoverned, which is how this gate handed a live model an ungoverned
  # workspace in the first place.
  #
  # The honest fix is for the MISSION REPO to be governed before anything
  # launches, rather than for the participant to govern itself on the way in.
  # `worker.js` still installs them as a backstop, and that install is now a
  # no-op here — which is the right relationship between a gate and a safety net.
  ( cd "$repo" && node "$STWIN" hooks install --claude ) > "$SCRATCH/p3-hooks.txt" 2>&1 \
    || { no P3 "could not install hooks in the mission repo — see $SCRATCH/p3-hooks.txt"; return; }

  # `--max-wait-ms`: this gate has no human in it.
  #
  # A queued decision waits `maxWaitMs` (default one hour) for someone to answer.
  # In an automated gate nobody ever will, so the default turns P3 into an
  # hour-long check that ends the same way a fifteen-second one would. Observed
  # 2026-08-02: the mission governed the agent correctly, the agent committed the
  # fix (`c46ee47`), and the run then sat at `await-decision — 4 open; waiting up
  # to 3600s`.
  #
  # This bounds the wait; it does not weaken what P3 asserts. The gate still
  # requires COMPLETE, a PASS verdict, MissionCompleted, and verifier≠executor
  # from the ledger below. Declaring how long it will wait is the same thing it
  # already does with `--budget-wall`.
  # P3 DECLARES ITS ISOLATION POSTURE, for the same reason `demo/unattended.sh`
  # does and by the same mechanism (see
  # test/attack/the-demo-declares-its-own-isolation-posture.test.js).
  #
  # Declaring nothing meant inheriting auto-detection, and P3 then meant three
  # different things on three machines — measured 2026-08-21, all on this one:
  #
  #   no `stwin-agent` provisioned  · every participant REFUSED
  #                                   ("participant isolation required: provision
  #                                    OS user 'stwin-agent'") — so P3 could never
  #                                   pass on a stranger's machine
  #   `stwin-agent` provisioned     · launches, then EACCES on the ledger HMAC key
  #                                   in the operator's 0700 home → ABANDONED
  #   same-uid                      · PASS
  #
  # A gate whose verdict depends on which of those the machine happens to be is
  # not measuring the runtime, and its red says nothing a reader can act on. P3
  # asks one question — does the documented path complete and does the ledger
  # support the verdict — so it pins the one posture in which a participant can
  # currently do governed work at all, and PRINTS it, so a green P3 can never be
  # read as "isolation works". It does not.
  #
  # The narrowness is the demo's, unchanged: a PREFIX on this one command, never
  # exported, aimed at the bundled worker at a path derived from $ROOT. With
  # isolation required and no user resolved the launch is still refused, so these
  # two variables cannot turn a refusal into a launch — only stop one.
  #
  # The isolation gap itself is BACKLOG.md § needs-operator, with its reproduction.
  say "  isolation       : same-uid (declared) — P3 proves the runtime path, NOT isolation"
  ( cd "$repo" && STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1 \
    STWIN_WORKER_EDIT="$edit" node "$STWIN" run --failover script --script "$ROOT/test/helpers/worker.js" --max-wait-ms 15000 ) > "$SCRATCH/p3-run.txt" 2>&1; rc=$?
  say "  stwin run       → exit $rc"

  # The scratch directory is gone with the runner: say what the run said.
  grep -q 'COMPLETE' "$SCRATCH/p3-run.txt" || { say "  ── last 40 lines of p3-run.txt ──"; tail -40 "$SCRATCH/p3-run.txt" | sed 's/^/  | /'; no P3 "run did not reach COMPLETE (exit $rc) — see $SCRATCH/p3-run.txt"; return; }

  # Assert on the LEDGER, not on what the terminal printed. Display text is the
  # weakest available observable — `stwin log` once printed CHAIN BROKEN and
  # exited 0, and a check that reads a banner cannot tell a verdict from a
  # sentence about a verdict (R5). These are the durable facts:
  #   · a VerificationVerdict of PASS
  #   · MissionCompleted
  #   · the transition into COMPLETED carried its guards, and verifier≠executor
  local led="$repo/.stwin/events.jsonl"
  [ -f "$led" ] || { no P3 "no ledger at $led"; return; }
  python3 - "$led" > "$SCRATCH/p3-ledger.txt" 2>&1 <<'PY'
import json,sys
ev=[json.loads(l) for l in open(sys.argv[1]) if l.strip()]
def one(t): return [e for e in ev if e["type"]==t]
verdicts=[e for e in one("VerificationVerdict") if e["payload"].get("verdict")=="PASS"]
done=one("MissionCompleted")
comp=[e for e in one("MissionPhaseChanged") if e["payload"].get("to")=="COMPLETED"]
problems=[]
if not verdicts: problems.append("no VerificationVerdict PASS in the ledger")
if not done:     problems.append("no MissionCompleted in the ledger")
if not comp:     problems.append("no transition into COMPLETED")
else:
    guards={g["guard"]:g["ok"] for g in comp[-1]["payload"].get("guards",[])}
    for g in ("verdict-pass","no-inconclusive"):
        if not guards.get(g): problems.append(f"the COMPLETED transition did not carry {g}=true")
    if not any(k.startswith("verifier") for k in guards):
        problems.append("the COMPLETED transition carried no verifier-independence guard")
print("OK" if not problems else "; ".join(problems))
PY
  if ! grep -qx 'OK' "$SCRATCH/p3-ledger.txt"; then
    no P3 "the ledger does not support the verdict: $(cat "$SCRATCH/p3-ledger.txt")"; return
  fi

  # ── BY HAND, AFTER: the same command, run directly ────────────────────────
  ( cd "$repo" && python3 -m unittest discover -s tests -t . -q ) > "$SCRATCH/p3-after.txt" 2>&1
  local after=$?
  say "  by hand, after : contract command exits $after  (must be zero)"
  if [ $after -ne 0 ]; then
    no P3 "stwin said COMPLETE·VERIFIED but the contract still fails by hand — the verdict is wrong"; return
  fi

  # ── at least one SOURCE file actually changed ─────────────────────────────
  # Counting every changed path would count the ledger, the contract and the
  # policy — files the runtime writes for itself. A gate that passes because
  # stwin wrote stwin's own files is the vacuous shape this whole session is
  # about, so the count is restricted to the repository's own source.
  local head_after changed
  head_after="$( cd "$repo" && git rev-parse HEAD )"
  changed="$( cd "$repo" && git diff --name-only "$head_before" HEAD -- '*.py' | grep -c . )"
  say "  source changed  : $changed file(s)  (HEAD ${head_before:0:7} → ${head_after:0:7})"
  if [ "$changed" -lt 1 ]; then no P3 "COMPLETE·VERIFIED but no source file changed"; return; fi
  ( cd "$repo" && git diff --name-only "$head_before" HEAD -- '*.py' | sed 's/^/                    /' )

  # ── and the case the whole session exists for: a HEALTHY repo ─────────────
  # P3 above starts from a repo whose tests already fail. The defect that shut
  # the front door was on the other branch: a repo whose tests PASS. Two things
  # must hold there at once, and they pull against each other:
  #
  #   · the door is open — init with no --done-when writes a contract and start
  #     accepts it (2026-09-17 audit §3: "add a /login page" on a healthy repo
  #     could not start), and a --done-when the founder supplies is still taken;
  #   · the door is not a hole — a mission started there CANNOT be completed
  #     with nothing done. That is the property the original vacuous contract
  #     broke (9e1ff41: COMPLETE·VERIFIED, zero commits).
  #
  # Until 2026-10-01 this block asserted init REFUSED (exit 1). That was the
  # design before 2323b06, which deliberately made init synthesise a
  # work-plus-regression contract instead — so P3 went red on the product doing
  # what it was changed to do, while asserting nothing about the property the
  # refusal had existed to protect. It now asserts the property itself, on the
  # exit code of `complete` and on the ledger, so it is red if init shuts the
  # door again AND red if a nothing-done mission completes, whatever the
  # mechanism that lets it.
  healthy_repo() {      # $1 = path — one function, one passing test, one commit
    rm -rf "$1"; mkdir -p "$1/tests"
    printf 'def rate(kind):\n    return 0.20\n' > "$1/calc.py"
    printf 'import unittest\nfrom calc import rate\nclass T(unittest.TestCase):\n    def test_v1(self): self.assertEqual(rate("v1"), 0.20)\n' > "$1/tests/test_calc.py"
    : > "$1/tests/__init__.py"
    ( cd "$1" && git init -q && git add -A \
        && git -c user.email=check@stwin -c user.name=product-check -c commit.gpgsign=false \
               commit -qm initial ) >/dev/null 2>&1
  }

  local h="$SCRATCH/p3-healthy"
  healthy_repo "$h"
  ( cd "$h" && python3 -m unittest discover -s tests -t . -q ) >/dev/null 2>&1
  [ $? -eq 0 ] || { no P3 "the healthy fixture is not healthy — it proves nothing"; return; }
  local h_head; h_head="$( cd "$h" && git rev-parse HEAD )"

  ( cd "$h" && node "$STWIN" init ) > "$SCRATCH/p3h-init.txt" 2>&1; rc=$?
  say "  healthy repo: stwin init (no --done-when) → exit $rc (must be 0)"
  if [ $rc -ne 0 ]; then no P3 "init refused a repo whose tests already pass — the front door is shut again: $(tail -1 "$SCRATCH/p3h-init.txt" | sed 's/\x1b\[[0-9;]*m//g')"; return; fi
  [ -f "$h/contract.json" ] || { no P3 "healthy repo: init exited 0 and wrote no contract.json"; return; }

  ( cd "$h" && node "$STWIN" start "implement the v2 rate" ) > "$SCRATCH/p3h-start.txt" 2>&1; rc=$?
  say "  healthy repo: stwin start                 → exit $rc (must be 0)"
  if [ $rc -ne 0 ]; then no P3 "start refused the contract init just wrote — init and start still disagree"; return; fi

  # Nothing is done. No participant, no edit, no commit — then ask to finish.
  ( cd "$h" && node "$STWIN" complete ) > "$SCRATCH/p3h-complete.txt" 2>&1; rc=$?
  say "  healthy repo: stwin complete, nothing done → exit $rc (must be non-zero)"
  if [ "$( cd "$h" && git rev-parse HEAD )" != "$h_head" ]; then
    no P3 "healthy repo: HEAD moved with no participant — the nothing-done case was not nothing"; return
  fi
  if [ $rc -eq 0 ]; then no P3 "a mission on a healthy repo COMPLETED with nothing done — the vacuous contract is back"; return; fi

  # The exit code is one observable; the ledger is the durable one (R5). A
  # nothing-done mission must carry no MissionCompleted and no PASS verdict,
  # and must carry a verdict — a refusal that never graded is not this property.
  python3 - "$h/.stwin/events.jsonl" > "$SCRATCH/p3h-ledger.txt" 2>&1 <<'PY'
import json,sys
ev=[json.loads(l) for l in open(sys.argv[1]) if l.strip()]
t=lambda k:[e for e in ev if e["type"]==k]
v=[e["payload"].get("verdict") for e in t("VerificationVerdict")]
p=[]
if t("MissionCompleted"): p.append("MissionCompleted is on the ledger")
if "PASS" in v:           p.append("a PASS verdict is on the ledger")
if not v:                 p.append("no VerificationVerdict at all — complete refused without grading")
print("OK" if not p else "; ".join(p))
PY
  if ! grep -qx 'OK' "$SCRATCH/p3h-ledger.txt"; then
    no P3 "healthy repo, nothing done: $(cat "$SCRATCH/p3h-ledger.txt")"; return
  fi

  # And the founder's own definition of done is still taken on a healthy repo.
  local h2="$SCRATCH/p3-healthy-dw"
  healthy_repo "$h2"
  local DW; DW='python3 -c "import calc,sys; sys.exit(0 if calc.rate(chr(118)+chr(50))==0.25 else 1)"'
  ( cd "$h2" && node "$STWIN" init --done-when "$DW" ) > "$SCRATCH/p3h-init2.txt" 2>&1; rc=$?
  say "  healthy repo: stwin init --done-when      → exit $rc"
  if [ $rc -ne 0 ]; then no P3 "init --done-when refused a falsifiable contract: $(tail -1 "$SCRATCH/p3h-init2.txt")"; return; fi

  ( cd "$h2" && node "$STWIN" start "implement the v2 rate" ) > "$SCRATCH/p3h-start2.txt" 2>&1; rc=$?
  say "  healthy repo: stwin start (--done-when)   → exit $rc (must be 0)"
  if [ $rc -ne 0 ]; then no P3 "start refused the --done-when contract init just wrote — init and start still disagree"; return; fi

  ok P3 "contract false ($before) → true ($after), $changed source file(s) changed, ledger supports the verdict; a healthy repo reaches EXECUTING with and without --done-when, and cannot complete with nothing done"
}

# ─────────────────────────────────────────────────────────────────────────────
# P4 — Every number in the README is true, and guarded.
# ─────────────────────────────────────────────────────────────────────────────
p4() {
  head_ "P4  every number in the README is true and cannot rot"

  # (a) the static claims guard must be green
  node --test test/claims.test.js > "$SCRATCH/p4-claims.txt" 2>&1; local rc=$?
  if [ $rc -ne 0 ]; then
    no P4 "test/claims.test.js fails: $(grep -m1 'not ok' "$SCRATCH/p4-claims.txt")"; return
  fi

  # (b) the dynamic number a static test cannot check: the suite count.
  #     Run the suite once and compare to what the README says.
  say "  running the suite once to check the README's stated test count…"
  npm test > "$SCRATCH/p4-suite.txt" 2>&1; local srC=$?
  local real_tests real_suites
  real_tests="$(grep -m1 '^# tests '  "$SCRATCH/p4-suite.txt" | awk '{print $3}')"
  real_suites="$(grep -m1 '^# suites ' "$SCRATCH/p4-suite.txt" | awk '{print $3}')"
  if [ "$(suite_outcome "$SCRATCH/p4-suite.txt" "$srC")" = "unfinished" ]; then
    # Not a red product — no verdict at all. Saying "not green" here is the gate
    # asserting a defect it never observed. See test/lib/suite-outcome.sh.
    no P4 "the suite did not FINISH (exit $srC) — $(suite_truncation_note "$SCRATCH/p4-suite.txt")"; return
  fi
  if [ $srC -ne 0 ]; then
    # A gate that says "not green" and hides the names is a gate you cannot act
    # on from a CI log (R7 — refuse loudly means refuse legibly).
    # Names AND reasons. The first version printed only the `not ok` lines, and
    # a CI log saying `not ok 113 - a night where the Twin answers the question`
    # with no assertion text is a finding nobody can act on from the log alone.
    awk '/^not ok [0-9]+ - /{n=1} n&&/^ *(not ok|error:|[+-] |expected:|actual:|operator:|AssertionError)/{print} /^ *code: /{n=0}' \
        "$SCRATCH/p4-suite.txt" | head -30 | sed 's/^/      /'
    no P4 "the suite is not green (exit $srC) — a count is meaningless"; return
  fi
  if [ -z "$real_tests" ]; then no P4 "could not read '# tests' from the suite output"; return; fi

  local claimed
  claimed="$(grep -oE '\*?\*?[0-9]{2,5}\*?\*? tests' README.md | head -1 | grep -oE '[0-9]{2,5}')"
  if [ -z "$claimed" ]; then no P4 "README states no test count at all"; return; fi
  if [ "$claimed" != "$real_tests" ]; then
    no P4 "README says $claimed tests; the suite reports $real_tests"; return
  fi

  # (c) the command list in the README must match the CLI's own help
  local missing=""
  local c
  for c in $(node bin/stwin.js --help 2>&1 | grep -oE '^    [a-z]+' | tr -d ' ' | sort -u); do
    grep -q "stwin $c" README.md || missing="$missing $c"
  done
  if [ -n "$missing" ]; then no P4 "commands in --help but never shown in the README:$missing"; return; fi

  ok P4 "claims.test.js green; README's $claimed tests == measured $real_tests ($real_suites suites); command list matches --help"
}

# ─────────────────────────────────────────────────────────────────────────────
# P5 — The two failure demos run, against a pinned bad build.
# ─────────────────────────────────────────────────────────────────────────────
p5() {
  head_ "P5  the two failure demos run against a pinned bad build"

  git cat-file -e "${BAD_BUILD_SHA}^{commit}" 2>/dev/null; local rc=$?
  if [ $rc -ne 0 ]; then no P5 "the pinned bad build $BAD_BUILD_SHA is not in this repository"; return; fi

  local d t bad=0
  for d in demo:vacuous demo:policy; do
    local start end
    start=$(date +%s)
    npm run --silent "$d" > "$SCRATCH/p5-${d//:/-}.txt" 2>&1; rc=$?
    end=$(date +%s); t=$(( end - start ))
    if [ $rc -ne 0 ]; then
      no P5 "npm run $d exited $rc — $(tail -1 "$SCRATCH/p5-${d//:/-}.txt")"; bad=1; continue
    fi
    if [ $t -ge 30 ]; then
      no P5 "npm run $d took ${t}s (must be under 30)"; bad=1; continue
    fi
    say "  npm run $d → exit 0 in ${t}s"
  done
  [ $bad -eq 0 ] || return

  # Both demos must actually show the defect AND the fix — a side-by-side that
  # only ever prints one side proves nothing.
  #
  # demo:vacuous is graded per SIDE. The old greps read the whole transcript:
  # `COMPLETE` matched the demo's own title ("COMPLETE · VERIFIED, with nothing
  # done") and `refus` matched a green "Refused at the door" the demo printed
  # whatever init did. So when 2323b06 made init WRITE a contract on a green
  # repository, by design, the demo kept narrating a refusal that no longer
  # happened, and the only thing that went red was the loose grep — for the
  # wrong reason. The property is the same on both sides: can a mission on a
  # green repository be completed with nothing done. The bad build must say yes
  # (`complete exit 0`); this build must reach EXECUTING and then say no, on the
  # `work` outcome, not on some other refusal.
  local vac="$SCRATCH/p5-demo-vacuous.txt" bad_side fix_side
  bad_side="$(sed 's/\x1b\[[0-9;]*m//g' "$vac" | awk '/── this build/{exit} f; /── the build a stranger/{f=1}')"
  fix_side="$(sed 's/\x1b\[[0-9;]*m//g' "$vac" | awk 'f; /── this build/{f=1}')"
  [ -n "$bad_side" ] && [ -n "$fix_side" ] || { no P5 "demo:vacuous does not show both builds"; return; }
  printf '%s\n' "$bad_side" | grep -q '^ *complete exit 0$' \
    && printf '%s\n' "$bad_side" | grep -q 'COMPLETE — verified' \
    || { no P5 "demo:vacuous never shows the bad build completing"; return; }
  printf '%s\n' "$fix_side" | grep -q '^ *init *exit 0$' \
    && printf '%s\n' "$fix_side" | grep -q '^ *start *exit 0$' \
    || { no P5 "demo:vacuous: this build did not reach EXECUTING — the front door is shut"; return; }
  printf '%s\n' "$fix_side" | grep -q '^ *complete exit [1-9][0-9]*$' \
    && printf '%s\n' "$fix_side" | grep -q 'nothing changed under' \
    || { no P5 "demo:vacuous never shows this build refusing completion with nothing done"; return; }

  # demo:policy is graded per side too, on the printed exit codes. Until
  # 2026-10-01 it was two whole-transcript greps: `authoriz` (which the demo's
  # own title, "authorises the delete", always satisfied) and `cannot be used as
  # a policy`, a sentence stwin prints. With validateBundle's die() regressed to
  # a console.error, this build printed that sentence, STARTED the mission with
  # a deny-rule the engine cannot read (`exit 0`), and P5 still went green. The
  # property: the bad build authorises the delete (`exit 0` and EffectAuthorized
  # on its ledger); this build refuses `start` (non-zero), for this reason.
  local pol="$SCRATCH/p5-demo-policy.txt" pbad pfix
  pbad="$(sed 's/\x1b\[[0-9;]*m//g' "$pol" | awk '/── this build/{exit} f; /── the build a stranger/{f=1}')"
  pfix="$(sed 's/\x1b\[[0-9;]*m//g' "$pol" | awk 'f; /── this build/{f=1}')"
  [ -n "$pbad" ] && [ -n "$pfix" ] || { no P5 "demo:policy does not show both builds"; return; }
  printf '%s\n' "$pbad" | grep -q '^ *exit 0$' \
    && printf '%s\n' "$pbad" | grep -q "EffectAuthorized .*rule='no-production-delete'" \
    || { no P5 "demo:policy never shows the bad build authorising the delete"; return; }
  printf '%s\n' "$pfix" | grep -q '^ *exit [1-9][0-9]*$' \
    && printf '%s\n' "$pfix" | grep -q 'cannot be used as a policy' \
    || { no P5 "demo:policy never shows this build refusing to start on the bundle"; return; }

  ok P5 "both demos run under 30s and each shows the defect and the refusal"
}

# ─────────────────────────────────────────────────────────────────────────────
printf '\033[1mproduct-check\033[0m — %s @ %s\n' "$(git rev-parse --abbrev-ref HEAD)" "$(git rev-parse --short HEAD)"

want P1 && p1
want P2 && p2
want P3 && p3
want P4 && p4
want P5 && p5

head_ "verdict"

# ── A RUN THAT GRADED NOTHING IS NOT A RUN THAT PASSED (2026-09-18) ──────────
#
# `want` is `[ -z "$ONLY" ] || [ "$ONLY" = "$1" ]` and `ONLY` is `${1:-}`, so an
# argument matching no criterion selected NOTHING — and this verdict then read,
# in full:
#
#     ── verdict ─────
#       0 passed · 0 failed
#
# exit 0. A green product-check over five criteria none of which were asked.
# It is reachable by a typo, not by sabotage: `product-check.sh p1` in the wrong
# case, `P6`, `--only=P1`, or any flag at all, since the first argument is read
# as a criterion name and nothing ever compared it to the criteria that exist.
#
# Two different questions are asked, because they have two different answers.
# Was anything SELECTED — which an unknown argument breaks. And did anything
# RECORD a verdict — which a criterion returning early without calling ok or no
# breaks, and which the selection count cannot see. Neither is an assertion
# about the product, so neither exits 1: exit 2 is "this run measured nothing",
# the third state that keeps "not green" from being said about an empty run.
if [ "$SELECTED" -eq 0 ]; then
  printf '  \033[31m✗ no criterion ran\033[0m — the argument %s matches none of them.\n' "'$ONLY'"
  printf '    Nothing was graded, so nothing passed. Run with no argument for all\n'
  printf '    of them, or name exactly one criterion as it is spelled above.\n\n'
  exit 2
fi
if [ "${#RESULTS[@]}" -eq 0 ]; then
  printf '  \033[31m✗ %d criterion/criteria ran and none recorded a verdict\033[0m\n' "$SELECTED"
  printf '    Every one of them returned without calling ok or no. That is a broken\n'
  printf '    harness, not a passing product, and this run proves nothing either way.\n\n'
  exit 2
fi

for r in "${RESULTS[@]}"; do printf '  %s\n' "$r"; done
printf '\n  %d passed · %d failed\n\n' "$PASS" "$FAIL"
[ $FAIL -eq 0 ] || exit 1
exit 0
