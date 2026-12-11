#!/usr/bin/env bash
# Build the demo's scratch repository from the pristine fixture.
#
# `demo/fixture/` is committed and never executed against. `demo/repo/` is
# gitignored, rebuilt here, and mutated freely by every run. Keeping those two
# apart is not tidiness: when the scratch repo was the tracked one, an ordinary
# `git add -A` after a demo committed the *finished* migration, every local
# check still passed, and only a clean clone could see the breakage.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/fixture"
REPO="${1:-$HERE/repo}"

# Refuse to delete a directory this script did not create.
#
# `demo/unattended.sh` honours an inherited STWIN_REPO, and the line below is a
# plain `rm -rf` on it — so running the demo, or `npm test`, from a shell that
# exports STWIN_REPO would delete that repository. Scratch trees created here are
# marked; anything under demo/ is ours by construction; anything else must prove it.
#
# "Under demo/" is decided on the *resolved* path. `case "$REPO" in "$HERE"/*)`
# compares the literal string, so `$HERE/../../my-project` matched the
# ours-by-construction branch: the marker check never ran, nothing was printed,
# and the directory was deleted and replaced with the fixture. A symlink placed
# under demo/ pointing outside did the same thing. Both are string-equal to a path
# we own and neither is one.
abspath() {
  if [ -d "$1" ]; then ( cd "$1" && pwd -P )
  else
    d="$(dirname "$1")"; b="$(basename "$1")"
    if [ -d "$d" ]; then printf '%s/%s\n' "$( cd "$d" && pwd -P )" "$b"
    else printf '%s\n' "$1"; fi
  fi
}
HERE_R="$(abspath "$HERE")"
REPO_R="$(abspath "$REPO")"
case "$REPO_R" in
  "$HERE_R"/*) ;;                                # demo/repo, demo/twin-repo — ours
  *)
    if [ -e "$REPO_R" ] && [ ! -f "$REPO_R/.stwin-demo-scratch" ]; then
      echo "bootstrap: refusing to delete $REPO — it was not created by this script" >&2
      echo "  (a demo scratch repo carries a .stwin-demo-scratch marker)" >&2
      exit 1
    fi
    ;;
esac
# Everything below operates on the resolved path, so a symlink is never followed
# out of the tree we just proved we own.
REPO="$REPO_R"

rm -rf "$REPO"
mkdir -p "$REPO"
touch "$REPO/.stwin-demo-scratch"
# -a would copy nothing extra here, but be explicit about what is excluded.
(cd "$SRC" && tar --exclude=.git --exclude=.stwin --exclude=node_modules -cf - .) | (cd "$REPO" && tar -xf -)
# The fixture's ignore file is committed as `gitignore`, because npm drops every
# `.gitignore` from a published tarball. Without it the scratch repo's first
# `git add -A` would commit `.stwin/` into its own baseline.
mv "$REPO/gitignore" "$REPO/.gitignore"

cd "$REPO"
git init -q
git config user.email "demo@example.invalid"
git config user.name  "demo"
git config commit.gpgsign false
git add -A
git commit -q -m "billing service, before the Buffer migration"
git tag -f baseline >/dev/null

echo "  fixture initialised — $(node --test tests/token.test.mjs tests/queue.test.mjs 2>&1 | awk '/^# (pass|fail) /{printf "%s%s %s", sep, $3, $2; sep=", "}'), $(grep -rl 'new Buffer(' src | wc -l | tr -d ' ') files still calling new Buffer()"
