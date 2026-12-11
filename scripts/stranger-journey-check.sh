#!/usr/bin/env bash
# STAGE 0, REHEARSED IN CODE: A STRANGER REACHES A VERIFIED MISSION ON A LOCAL PLANE.
#
#   ./scripts/stranger-journey-check.sh
#   STRANGER_JOURNEY_PLANT=founder-credential ./scripts/stranger-journey-check.sh   # must go red
#   STRANGER_JOURNEY_PLANT=founder-repo       ./scripts/stranger-journey-check.sh   # must go red
#   STRANGER_JOURNEY_PLANT=interventions-every-answer ./scripts/stranger-journey-check.sh   # must go red
#   ./scripts/stranger-journey-check.sh --real   # step 5 runs a REAL `claude`, once (see below)
#   ./scripts/stranger-journey-check.sh --hosted # NO Mac: a hosted worker (see below)
#   STRANGER_JOURNEY_PLANT=hosted-founder-token ./scripts/stranger-journey-check.sh --hosted    # must go red
#   STRANGER_JOURNEY_PLANT=hosted-purpose-erased ./scripts/stranger-journey-check.sh --hosted   # must go red
#
# On a throwaway Postgres cluster with every migration applied, the REAL
# workspace / report / verify handlers served over 127.0.0.1:
#
#   1. the founder opens their company and invites a stranger's address
#      (invite_signup) — before the invite, the PUBLIC signup_status gives them
#      address the same reply as the founder's (it judges no typed address);
#   2. the stranger is admitted by the invite — signup_status asked with THEM
#      OWN session — not by the founder; the public door still cannot tell them
#      from an address nobody invited, and that address, asked with ITS OWN
#      session, is refused;
#   3. the stranger's own company is opened by them first sign-in, onboarding
#      registers THEIR repository and links THEIR Mac through `morning connect`
#      (the device-code door, approved by them);
#   4. the user hires an employee and starts a machine mission on a fixture repo the
#      founder does not own — a local bare git repo with a failing test and a
#      one-line bug — with the bar {"verifier":"repo-tests"};
#   5. a real `node packages/morning/bin/morning.js watch --once` claims it under them
#      machine credential, runs it governed, and the REAL verify handler records
#      the Verdict;
#   6. the mission's company is theirs, the repo is not the founder's, the
#      Verdict is PASS (participant-executed), the interventions count (criterion
#      18's definition) agrees with the database's own count — and still does
#      with control rows planted, so that agreement can fail — and the
#      founder's company cannot see the mission.
#
# THE EXECUTOR IS SCRIPTED, AND EVERY LINE OF OUTPUT SAYS SO. The worker runs
# `--demo` (executor cli://script, morning's bundled participant), with its own
# $HOME. See journey.js's header.
#
# --real: THE EXECUTOR IS A REAL `claude`, AND EVERY LINE OF OUTPUT SAYS THAT.
# The mission's executor is cli://claude-code and `morning watch --once` runs
# without --demo. The worker keeps its OWN $HOME in the mktemp. What it is lent
# of the operator's is their user NAME and one link — <worker home>/Library/
# Keychains to theirs — because that is where the `claude` binary resolves its
# own login on macOS (measured 2026-10-07, exit codes only: `auth status` is 1
# with an empty $HOME and 0 with only that link and $USER). Everything morning
# owns goes to MORNING_HOME=<mktemp>/stranger-mac/morning-home (morning/lib/
# paths.js); stwin's ledger key, git's global config and Claude Code's own
# ~/.claude stay in the worker's $HOME. Nothing copies ~/.morning and nothing
# here reads, copies or prints a token: the credential is whatever `claude`
# itself resolves. The exact posture, and why each piece is there, is in
# test/harness/stranger-journey/worker-env.js.
#
# --hosted: THE STRANGER HAS NO MAC (Company OS stage 2). Steps 3 and 5 change;
# 1, 2, 4 and 6 are the same checks. In step 3 the user mints a hosted worker token
# with THEIR session (`mint_hosted_worker_token`) — `morning connect` is never
# run — and a long-running `morning watch --hosted --demo` is started holding
# only environment credentials: SESSIONTWIN_WORKER_TOKEN, MORNING_API_BASE, an
# isolated MORNING_HOME and MORNING_MACHINE_LABEL=stranger-hosted, with its own
# $HOME, no USER, no keychain link, no companion and no launchd/systemd. The
# plane must call it hosted (environments.hosting, connection_health,
# list_environments, worker_pulse); then it is stopped (SIGTERM, exit 0). In
# step 5 it is started again with the SAME env — the restart — and must claim
# their mission under THEIR hosted token, reach a PASS Verdict from the real verify
# handler, keep the same machine identity, and leave no copy of the token on
# disk. The executor is still scripted (cli://script). The container recipe in
# morning/deploy/, its image and a cloud host are UNVERIFIED by this run, and
# every hosted run says so. --hosted with --real is a usage error (exit 2).
#
# NOT A SANDBOX. The participant runs SAME-UID, asked for by name
# (STWIN_PARTICIPANT_SAME_UID=1 — the provisioned `stwin-agent` has no Claude
# login and cannot traverse the mktemp), so it can still READ the operator's
# files by absolute path. What the worker is GIVEN is narrowed; what a hostile
# participant could TAKE is not.
#
# Before anything is built, `claude auth status` is asked in that same
# posture — a fresh home holding only the keychain link, a cleared environment
# (its output is never printed; it names the account). No binary, a non-zero
# answer, or no answer within 30s is exit 3 NOT_MEASURED, never 0. Outside
# the mktemp a --real run reaches: their keychain directory (read by `claude`,
# and written by it if it refreshes its login), and the model API — the one
# hosted service it calls. One run is n=1: a PASS would say this path CAN
# close, not how often it does.
#
# COMPOSED, NOT FORKED. The cluster is `scripts/migrations-apply-check.sh`, run
# in full and lent through ST_KEEP_CLUSTER exactly as `local-plane-check.sh`
# borrows it. The handlers are loaded the way `scripts/local-plane/chain.js`
# loads them, and every row goes through `scripts/local-plane/pg-supabase-client.js`
# (composed by `test/harness/stranger-journey/plane-client.js`, which adds only
# the Auth invite door).
#
# EXIT
#   0  every step was measured and held
#   1  a check failed or a step was never reached — never 0 on a skipped step
#   3  NOT_MEASURED — postgres, deno, node, git, python3 or the morning worker
#      is not on this machine, so nothing was measured either way; with
#      --real, also: no `claude` binary, or `claude auth status` is not 0
#   2  usage — an argument this script does not know, or --hosted with --real
#      (never read as a run)
#
# Without --real: touches nothing outside its own mktemp directory. Never
# contacts a hosted plane: the handlers' outbound fetch is refused and counted,
# the database is a unix socket, the worker's api base is 127.0.0.1, and the
# plane's SITE_URL is a loopback office nothing serves (set below). With
# --real the plane is just as local; the exceptions are the two named above.
set -uo pipefail

# THIS GATE'S OWN `node --test` RUNS MUST BE TOP-LEVEL RUNS. Node's test runner
# exports NODE_TEST_CONTEXT to every child, and a `node --test` that inherits
# `NODE_TEST_CONTEXT=child-v8` reports to a parent that is not there and exits
# 0 on a red test (the defect packages/stwin/src/command.js childEnv strips for
# the verifier, measured 2026-08-21). This script is run BY node:test in the
# root suite, so the fixture's base check below (`npm test` must be red) read
# a red test as green and refused every run with "the fixture's test passes at
# base" — measured 2026-11-16 as a non-root account, the first run that got a
# cluster that far. Cleared here, once, so no check below inherits it.
while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep -E '^NODE_TEST_')

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

not_measured() {
  echo "? NOT_MEASURED — $1"
  echo "  Nothing about the stranger's journey was observed. Exit 3."
  exit 3
}

REAL=0
HOSTED=0
for arg in "$@"; do
  case "$arg" in
    --real) REAL=1 ;;
    --hosted) HOSTED=1 ;;
    *) echo "✗ unknown argument: $arg — the only two are --real and --hosted. Exit 2 (usage; nothing ran)."; exit 2 ;;
  esac
done
if [ "$REAL" = 1 ] && [ "$HOSTED" = 1 ]; then
  echo "✗ --hosted and --real together: the hosted gate runs the scripted executor only. Exit 2 (usage; nothing ran)."
  exit 2
fi

# --real: is there a `claude`, and can it authenticate? Asked FIRST — before
# Homebrew is put on PATH and before a cluster is built — on the caller's own
# PATH, then where Claude Code's installer puts it ($HOME/.local/bin, which is
# also where morning's `which` looks). Bounded: `claude` that hangs is a "no".
CLAUDE_BIN=""
if [ "$REAL" = 1 ]; then
  CLAUDE_BIN="$(command -v claude 2>/dev/null || true)"
  if [ -z "$CLAUDE_BIN" ] && [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/claude" ]; then
    CLAUDE_BIN="$HOME/.local/bin/claude"
  fi
  [ -n "$CLAUDE_BIN" ] || not_measured "--real: no \`claude\` binary on PATH or in \$HOME/.local/bin — a real executor cannot be run here"
  # Asked in the posture the worker will have: a fresh home whose only entry
  # is the keychain link (macOS), the operator's user name, a cleared env.
  probe_home="$(mktemp -d "${TMPDIR:-/tmp}/st-claude-probe-XXXXXX")"
  if [ "$(uname -s)" = Darwin ] && [ -d "$HOME/Library/Keychains" ]; then
    mkdir -p "$probe_home/Library" && ln -s "$HOME/Library/Keychains" "$probe_home/Library/Keychains"
  fi
  probe_user="${USER:-$(id -un)}"
  env -i PATH="$PATH" HOME="$probe_home" USER="$probe_user" LOGNAME="$probe_user" DISABLE_AUTOUPDATER=1 \
    "$CLAUDE_BIN" auth status >/dev/null 2>&1 &   # never printed: it names the account
  probe_pid=$!
  # The guard's own output goes nowhere: an orphaned `sleep` holding this
  # script's stdout would keep a caller reading it waiting the full 30s.
  ( sleep 30; kill -9 "$probe_pid" 2>/dev/null ) >/dev/null 2>&1 &
  probe_guard=$!
  wait "$probe_pid"; probe_rc=$?
  kill "$probe_guard" 2>/dev/null; wait "$probe_guard" 2>/dev/null
  rm -rf "$probe_home"   # the link only; rm -rf does not follow it
  [ "$probe_rc" = 0 ] || not_measured "--real: \`$CLAUDE_BIN auth status\` exited $probe_rc from a fresh home lent only the keychain link — Claude Code cannot authenticate as $probe_user that way"
  echo "   --real    claude at $CLAUDE_BIN answers \`auth status\` with 0 from a fresh home lent only the keychain link (its output is not shown)"
fi

# Homebrew's postgres and deno, where this machine keeps them.
[ -d /opt/homebrew/bin ] && PATH="/opt/homebrew/bin:$PATH"
export PATH
for tool in deno node psql initdb pg_ctl git python3 npm shasum; do
  command -v "$tool" >/dev/null 2>&1 || not_measured "$tool is not on PATH"
done
MORNING_BIN="$ROOT/packages/morning/bin/morning.js"
[ -f "$MORNING_BIN" ] || not_measured "no morning worker at $ROOT/packages/morning/bin/morning.js"
MORNING_BIN="$(cd "$(dirname "$MORNING_BIN")" && pwd)/morning.js"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/st-stranger-journey-XXXXXX")"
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
  exit 1
fi
tail -n 1 "$mig_log" | sed 's/^/   /'
[ -f "$CLUSTER_ENV" ] || { echo "✗ the migration gate passed but handed over no cluster. Exit 1."; exit 1; }
# shellcheck disable=SC1090
. "$CLUSTER_ENV"
export ST_PG_SOCK ST_PG_PORT ST_PG_DB
enc="$(psql -h "$ST_PG_SOCK" -p "$ST_PG_PORT" -U postgres -d "$ST_PG_DB" -At -c 'show server_encoding')"
[ "$enc" = "UTF8" ] || { echo "✗ CANNOT GRADE — server_encoding=$enc, not UTF8 (see local-plane-check.sh). Exit 3."; exit 3; }

# ── THE STRANGER'S REPOSITORY: a local bare repo the founder does not own ───
#
# The layout is what morning's bundled scripted participant fixes (`divide()`
# in src/math.py must raise on zero) and what the repo-tests bar demands: a
# package.json `scripts.test` this machine's vocabulary names, and tests under
# tests/ that the guard can see. One test fails at base; the fix is one line.
# The origin path ends in stranger-co/ledger.git, which morning reads as the
# repo identity `stranger-co/ledger` (morning/lib/repo.js resolveRepoIdentity).
#
# WHY `node --test` AND NOT `python3 -m unittest`. repo-tests carries the repo's
# test command as `npm test` (morning/lib/repo-tests.js), so the verifier reads
# the base's `scripts.test` through its allowlist (packages/stwin/src/exam.js).
# Since 726e1e81 (U1, maintainer decision 2026-11-05) `python3 -m unittest
# discover` is allowed only when a check names it directly — "not from an npm
# script" — and graded INCONCLUSIVE otherwise, so the seed this gate shipped
# with could never reach PASS (measured 2026-11-13: step 5 RED, INCONCLUSIVE ->
# ABANDONED). `node --test` from `npm test` is on that allowlist by
# construction and is what a stranger's package.json most often says. The code
# under test stays src/math.py because that is the one file the scripted
# participant edits; the test reaches it through `python3 -I`, which keeps the
# checkout off sys.path until the test appends it after the standard library.
seed="$WORK/seed/ledger"
mkdir -p "$seed/src" "$seed/tests" "$WORK/remotes/stranger-co"
cat >"$seed/package.json" <<'JSON'
{
  "name": "ledger",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test"
  }
}
JSON
printf '.stwin/\n__pycache__/\n*.pyc\n.morning-scratch\n.sessiontwin*\nnode_modules/\n' >"$seed/.gitignore"
: >"$seed/src/__init__.py"
cat >"$seed/src/math.py" <<'PY'
"""Basic math helpers for the ledger."""

def divide(a, b):
    return a / b
PY
cat >"$seed/tests/math.test.js" <<'JS'
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Calls src/math.py's divide(a, b); prints the result, or the exception's type.
function divide(a, b) {
  const code = [
    "import sys",
    `sys.path.append(${JSON.stringify(ROOT)})`,
    "from src.math import divide",
    "try:",
    `    print(repr(divide(${a}, ${b})))`,
    "except Exception as e:",
    "    print(type(e).__name__)",
  ].join("\n");
  const r = spawnSync("python3", ["-I", "-c", code], { encoding: "utf8" });
  assert.equal(r.status, 0, `python3 did not run: ${r.error?.message || r.stderr}`);
  return r.stdout.trim();
}

test("divide: normal", () => {
  assert.equal(divide(10, 2), "5.0");
});

test("divide: zero raises ValueError", () => {
  assert.equal(divide(1, 0), "ValueError");
});
JS
gitq() { GIT_AUTHOR_NAME="Stranger Co" GIT_AUTHOR_EMAIL="owner@stranger-co.test" \
         GIT_COMMITTER_NAME="Stranger Co" GIT_COMMITTER_EMAIL="owner@stranger-co.test" git "$@"; }
gitq -C "$seed" init -q -b main && gitq -C "$seed" add -A && gitq -C "$seed" commit -q -m "ledger: divide" \
  && gitq clone -q --bare "$seed" "$WORK/remotes/stranger-co/ledger.git" \
  || { echo "✗ could not build the stranger's fixture repository. Exit 1."; exit 1; }
# Red at base, and red for the RIGHT reason: the normal case passes and only the
# zero case fails. A test that cannot start (no python3, a syntax error) would
# also be red, and a mission on it would prove nothing either.
if (cd "$seed" && npm test --silent >/dev/null 2>&1); then
  echo "✗ the fixture's test passes at base — a mission on it would prove nothing. Exit 1."
  exit 1
fi
# The normal case must be SEEN to pass, by name: node exits 0 when the name
# pattern matches no test at all (`# pass 1` for the file, nothing run), so the
# exit code alone stops checking the day the test is renamed. The TAP line
# `ok N - divide: normal` is what differs between "ran and passed" and "never
# ran"; `not ok` does not match it.
normal_tap="$(cd "$seed" && node --test --test-reporter=tap --test-name-pattern='divide: normal' 2>&1)"
normal_rc=$?
if [ "$normal_rc" != 0 ] || ! grep -Eq '^[[:space:]]*ok [0-9]+ - divide: normal$' <<<"$normal_tap"; then
  echo "✗ the fixture's normal case did not pass at base (exit $normal_rc; no \`ok N - divide: normal\` line) — its harness is broken or the test is gone, not its code. Exit 1."
  exit 1
fi
echo "   fixture   stranger-co/ledger — a bare repo under $WORK/remotes; its test is red at base"

export ST_JOURNEY_WORK="$WORK" ST_JOURNEY_MORNING_BIN="$MORNING_BIN" ST_JOURNEY_PATH="$PATH"
# THE OFFICE. The plane has had no built-in site since 2026-10-24
# (supabase/functions/_shared/site-origin.ts): with SITE_URL unset, the invite
# (step 1) and the Mac's pairing link (step 3) are refused 503
# site_url_not_configured, as they must be, and this gate was red at step 1 for
# the rig's reason, not the product's. The plane is given a loopback office on
# the port `npm run selfhost` serves its office on (scripts/selfhost/lib.mjs).
# Nothing here serves or fetches it: journey.js checks that the links the plane
# builds land on it and never follows them, and refuses to start on any SITE_URL
# that is not loopback http. Whatever SITE_URL the caller had is replaced, so a
# hosted origin in their shell never reaches the handlers.
export SITE_URL="http://127.0.0.1:8787"
echo "   office    $SITE_URL — the plane's SITE_URL; loopback, not served, its links checked and never followed"
if [ "$REAL" = 1 ]; then
  export ST_JOURNEY_REAL=1 ST_JOURNEY_CLAUDE_BIN="$CLAUDE_BIN" ST_JOURNEY_REAL_HOME="$HOME" \
    ST_JOURNEY_REAL_USER="${USER:-$(id -un)}"
else
  unset ST_JOURNEY_REAL ST_JOURNEY_CLAUDE_BIN ST_JOURNEY_REAL_HOME ST_JOURNEY_REAL_USER
fi
if [ "$HOSTED" = 1 ]; then
  export ST_JOURNEY_HOSTED=1
else
  unset ST_JOURNEY_HOSTED
fi
rc=0
deno run \
  --allow-read --allow-write --allow-env --allow-run --allow-net=127.0.0.1 \
  --no-check \
  --config "$ROOT/test/harness/stranger-journey/deno.json" \
  "$ROOT/test/harness/stranger-journey/journey.js" || rc=$?
exit "$rc"
