#!/usr/bin/env bash
# CI preflight: refuse to run as root, and give the job a short TMPDIR.
#
# Run by .github/workflows/ci.yml AFTER the canary and test steps. This script
# is repository code, and whatever repository code writes to $GITHUB_ENV is
# loaded into every later step's own shell (an LD_PRELOAD there is beyond
# what any check inside that step can see), so it runs after the verdict, as
# defence in depth against a mistake here (M9, 2026-10-21). That is not a
# defence against a hostile commit: see THREAT MODEL in ci.yml, which says CI
# cannot and does not defend against one. A job running as root still fails,
# here.
# test/a-suite-only-the-author-ran-is-not-ci.test.js executes this file
# against a fake `id` and holds the workflow to calling it there.
#
# Root: GitHub-hosted runners run steps as the unprivileged `runner` user, and
# so does every machine morning is installed on. Root bypasses file
# permissions, so a test that relies on a denied write passes or fails for the
# wrong reason. A job moved to a container or a self-hosted runner that runs as
# uid 0 must fail here rather than pass on a verdict taken under the wrong
# identity. An `id` that prints nothing or garbage is "cannot tell", not "not
# root", and is refused too.
#
# TMPDIR: macOS runners hand out /var/folders/…/T/, and the stwin participant
# channel binds a unix socket under a temp home; a socket path longer than
# sun_path (104 bytes on macOS) cannot be bound. The directory is probed, not
# assumed, and written to $GITHUB_ENV so it holds for every later step (now
# only vendor:check: the verdict steps make their own). Without
# $GITHUB_ENV the TMPDIR would silently not reach those steps, so that refuses.
# The canary and test steps inherit nothing from $GITHUB_ENV (they run the
# suite under `env -i`), and do not use this directory either: a path every
# step can predict is a path an earlier step can fill first. Each makes its
# own with `mktemp -d /tmp/mci.XXXXXX`, no longer than this one, and the
# grader holds it to that length.
set -eo pipefail

uid=$(id -u) || uid=""
case "$uid" in
  '' | *[!0-9]*)
    echo "::error::id -u printed '$uid', not a uid; cannot tell whether this job runs as root"
    exit 1
    ;;
  0)
    echo "::error::this job is running as root (uid 0); its verdict would not be the one a user's machine gives"
    exit 1
    ;;
esac

if [ -z "${GITHUB_ENV:-}" ]; then
  echo "::error::GITHUB_ENV is not set; the short TMPDIR could not reach the steps after this one"
  exit 1
fi

d=/tmp/morning-ci
mkdir -p "$d"
probe=$(mktemp -d "$d/probe.XXXXXX")
rmdir "$probe"
echo "TMPDIR=$d" >> "$GITHUB_ENV"
echo "running as uid $uid ($(id -un 2>/dev/null || echo '?')); TMPDIR=$d"
