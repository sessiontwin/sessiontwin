#!/usr/bin/env bash
#
# Can a secret enter this repository?
#
# NOTHING IN THIS REPOSITORY ASKED THAT QUESTION UNTIL 2026-08-30. The nearest
# thing, `npm run check-secrets`, asks the opposite one — it verifies that the
# PRODUCTION secrets are SET, which is a fact about the deployment target, not
# about this tree. A tree can have every production secret correctly configured
# and a private key sitting in a file, and every gate here would be green.
#
# ── THE SURFACE, CORRECTED 2026-08-30 ───────────────────────────────────────
#
# The first version of this file asked a different question — "is there a
# secret on this disk" — by scanning the working tree (`gitleaks dir "$ROOT"`).
# The first real run, the day gitleaks was installed, measured what that costs:
#
#     167 findings, exit 1, 872,125,132 bytes scanned in 3m29s
#     164 generic-api-key + 3 jwt, across 29 distinct files
#
# 164 of those 167 sat in paths git can never take: `graphify-out/cache/`
# (a build cache of file digests), `dist/assets/` (Vite output), `.env.local`,
# and dead fleet worktrees under `.stwin/fleet/worktrees/**/.stwin.stranded-*`
# — snapshots of runs that ended 2026-08-17. All four roots are gitignored;
# `git check-ignore` says so for each. The 3 `jwt` hits were the Supabase ANON
# key, public by design, on a plane whose RLS was verified the same day by
# `npm run check:migrations` across 28 tables.
#
# So the gate was PERMANENTLY RED for reasons no change to the product could
# ever fix. That is not a strict gate, it is a dead one — rule 13 in a new
# costume. A check nobody can ever make green is a check everybody learns to
# skip, and the one finding that mattered would have been line 87 of a wall
# of 167.
#
# THE FIX IS THE SURFACE, NOT THE THRESHOLD. Nothing was allowlisted to get
# here; `.gitleaks.toml` got SMALLER in the same change, not larger. The old
# question was unanswerable. This one is answerable, and the content that can
# enter the repository is exactly two lists, both produced by git's own ignore
# machinery rather than by a list kept here:
#
#     git ls-files                              tracked — already in the repo
#     git ls-files --others --exclude-standard  untracked and NOT ignored:
#                                               one `git add` away from being in
#
# The second list is the one worth having. A key in a brand-new file is the
# only key you can still stop.
#
# WHAT THIS GATE DOES NOT ANSWER. History. A secret committed last month and
# deleted last week is invisible here and this gate will still exit 0. That is
# NOT_MEASURED, not clean. The command that asks it is `gitleaks git "$ROOT"`,
# and it is a different gate with a different remedy (rotate, then rewrite
# history) — deliberately not folded into this one, because a finding you
# cannot fix by editing a file is precisely how the previous version died.
#
# ── MEASURED GITLEAKS BEHAVIOUR, 8.30.1, 2026-08-30 ─────────────────────────
#
# Every line below rests on behaviour that was RUN, not on what a flag is
# called. That distinction is not academic here: THE FIRST ATTEMPT AT THIS FIX
# WAS WRONG AND MEASURED AS WRONG. It built the correct file list and passed
# all 1141 paths to `gitleaks dir` as arguments, on the reasonable assumption
# that a CLI which accepts a path accepts paths. Result: 167 findings and
# 872 MB scanned — byte for byte the bug it was replacing. The report named 28
# files that were never in the list. Reading the finding COUNT would have hidden
# that; reading the finding PATHS is what caught it.
#
#   MEASURED  `gitleaks dir` takes EXACTLY ONE path. Extra arguments are
#             silently discarded — no error, no warning — and it scans the
#             CURRENT DIRECTORY instead. Proof: from a directory holding one
#             planted key, naming two valid absolute files elsewhere scanned
#             29 bytes and reported the cwd's file, neither named one.
#
#   MEASURED  `--` is not a path separator either; it is swallowed and the
#             same cwd fallback happens.
#
#   MEASURED  With NO path argument it scans the cwd, and in an empty one
#             prints "no leaks found" and exits 0. An empty surface is a FALSE
#             GREEN, so an empty list is a refusal below.
#
#   MEASURED  `gitleaks dir` has no gitignore support of any kind — no flag,
#             no default. It read `.env.local`, `dist/`, `.stwin/` and
#             `graphify-out/` while `git check-ignore` reported all four
#             ignored. The ignore semantics MUST come from git, and they do.
#
# ONE PATH IS THE ONLY SAFE SHAPE, so the surface is assembled into one
# directory and that directory is the single argument. The staging directory is
# built from HARD LINKS: the repo and $TMPDIR are the same APFS volume here
# (both dev 16777234), so no file content is copied and gitleaks reads the very
# inodes the repository holds. Where hard-linking cannot work — another volume,
# another machine, CI — it falls back to a copy, and for a tracked file that has
# been deleted from the working tree it falls back to the INDEX content via
# `git cat-file`, because that content is still in the repository.
#
# The staging directory is a second list answering the same question as the
# first, which is the shape of the defect at `stwin/hooks/lib.mjs:2432` — one
# door locked, the other not. So the two are COMPARED, three ways: files git
# listed, entries this script placed, and an independent `find` recount. Any
# disagreement is a refusal, never a scan of whatever happened to land.
#
# ── THE ONE RULE THIS SCRIPT EXISTS TO OBEY ─────────────────────────────────
#
# A scanner that silently skips is worse than no scanner, because it licenses
# the commit (`stwin/CLAUDE.md` rule 13). The overwhelmingly likely way this
# gate dies is not a bug — it is a machine without the binary, where
# `gitleaks ... || true` or a missing-binary `exit 0` turns "we did not look"
# into "we looked and it was clean". So: if gitleaks is not installed this
# script EXITS 1 and says so. There is no `|| true` anywhere in this file, and
# there must never be one.
#
# THREE STATES, NEVER TWO — the shape `check-folder-docs.sh:14-21` requires,
# because "clean" and "not scanned" are different sentences:
#
#   exit 0   scanned, no findings
#   exit 1   scanned, findings — or the scanner is not installed at all
#   exit 2   the scanner ran and could not complete, or the surface could not
#            be established or verified. NOT a clean repository; an unmeasured
#            one.
#
# gitleaks returns 1 both for "leaks found" and for its own fatal errors, which
# would collapse states 1 and 2 into one. `--exit-code` is set to a distinct
# value below precisely so the two can be told apart.
#
#   sessiontwin/ $ npm run check:leaks
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$ROOT/.gitleaks.toml"

# Distinct from 1 so that "found a secret" can never be confused with "the
# scanner fell over". Any value that is not 0 and not this is state 3.
LEAK_EXIT=7

# The report is written OUTSIDE the repository on purpose: a report inside
# $ROOT would be a fresh untracked, un-ignored file — part of the very surface
# this gate scans — and a redacted finding echoed back as a new finding is a
# gate arguing with itself.
REPORT="${TMPDIR:-/tmp}/gitleaks-sessiontwin-$$.json"
LIST="${TMPDIR:-/tmp}/gitleaks-sessiontwin-filelist-$$"
STAGE=""
cleanup() {
  rm -f "$LIST"
  if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then rm -rf "$STAGE"; fi
}
trap cleanup EXIT

echo ""
echo "check-leaks — secret scan of what can enter the repository"
echo "========================================"
echo "  repo:   $ROOT"

# ── the binary ────────────────────────────────────────────────────────────
if ! command -v gitleaks >/dev/null 2>&1; then
  echo "  ✗ gitleaks not installed" >&2
  echo "" >&2
  echo "  This is a REFUSAL, not a skip. Nothing has been scanned, and this" >&2
  echo "  gate will not report a surface it did not read as clean." >&2
  echo "" >&2
  echo "  The way out (one-time, founder's terminal):  brew install gitleaks" >&2
  echo "" >&2
  exit 1
fi

# ── the config ────────────────────────────────────────────────────────────
# Passed explicitly rather than left to auto-discovery. If the file is renamed
# or moved, gitleaks would otherwise fall back to its built-in defaults and the
# scan would keep printing green while every deliberate allowlist decision in
# it had silently stopped applying.
if [ ! -f "$CONFIG" ]; then
  echo "  ✗ missing $CONFIG — the allowlist is part of this gate, and a scan" >&2
  echo "    without it is a different scan than the one that was reviewed." >&2
  exit 2
fi

echo "  config: $CONFIG"
echo "  version: $(gitleaks version 2>/dev/null || echo unknown)"

cd "$ROOT"

# ── the surface: git decides what is ignored, nothing here does ───────────
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "  ✗ $ROOT is not a git repository. The surface of this gate is 'what" >&2
  echo "    git can take', and without git there is no such set. Nothing was" >&2
  echo "    scanned." >&2
  exit 2
fi

# If this script is ever moved so that $ROOT is a SUBDIRECTORY of the repo,
# `git ls-files` would quietly list that subtree only, and this gate would go
# on printing green about a fraction of the repository.
TOPLEVEL="$(cd "$(git rev-parse --show-toplevel)" && pwd -P)"
if [ "$TOPLEVEL" != "$(pwd -P)" ]; then
  echo "  ✗ $ROOT is not the repository root ($TOPLEVEL is). A scan rooted" >&2
  echo "    below the top level covers a subtree and reports it as the whole" >&2
  echo "    repository. Nothing was scanned." >&2
  exit 2
fi

git_status=0
{ git ls-files -z && git ls-files -z --others --exclude-standard; } > "$LIST" || git_status=$?
if [ "$git_status" -ne 0 ]; then
  echo "  ✗ could not list the repository's files (git exit $git_status)." >&2
  echo "    The surface is unknown, so nothing was scanned." >&2
  exit 2
fi

# ── assemble the surface into the one path gitleaks will accept ──────────
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/gitleaks-sessiontwin-surface-XXXXXX")"

COUNT=0
LINKED=0
COPIED=0
FROM_INDEX=0
FAILED=""
FAILED_N=0
while IFS= read -r -d '' f; do
  COUNT=$((COUNT + 1))
  case "$f" in
    */*)
      d="$STAGE/${f%/*}"
      if [ ! -d "$d" ] && ! mkdir -p "$d" 2>/dev/null; then
        FAILED_N=$((FAILED_N + 1)); FAILED="$FAILED
      $f (could not create its directory)"
        continue
      fi
      ;;
  esac
  if ln "$ROOT/$f" "$STAGE/$f" 2>/dev/null; then
    LINKED=$((LINKED + 1))
  elif cp -p "$ROOT/$f" "$STAGE/$f" 2>/dev/null; then
    COPIED=$((COPIED + 1))
  elif git cat-file blob ":$f" > "$STAGE/$f" 2>/dev/null; then
    # Tracked, but deleted from the working tree. The content is still in the
    # repository, so it is still in this gate's question.
    FROM_INDEX=$((FROM_INDEX + 1))
  else
    rm -f "$STAGE/$f"
    FAILED_N=$((FAILED_N + 1)); FAILED="$FAILED
      $f"
  fi
done < "$LIST"

# Measured: with no path argument gitleaks scans the cwd and, finding nothing,
# exits 0. An empty surface must never reach it — that is the false green this
# whole rewrite exists to avoid.
if [ "$COUNT" -eq 0 ]; then
  echo "  ✗ git lists no files to scan. A scan of nothing exits 0 and means" >&2
  echo "    nothing; this gate will not spend that as a PASS." >&2
  exit 2
fi

if [ "$FAILED_N" -ne 0 ]; then
  echo "  ✗ $FAILED_N of $COUNT file(s) could not be staged for scanning." >&2
  echo "    A partial scan reported as a clean one is the failure this gate" >&2
  echo "    exists to prevent, so nothing was scanned:$FAILED" >&2
  echo "" >&2
  exit 2
fi

PLACED=$((LINKED + COPIED + FROM_INDEX))
if [ "$PLACED" -ne "$COUNT" ]; then
  echo "  ✗ git listed $COUNT files and $PLACED were staged. These two numbers" >&2
  echo "    answer the same question and disagree, so the surface is unknown." >&2
  echo "    Nothing was scanned." >&2
  exit 2
fi

# An independent recount, not a running total kept by the loop above. If the
# loop's arithmetic is wrong, this is what says so.
ACTUAL="$(find "$STAGE" -type f | wc -l | tr -d ' ')"
if [ "$ACTUAL" -ne "$COUNT" ]; then
  echo "  ✗ git listed $COUNT files; the staged surface holds $ACTUAL. Nothing" >&2
  echo "    was scanned, because the thing about to be scanned is not the thing" >&2
  echo "    that was asked for." >&2
  exit 2
fi

echo "  surface: $COUNT files git tracks or would accept"
echo "           gitignored paths are excluded by git, not by an allowlist"
if [ "$FROM_INDEX" -ne 0 ]; then
  echo "           $FROM_INDEX read from the index (tracked, absent from the working tree)"
fi
if [ "$COPIED" -ne 0 ]; then
  echo "           $COPIED copied rather than hard-linked (different volume)"
fi

# `.gitleaksignore` suppresses findings by fingerprint, from a file no reviewer
# of .gitleaks.toml has necessarily seen. It is not forbidden; it is never
# silent.
if [ -f "$ROOT/.gitleaksignore" ]; then
  echo "  ! $ROOT/.gitleaksignore is present and suppresses findings by"
  echo "    fingerprint. It is a second allowlist and it is in force."
fi

# One path, as measured. The cwd is the staging directory, so that even the
# discarded-arguments fallback would scan the intended surface rather than
# something else.
status=0
( cd "$STAGE" && gitleaks dir . \
    --config "$CONFIG" \
    --redact \
    --no-banner \
    --exit-code "$LEAK_EXIT" \
    --report-format json \
    --report-path "$REPORT" ) || status=$?

# ── the verdict ───────────────────────────────────────────────────────────
if [ "$status" -eq 0 ]; then
  echo "  ✓ no secrets in the $COUNT files that can enter the repository"
  echo "    (history NOT_MEASURED — see the header; this is not 'the repo is clean')"
  rm -f "$REPORT"
  echo ""
  exit 0
fi

if [ "$status" -eq "$LEAK_EXIT" ]; then
  count="$(grep -o '"RuleID"' "$REPORT" 2>/dev/null | wc -l | tr -d ' ')"
  echo "  ✗ SECRETS FOUND IN COMMITTABLE CONTENT (${count:-unknown} finding(s))" >&2
  echo "    redacted report: $REPORT" >&2
  echo "    paths in it are relative to $ROOT" >&2
  echo "" >&2
  echo "    Every one of these is in a file git tracks or would accept, so" >&2
  echo "    every one of them is fixable by editing a file." >&2
  echo "" >&2
  echo "    Triage means proving each finding is not a live credential, one at" >&2
  echo "    a time. It does not mean adding its directory to .gitleaks.toml." >&2
  echo "    If one of these is real: rotate it first, then remove it." >&2
  echo "" >&2
  exit 1
fi

echo "  ✗ SCANNER FAILED (gitleaks exit $status) — the surface is UNSCANNED" >&2
echo "    This is not a clean repository. It is one nobody looked at." >&2
echo "" >&2
exit 2
