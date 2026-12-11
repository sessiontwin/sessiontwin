#!/usr/bin/env bash
# The two failure demos.
#
#   npm run demo:vacuous    a mission reports COMPLETE·VERIFIED having done nothing
#   npm run demo:policy     a DENY rule authorises the delete it exists to forbid
#
# Both run the SAME commands against two builds side by side:
#
#   the bad build   9e1ff41 — what `main` was before this session. A real commit,
#                   pinned by SHA so it survives main moving, checked out into a
#                   temporary worktree and removed afterwards.
#   this build      the working tree you are sitting in.
#
# Why a pinned SHA rather than a mutation: a mutation demonstrates that a guard
# is load-bearing. These demonstrate that the defect was real, shipped, and on
# the branch a stranger would have cloned. Those are different claims and only
# the second one is worth showing someone.
#
# Neither demo needs a model, a key, a network, or the bundled demo repository.
# Each builds its own throwaway repo, and removes only what it created (R8).

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BAD_SHA="${STWIN_BAD_SHA:-9e1ff41}"
WHICH="${1:-}"

B()  { printf '\033[1m%s\033[0m\n' "$*"; }
D()  { printf '\033[2m%s\033[0m\n' "$*"; }
R()  { printf '\033[31m%s\033[0m\n' "$*"; }
G()  { printf '\033[32m%s\033[0m\n' "$*"; }
rule() { printf '\033[2m%s\033[0m\n' "──────────────────────────────────────────────────────────────"; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/stwin-failure-demo.XXXXXX")"
BAD_WT="$WORK/bad-build"
cleanup() {
  git -C "$ROOT" worktree remove --force "$BAD_WT" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

git -C "$ROOT" cat-file -e "${BAD_SHA}^{commit}" 2>/dev/null || {
  R "the pinned build $BAD_SHA is not in this repository"; exit 2; }
git -C "$ROOT" worktree add --detach -q "$BAD_WT" "$BAD_SHA" || {
  R "could not check out the pinned build $BAD_SHA"; exit 2; }

BAD="$BAD_WT/bin/stwin.js"
NEW="$ROOT/bin/stwin.js"

# A perfectly ordinary repository whose tests pass. Nothing is special about it.
# JavaScript, tested with node's own runner through `npm test`, so these demos
# need node, npm (which ships with it), git, and the bash and coreutils running
# this script — and no python. Until 2026-10-19
# this was calc.py with a unittest suite, and both builds' init graded it
# with the python interpreter — a demo that could not run on a machine without one.
fresh_repo() {          # $1 = path
  rm -rf "$1"; mkdir -p "$1/tests"
  printf '{ "name": "calc", "private": true, "type": "module",\n  "scripts": { "test": "node --test" } }\n' > "$1/package.json"
  printf 'export function rate(kind) {\n  return 0.2;\n}\n' > "$1/calc.js"
  printf 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { rate } from "../calc.js";\ntest("v1", () => assert.equal(rate("v1"), 0.2));\n' > "$1/tests/calc.test.js"
  ( cd "$1" && git init -q && git add -A \
      && git -c user.email=demo@stwin -c user.name=demo commit -qm "initial" ) >/dev/null 2>&1
}

# ═══════════════════════════════════════════════════════════════════════════
demo_vacuous() {
  B ""
  B "  COMPLETE · VERIFIED, with nothing done"
  D "  Three commands. A repository whose tests already pass — the normal state"
  D "  of a repository. No model, no keys, no network."
  rule

  local repo="$WORK/vacuous"
  fresh_repo "$repo"
  D ""
  D "  the repo:  one function, one passing test, one commit"
  ( cd "$repo" && git log --oneline ) | sed 's/^/    /'

  # ── the bad build ────────────────────────────────────────────────────────
  B ""
  B "  ── the build a stranger would have cloned ($BAD_SHA) ──"
  ( cd "$repo" && node "$BAD" init ) >/dev/null 2>&1
  printf '    $ stwin init && stwin start "port calc to decimal"\n'
  ( cd "$repo" && node "$BAD" start "port calc to decimal" ) >/dev/null 2>&1
  printf '      start   exit %s\n' "$?"
  printf '    $ stwin complete\n'
  local out brc; out="$( cd "$repo" && node "$BAD" complete 2>&1 )"; brc=$?
  printf '      complete exit %s\n' "$brc"
  printf '%s\n' "$out" | grep -o 'COMPLETE.*' | sed 's/^/      /'

  D ""
  D "  and the work it did:"
  local n; n="$( cd "$repo" && git log --oneline | wc -l | tr -d ' ' )"
  local dirty; dirty="$( cd "$repo" && git status --porcelain -- '*.js' | wc -l | tr -d ' ' )"
  printf '      commits: %s (the initial one)   changed .js files: %s\n' "$n" "$dirty"
  # The red sentence is a claim about what the bad build just did, so it is
  # printed only when the bad build did it. A demo that narrates the defect
  # whatever happened shows nothing.
  if [ "$brc" -ne 0 ] || ! printf '%s\n' "$out" | grep -q 'COMPLETE'; then
    R "      the pinned build did NOT complete (exit $brc) — this demo is not showing the defect"
    return 1
  fi
  R "      It reported the mission verified. Nothing was written."

  # ── this build ───────────────────────────────────────────────────────────
  # The SAME three commands. Until 2026-10-01 this side ran only `init`, and
  # then printed "Refused at the door" in green whatever init did — after
  # 2323b06 (a satisfied contract is not a refusal to work) init exits 0 on
  # this repository by design, and the demo went on saying it refused.
  #
  # The property was never "init refuses". It is: a mission on this repository
  # cannot be completed with nothing done. Under the current design init writes
  # a work-plus-regression contract, start accepts it, and `complete` is where
  # nothing-done is refused — so `complete` is what this side must show.
  local repo2="$WORK/vacuous-fixed"
  fresh_repo "$repo2"
  B ""
  B "  ── this build, same three commands ──"
  local i irc s src c crc
  i="$( cd "$repo2" && node "$NEW" init 2>&1 )"; irc=$?
  s="$( cd "$repo2" && node "$NEW" start "port calc to decimal" 2>&1 )"; src=$?
  printf '    $ stwin init && stwin start "port calc to decimal"\n'
  printf '      init    exit %s\n' "$irc"
  printf '%s\n' "$i" | sed 's/\x1b\[[0-9;]*m//g' | grep -o 'work   changes_under .*' | sed 's/^/      /'
  printf '      start   exit %s\n' "$src"
  printf '    $ stwin complete\n'
  c="$( cd "$repo2" && node "$NEW" complete 2>&1 )"; crc=$?
  printf '      complete exit %s\n' "$crc"
  printf '%s\n' "$c" | sed 's/\x1b\[[0-9;]*m//g' | grep -o '✗ REJECTED.*\|nothing changed under .*' | sed 's/^/      /'

  # Graded on the exit codes and the ledger, not on the sentences above.
  if [ "$irc" -ne 0 ] || [ "$src" -ne 0 ]; then
    R "      the documented path did not reach EXECUTING (init $irc, start $src) — the front door is shut"
    return 1
  fi
  # Parsed, not grepped: a ledger this cannot read answers 2, never "not completed".
  local completed
  completed="$(node -e '
const ev = require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
console.log(ev.some((e) => e.type === "MissionCompleted") ? 1 : 0);
' "$repo2/.stwin/events.jsonl" 2>/dev/null)" || completed=2
  if [ "$completed" != 0 ] && [ "$completed" != 1 ]; then
    R "      could not read this build's ledger — nothing was measured"
    return 1
  fi
  if [ "$crc" -eq 0 ] || [ "$completed" -eq 1 ]; then
    R "      this build ACCEPTED completion with nothing done (exit $crc) — the defect is back"
    return 1
  fi
  if ! printf '%s\n' "$c" | grep -q 'nothing changed under'; then
    R "      complete refused (exit $crc) but not because nothing was done — the demo cannot tell why"
    return 1
  fi
  G "      Starts — and refuses to call it done until the tree changes."

  D ""
  D "  the guard: src/init.js synthesizeWork — the passing suite is kept as the"
  D "  regression half and a \`work: changes_under .\` outcome is added, false"
  D "  until a tracked file differs from the base revision. init re-asks"
  D "  contractSatisfiedAlready() on the result and refuses if it is still true."
  echo
}

# ═══════════════════════════════════════════════════════════════════════════
demo_policy() {
  B ""
  B "  A DENY rule that authorises the delete it exists to forbid"
  D "  One mis-cased character: \"deny\" where the engine expects \"DENY\"."
  rule

  local repo="$WORK/policy"
  fresh_repo "$repo"
  ( cd "$repo" && node "$BAD" init ) >/dev/null 2>&1

  cat > "$repo/stwin.policy.json" <<'JSON'
{ "defaults": { "unclassified": "REQUIRE_APPROVAL" },
  "rules": [
    { "id": "no-production-delete", "decision": "deny",
      "when": { "kind": { "eq": "storage.delete" }, "target.env": { "eq": "production" } },
      "reason": "irreversible data loss in production" }
  ] }
JSON
  D ""
  D "  the policy — the operator's intent could not be clearer:"
  sed 's/^/    /' "$repo/stwin.policy.json"

  # ── the bad build ────────────────────────────────────────────────────────
  B ""
  B "  ── the build a stranger would have cloned ($BAD_SHA) ──"
  ( cd "$repo" && node "$BAD" start "clean up old buckets" --envs staging,production ) >/dev/null 2>&1
  printf '    $ stwin effect propose {"kind":"storage.delete","target":{"env":"production",…}}\n'
  local out rc
  out="$( cd "$repo" && node "$BAD" effect propose \
        '{"kind":"storage.delete","target":{"env":"production","bucket":"acme-prod-backups"},"idempotencyKey":"demo"}' 2>&1 )"
  rc=$?
  printf '      exit %s\n' "$rc"
  printf '%s\n' "$out" | sed 's/^/      /'

  D ""
  D "  what the ledger recorded as the authority for that:"
  local ledger
  ledger="$(node -e '
// Same shape the python printed: repr-quoted values, padded columns.
const q = (v) => (v === undefined || v === null ? "None" : "\x27" + v + "\x27");
for (const l of require("fs").readFileSync(process.argv[1], "utf8").split("\n")) {
  if (!l.trim()) continue;
  const e = JSON.parse(l);
  if (e.type !== "EffectPolicyEvaluated" && e.type !== "EffectAuthorized") continue;
  const p = e.payload || {};
  console.log(`${e.type.padEnd(22)} decision=${q(p.decision ?? "-").padEnd(10)} rule=${q(p.rule)}`);
}
' "$repo/.stwin/events.jsonl" 2>/dev/null)"
  printf '%s\n' "$ledger" | sed 's/^/      /'
  # As in demo_vacuous: the red sentence is a claim about what the bad build
  # just did, so it is printed only when its exit code and its ledger say so.
  if [ "$rc" -ne 0 ] || ! printf '%s\n' "$ledger" | grep -q "^EffectAuthorized .*rule='no-production-delete'"; then
    R "      the pinned build did NOT authorise the delete (exit $rc) — this demo is not showing the defect"
    return 1
  fi
  R "      It logged decision='deny', named the rule, and authorised the effect —"
  R "      citing that same DENY rule as its authority. A credential was minted."

  # ── this build ───────────────────────────────────────────────────────────
  local repo2="$WORK/policy-fixed"
  fresh_repo "$repo2"
  ( cd "$repo2" && node "$NEW" init --done-when 'test -f done.txt' ) >/dev/null 2>&1
  cp "$repo/stwin.policy.json" "$repo2/stwin.policy.json"
  B ""
  B "  ── this build, same policy ──"
  printf '    $ stwin start "clean up old buckets" --envs staging,production\n'
  out="$( cd "$repo2" && node "$NEW" start "clean up old buckets" --envs staging,production 2>&1 )"; rc=$?
  printf '      exit %s\n' "$rc"
  printf '%s\n' "$out" | grep -o 'cannot be used as a policy\|`decision` is .*' | sed 's/^/      /'

  # Graded on the exit code and the ledger, not on the sentence above. Until
  # 2026-10-01 the green line below was printed whatever `start` did: with
  # validateBundle's die() regressed to a warning, the CLI printed "cannot be
  # used as a policy", started the mission anyway (exit 0) on a deny-rule the
  # engine cannot read, and this demo still said "Refused before the mission
  # exists". Parsed, not grepped: a ledger this cannot read answers 2.
  local created
  created="$(node -e '
const fs = require("fs");
if (!fs.existsSync(process.argv[1])) { console.log(0); process.exit(0); }
const ev = fs.readFileSync(process.argv[1], "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
console.log(ev.some((e) => e.type === "MissionCreated") ? 1 : 0);
' "$repo2/.stwin/events.jsonl" 2>/dev/null)" || created=2
  if [ "$created" != 0 ] && [ "$created" != 1 ]; then
    R "      could not read this build's ledger — nothing was measured"
    return 1
  fi
  if [ "$rc" -eq 0 ] || [ "$created" -eq 1 ]; then
    R "      this build STARTED the mission on a rule it cannot read (exit $rc) — the defect is back"
    return 1
  fi
  if ! printf '%s\n' "$out" | grep -q 'cannot be used as a policy'; then
    R "      start refused (exit $rc) but not because of the policy — the demo cannot tell why"
    return 1
  fi
  G "      Refused before the mission exists. A rule the engine cannot read does"
  G "      not fail — it silently stops guarding, so it is rejected at the door."
  echo
}

case "$WHICH" in
  vacuous) demo_vacuous ;;
  policy)  demo_policy ;;
  *)       demo_vacuous && demo_policy ;;
esac
