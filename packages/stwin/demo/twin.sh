#!/usr/bin/env bash
# The Twin, from nothing to answering on your behalf.
#
# Three nights. On the first it knows nothing and wakes you. By the third it
# has watched you answer the same question three times and answers it itself —
# citing the exact decisions it is copying, and saying what would change its
# mind.
#
# Nothing here is a model. It is a lookup over what you already decided.
#
# ISOLATION POSTURE: none needed. This script launches no participant at all —
# it proposes effects and answers decisions through the CLI — so there is
# nothing for an isolated OS user to contain and no `STWIN_*` isolation variable
# would be read. Verified 2026-08-11 on a host with `stwin-agent` (uid 502)
# provisioned: exit 0. `demo/unattended.sh` is the only demo that calls
# `stwin run`, and it is the only one that carries an exemption.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export STWIN_HOME="$(dirname "$HERE")"
export STWIN_REPO="${STWIN_REPO:-$HERE/twin-repo}"
# An array, not a string: a command string expands by word-splitting, so a
# repository path containing a space (every iCloud, Dropbox and "My Documents"
# layout) handed node a truncated path and the demo died with MODULE_NOT_FOUND.
STWIN=(node "$STWIN_HOME/bin/stwin.js")

hdr() { printf '\n\033[1m── %s ───────────────────────────────────\033[0m\n\n' "$1"; }
dim() { printf '\033[2m%s\033[0m\n' "$1"; }

# The exit code is a verdict, so it has to be earned. `test/ready-check.sh` R10
# certifies "twin reaches a verified end" on this script's exit status, and the
# script used to discard every `stwin` status, print "approved (nN)"
# unconditionally and end on an `if` that yields 0. Measured 2026-10-01: with
# the Twin planted to never approve, night 10 was queued for a human and the
# script exited 0; with bin/stwin.js replaced by `exit 1`, it printed
# "approved (n2)" … "approved (n9)" over a dead runtime and exited 0.
FAILED=0
miss() { printf '\033[31m  ✗ %s\033[0m\n' "$1"; FAILED=1; }

bash "$HERE/bootstrap.sh" "$STWIN_REPO" >/dev/null || exit 1
cd "$STWIN_REPO"
"${STWIN[@]}" start "ship the tax migration" >/dev/null

# You answer at a terminal. `stwin decide` records `author: "human"` — the only
# author the Twin learns from — when stdin is a terminal and the choice is typed
# back (SEC-03); a piped answer is recorded "unverified" and teaches nothing.
# This script is not a terminal, so it plays the founder on a pseudo-terminal
# and types the confirmation, exactly as the user would.
decide_at_terminal() {   # decide_at_terminal <choice> <arguments for the CLI...>
  local typed="$1"; shift
  python3 -c '
import os, pty, sys
typed = sys.argv[1]; argv = sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
os.write(fd, (typed + "\n").encode())
out = b""
while True:
    try:
        b = os.read(fd, 4096)
    except OSError:
        break
    if not b:
        break
    out += b
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(out.replace(b"\r\n", b"\n"))
sys.exit(os.WEXITSTATUS(st) if os.WIFEXITED(st) else 1)
' "$typed" "${STWIN[@]}" "$@"
}

# The gated effect: a staging deploy the policy will not decide on its own.
propose() {
  "${STWIN[@]}" effect propose "{\"kind\":\"deploy\",\"target\":{\"env\":\"staging\"},\"reversibility\":\"REVERSIBLE\",\"idempotencyKey\":\"deploy:$1\"}" 2>&1
}

hdr "night 1 · it has never seen this question"
out=$(propose n1)
printf '%s\n' "$out" | grep -v '^{' | head -3
"${STWIN[@]}" twin why 2>/dev/null | head -8

dim "you answer it in the morning:"
DEC=$("${STWIN[@]}" decisions 2>/dev/null | grep -oE 'dec_[a-f0-9]+' | head -1)
if ! { [ -n "$DEC" ] && decide_at_terminal approve decide "$DEC" --approve --why "staging is behind a flag; this is fine" | grep -E 'approved|denied' | head -2; }; then
  miss "night 1: no human decision was recorded"
fi

# Nine, not three. A staging deploy is COMPENSABLE — `src/adapters.js` says so,
# and the participant does not get to declare otherwise — and the confidence
# ladder gates *what* may be decided: three consistent decisions reach
# REVERSIBLE, nine reach COMPENSABLE, nothing reaches IRREVERSIBLE.
#
# This demo asked for three and then showed the Twin being asked about a
# COMPENSABLE effect, so it abstained with `below-confidence-gate` every single
# time and the "it answers for you" moment never happened. The README printed an
# approval that no run of this script has ever produced. Shortening the ladder to
# fit the story would have meant letting a caller declare a lower reversibility
# than its adapter — a participant downgrading its own risk class, which is the
# opposite of the point.
hdr "nights 2 to 9 · you answer the same question eight more times"
for n in n2 n3 n4 n5 n6 n7 n8 n9; do
  propose $n >/dev/null 2>&1
  D=$("${STWIN[@]}" decisions 2>/dev/null | grep -oE 'dec_[a-f0-9]+' | head -1)
  if [ -n "$D" ] && decide_at_terminal approve decide "$D" --approve --why "same as before" >/dev/null; then
    dim "  approved ($n)"
  else
    miss "$n: no pending decision was answered"
  fi
done

hdr "night 10 · it answers for you"
propose n10 | grep -v '^{' | head -2

hdr "and it can show its working"
"${STWIN[@]}" twin why | head -12

hdr "what it has learned, and how often it has been wrong"
"${STWIN[@]}" twin preferences | head -6
"${STWIN[@]}" twin calibration | head -4

dim "  a single denial in this class would contradict it and it would stop answering."
dim "  an IRREVERSIBLE effect it would never answer, at any confidence."
echo

# The claim, graded from the ledger rather than from what was printed above:
# nights 1–9 each have a human approval resolving the question queued for that
# night's effect, and night 10's effect was approved by the Twin, authorised,
# and never queued for a human. Read raw, not through the CLI under test — a
# runtime that cannot record a decision must not be the one asked whether it did.
if VERDICT=$(node -e '
  const fs = require("fs");
  let ev;
  try { ev = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map(JSON.parse); }
  catch (e) { console.log(`no readable ledger: ${e.message}`); process.exit(1); }
  const effect = new Map(), queuedFor = new Map();
  for (const e of ev) {
    if (e.type === "EffectProposed") effect.set(e.payload?.idempotencyKey, e.payload?.id);
    if (e.type === "DecisionQueued") queuedFor.set(e.payload?.id, e.payload?.effectId);
  }
  const human = new Set(ev
    .filter((e) => e.type === "DecisionResolved" && e.payload?.author === "human" && e.payload?.choice === "approve")
    .map((e) => queuedFor.get(e.payload.id)));
  const why = [];
  // An unproposed night has no effect id, and neither does a resolution of a
  // decision nobody queued; undefined must not match undefined.
  const unanswered = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((n) => {
    const id = effect.get(`deploy:n${n}`);
    return id === undefined || !human.has(id);
  });
  if (unanswered.length) why.push(`no human approval on the ledger for night ${unanswered.join(", ")}`);
  const n10 = effect.get("deploy:n10");
  if (!n10) why.push("night 10 proposed nothing");
  else {
    if (!ev.some((e) => e.type === "DecisionMade" && e.actor === "twin" && e.payload?.effectId === n10 && e.payload?.outcome === "approve"))
      why.push("the Twin did not approve night 10");
    if ([...queuedFor.values()].includes(n10)) why.push("night 10 was queued for a human");
    if (!ev.some((e) => e.type === "EffectAuthorized" && e.payload?.id === n10)) why.push("night 10 was never authorised");
  }
  if (why.length) { console.log(why.join("; ")); process.exit(1); }
' "$STWIN_REPO/.stwin/events.jsonl" 2>&1); then
  [ "$FAILED" -eq 0 ] && printf '\033[32m  ✓ VERIFIED · 9 human approvals on the ledger, and night 10 answered by the Twin\033[0m\n\n'
else
  miss "$VERDICT"
fi
# Only ever remove a tree bootstrap created. This was a bare
# `rm -rf "$STWIN_REPO"`, and STWIN_REPO is inherited from the caller, so
# `STWIN_REPO=~/my-project npm run twin` deleted my-project — after
# bootstrap had already refused to, and been ignored.
if [ -f "$STWIN_REPO/.stwin-demo-scratch" ]; then rm -rf "$STWIN_REPO"; fi
exit "$FAILED"
