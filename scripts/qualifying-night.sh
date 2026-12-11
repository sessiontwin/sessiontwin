#!/usr/bin/env bash
# Delegate to monorepo Gate-1 script (subscription-preferring).
#
# THIS SCRIPT'S TARGET IS NOT IN THIS REPOSITORY, and until 2026-09-18 it did
# not say so — it computed a path two directories above its own checkout and
# `exec`d whatever was there.
#
# MEASURED in the clean detached worktree `stwin/src/verify.js:16` builds to
# grade committed work (`git worktree add --detach <tmp> HEAD`):
#
#     $ bash scripts/qualifying-night.sh
#     bash: /tmp/scripts/qualifying-night.sh: No such file or directory
#     exit 127
#
# Two separate defects in one line, and the second is the serious one.
#
#   1. The reader is told a file is missing and given no idea WHICH repository
#      was supposed to hold it or why it is not there. Exit 127 from bash is not
#      this gate refusing; it is this gate dying.
#
#   2. `ROOT` is the parent of the checkout, and NOTHING CONSTRAINED WHAT THAT
#      PARENT IS. Checked out at `/home/user/sessiontwin` it is the monorepo, as
#      intended. Checked out at `/tmp/<anything>` — which is exactly where the
#      verifier puts it, every time it runs — it is `/tmp`, and this line would
#      have `exec`d `/tmp/scripts/qualifying-night.sh` with whatever arguments it
#      was given, on a world-writable directory, had a file been sitting there.
#      The delegate trusted a location outside every boundary it controls, and
#      the only reason nothing happened is that nobody had put a file there.
#
# So the target is now identified before it is run, and a target that is not
# where this repository's own layout says it should be is a REFUSAL that names
# what is missing — never an exec, and never a bare 127.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
TARGET="$ROOT/scripts/qualifying-night.sh"

# The monorepo is identified by something only the monorepo has, not by being
# two levels up. `accept.sh` is the workspace's own acceptance gate and lives
# nowhere else; `cycle-lock.sh` is its folder lock. Requiring both means a bare
# parent directory that happens to contain a `scripts/` folder cannot be
# mistaken for the workspace this delegate is written against.
if [ ! -f "$ROOT/accept.sh" ] || [ ! -f "$ROOT/cycle-lock.sh" ]; then
  echo "qualifying-night: REFUSED — $ROOT is not the monorepo this delegate targets." >&2
  echo "  This script only forwards to the workspace Gate-1 script at <workspace>/scripts/qualifying-night.sh," >&2
  echo "  and it identifies the workspace by its own accept.sh and cycle-lock.sh, neither of which is at $ROOT." >&2
  echo "  A clean detached worktree of this repository has no parent workspace, so there is nothing to forward to;" >&2
  echo "  run it from a checkout that sits inside the monorepo. Nothing was run and no gate was passed." >&2
  exit 2
fi

if [ ! -f "$TARGET" ]; then
  echo "qualifying-night: REFUSED — the workspace is at $ROOT but $TARGET does not exist." >&2
  echo "  Nothing was run and no gate was passed." >&2
  exit 2
fi

exec bash "$TARGET" "$@"
