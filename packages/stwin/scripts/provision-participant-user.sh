#!/usr/bin/env bash
# Provision the isolated participant account.
#
# WHY THIS FILE EXISTS. Nine places in this codebase name
# `scripts/provision-participant-user.sh` as the authoritative procedure —
# src/participant-isolate.js:68,219,290,364,382,506, hooks/lib.mjs:2394,
# demo/unattended.sh, and two attack tests. It had never existed, in the working
# tree or anywhere in git history. So the account on the authoring machine was
# provisioned by hand and the grants could not be reviewed, reproduced, or
# audited. Provisioning that lives only in prose is not provisioning.
#
# WHAT ISOLATION IS FOR. The participant is an LLM agent running with tools. It
# must not be able to read the founder's secrets — above all
# ~/.stwin/keys/ledger-hmac, because an agent holding the ledger signing key can
# forge its own ledger and the verifier's whole claim collapses. Running it as a
# separate uid is what makes that a boundary rather than a promise.
#
# ── THE ONE RULE THIS SCRIPT WILL NOT BREAK ─────────────────────────────────
#
# sudo is granted in ONE direction only: founder -> agent, so the founder can
# drop privilege to launch. The reverse is never granted. `hooks/lib.mjs:2429`
# attempts `sudo -n -H -u <founder>` from inside the participant and its comment
# asks ops to allow it — DO NOT. Measured 2026-08-16:
#
#     $ sudo -u stwin-agent sudo -n -u <operator> id
#     sudo: a password is required
#
# That refusal is the boundary working. Granting it would let the sandboxed
# agent act as the founder — strictly worse than the bug it would fix. The
# supported answer is the supervisor channel (src/participant-channel.js), where
# the worker proposes and the governor writes.
#
# Equally: this script never widens the founder's home. As
# test/attack/can-cursor-run-isolated.test.js puts it, that "dissolves the
# boundary in the act of satisfying it."
#
# ── WHAT IT DOES NOT DO ─────────────────────────────────────────────────────
#
# It does not move your repository, and isolation cannot work until you do.
# A repo under ~/Library/... sits behind your `drwxr-x---` home directory and
# `drwx------ ~/Library`; the agent has no traverse bit and cannot reach the
# working tree at all — with or without this account. Put governed checkouts
# somewhere world-traversable (macOS ships one: SHARED_DIR below). Step 3 of
# this script checks and tells you.
#
# Usage:  ./scripts/provision-participant-user.sh            # dry run, default
#         ./scripts/provision-participant-user.sh --apply    # make changes
#
# --apply needs admin and will prompt for your password. Read the dry run first.
set -euo pipefail

USER_NAME="${STWIN_DEFAULT_PARTICIPANT_USER:-stwin-agent}"
REAL_NAME="stwin participant"
SUDOERS_FILE="/etc/sudoers.d/stwin-participant"
# macOS paths, not anyone's home: the directory-service record dscl writes for
# the account, and the stock world-traversable directory macOS ships.
USER_RECORD="/Users/$USER_NAME"
SHARED_DIR="/Users/Shared"
APPLY=0
[ "${1:-}" = "--apply" ] && APPLY=1

FOUNDER="$(id -un)"
say() { printf '  %s\n' "$*"; }
step() { printf '\n▸ %s\n' "$*"; }
die() { printf 'provision-participant-user: %s\n' "$*" >&2; exit 1; }

# ── SEC-06, 2026-11-13: both names are pasted into a sudoers rule ────────────
#
#     $FOUNDER ALL=($USER_NAME) NOPASSWD: ALL
#
# and USER_NAME comes from the environment. Nothing checked it, so
# STWIN_DEFAULT_PARTICIPANT_USER=ALL wrote `<founder> ALL=(ALL) NOPASSWD: ALL`
# — passwordless root, which `visudo -c` parses OK — and `root` printed
# "exists" and wrote `(root)`. Ported from the workspace copy of this script
# (sessiontwin-workspace/scripts/provision-participant-user.sh, guarded there by
# a-nopasswd-rule-to-root.test.mjs). Guarded here by
# test/attack/a-nopasswd-rule-never-points-at-root.test.js.
#
# 1. The shape an account name can have. A leading %, #, +, ! or a space is a
#    sudoers group, comment, netgroup, negation or a second token.
# 2. In sudoers a word of capitals, digits and underscores that starts with a
#    capital is the keyword ALL or an alias defined elsewhere — never one account.
# 3. An account that already exists must be a service account this script could
#    have made: not uid 0, not gid 0, not the founder's uid, no login shell.
plain_name() {
  local what="$1" u="$2"
  [[ "$u" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]] || die "refusing $what '$u': not a plain account name"
  [[ ! "$u" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "refusing $what '$u': in sudoers that word is the keyword ALL or an alias name, not one account"
}
plain_name STWIN_DEFAULT_PARTICIPANT_USER "$USER_NAME"
plain_name "the founder account" "$FOUNDER"

shell_of() {
  local u="$1" s=""
  if command -v dscl >/dev/null 2>&1; then
    s="$(dscl . -read "/Users/$u" UserShell 2>/dev/null | awk '/^UserShell:/ {print $2; exit}' || true)"
  fi
  if [[ -z "$s" ]] && command -v getent >/dev/null 2>&1; then
    s="$(getent passwd "$u" 2>/dev/null | cut -d: -f7 || true)"
  fi
  printf '%s\n' "$s"
}

participant_is_unprivileged() {
  local agent="$1"
  id -u "$agent" >/dev/null 2>&1 || return 0
  local uid gid self shell
  uid="$(id -u "$agent")"; gid="$(id -g "$agent")"; self="$(id -u)"
  [[ "$uid" =~ ^[0-9]+$ ]] || die "REFUSED: cannot read a numeric uid for $agent (got '$uid')"
  [[ "$gid" =~ ^[0-9]+$ ]] || die "REFUSED: cannot read a numeric gid for $agent (got '$gid')"
  (( uid != 0 )) || die "REFUSED: $agent is uid 0. A NOPASSWD rule to it is passwordless root, not isolation."
  (( gid != 0 )) || die "REFUSED: $agent has primary gid 0. Not a participant account."
  [[ "$uid" != "$self" ]] || die "REFUSED: $agent is uid $uid, your own uid. That is not isolation."
  shell="$(shell_of "$agent")"
  case "$shell" in
    /usr/bin/false|/bin/false|/usr/sbin/nologin|/sbin/nologin|/usr/bin/nologin) ;;
    *) die "REFUSED: $agent already exists with login shell '${shell:-<unreadable>}'. This script grants NOPASSWD only to a service account with no login shell (the one it creates). Pick another STWIN_DEFAULT_PARTICIPANT_USER." ;;
  esac
}
run() {
  if [ "$APPLY" = "1" ]; then sudo "$@"; else printf '    would run: sudo %s\n' "$*"; fi
}

[ "$APPLY" = "1" ] || printf '\nDRY RUN — nothing will change. Re-run with --apply to make changes.\n'
printf '\nfounder: %s\nagent:   %s\n' "$FOUNDER" "$USER_NAME"

# ── 1. the account ──────────────────────────────────────────────────────────
step "OS account"
if id -u "$USER_NAME" >/dev/null 2>&1; then
  participant_is_unprivileged "$USER_NAME"
  say "exists (uid $(id -u "$USER_NAME"))"
else
  say "absent — will create a service account with no login shell and no password"
  # A free uid/gid in the service range. Deliberately not 5xx (real users).
  # The fallback is applied to the EMPTY RESULT, not to the pipeline's status:
  # `tail` exits 0 on no input, so `... | tail -1 || echo 300` never fell back,
  # and on a Mac with no account in 301-499 the substitution was empty and
  # NEXT_ID was 1 — the uid of `daemon`. The uid check in step 4 only compares
  # against the founder's, so it would have called that isolation.
  MAX_ID=$(dscl . -list /Users UniqueID 2>/dev/null | awk '$2 > 300 && $2 < 500 {print $2}' | sort -n | tail -1 || true)
  NEXT_ID=$(( ${MAX_ID:-300} + 1 ))
  if [ "$NEXT_ID" -le 300 ] || [ "$NEXT_ID" -ge 500 ]; then
    say "REFUSED — no free uid in the service range 301-499 (computed $NEXT_ID). Nothing was changed."
    exit 1
  fi
  if [ -n "$(dscl . -search /Users UniqueID "$NEXT_ID" 2>/dev/null || true)" ] \
     || [ -n "$(dscl . -search /Groups PrimaryGroupID "$NEXT_ID" 2>/dev/null || true)" ]; then
    say "REFUSED — uid/gid $NEXT_ID already belongs to an account or group. Nothing was changed."
    exit 1
  fi
  run dscl . -create "$USER_RECORD"
  run dscl . -create "$USER_RECORD" UserShell /usr/bin/false
  run dscl . -create "$USER_RECORD" RealName "$REAL_NAME"
  run dscl . -create "$USER_RECORD" UniqueID "$NEXT_ID"
  run dscl . -create "$USER_RECORD" PrimaryGroupID "$NEXT_ID"
  run dscl . -create "$USER_RECORD" NFSHomeDirectory "/var/$USER_NAME"
  run dscl . -create "/Groups/$USER_NAME" PrimaryGroupID "$NEXT_ID"
  run mkdir -p "/var/$USER_NAME"
  run chown "$USER_NAME:$USER_NAME" "/var/$USER_NAME"
  run chmod 0700 "/var/$USER_NAME"
  # Hidden from the login window: this is a service account, not a person.
  run dscl . -create "$USER_RECORD" IsHidden 1
fi

# ── 2. sudo, one direction only ─────────────────────────────────────────────
step "sudo grant (founder -> agent ONLY)"
say "writing $SUDOERS_FILE"
say "grants: $FOUNDER may run any command AS $USER_NAME without a password."
say "does NOT grant: $USER_NAME -> anyone. That stays refused, on purpose."
if [ "$APPLY" = "1" ]; then
  # Again, now that the account certainly exists (created or found).
  id -u "$USER_NAME" >/dev/null 2>&1 || die "account $USER_NAME still does not exist after provisioning"
  participant_is_unprivileged "$USER_NAME"
  # A NOPASSWD rule survives only a PASSED verification (step 4). Any exit
  # before the disarm there — visudo refusing it, a failed check, set -e on any
  # step — removes it. `exit 1` on "agent -> founder GRANTED" and on "SAME uid"
  # used to leave the rule installed (SEC-06).
  SUDOERS_PROVEN=0
  # `sudo -n` throughout: a trap that stops to ask for a password can hang an
  # exit, and one whose `test` fails for want of a password reads as "nothing
  # installed". Removal is checked afterwards, and anything short of a measured
  # absence is said loudly — never assumed.
  remove_unproven_sudoers() {
    [[ "$SUDOERS_PROVEN" == 1 ]] && return 0
    local present
    if sudo -n test -e "$SUDOERS_FILE" 2>/dev/null; then present=1
    elif sudo -n true 2>/dev/null; then present=0
    else present=unknown; fi
    if [[ "$present" == 0 ]]; then return 0; fi
    if [[ "$present" == 1 ]]; then sudo -n rm -f "$SUDOERS_FILE" 2>/dev/null || true; fi
    if sudo -n true 2>/dev/null && ! sudo -n test -e "$SUDOERS_FILE" 2>/dev/null; then
      printf 'provision-participant-user: removed %s — the rule was never proven, so it is not left installed\n' "$SUDOERS_FILE" >&2
    else
      printf '\n*** provision-participant-user: COULD NOT VERIFY that %s was removed. ***\n' "$SUDOERS_FILE" >&2
      printf '*** It may still grant %s passwordless sudo to %s. Remove it by hand:   sudo rm -f %s ***\n\n' "$FOUNDER" "$USER_NAME" "$SUDOERS_FILE" >&2
    fi
  }
  trap remove_unproven_sudoers EXIT
  TMP="$(mktemp)"
  printf '%s ALL=(%s) NOPASSWD: ALL\n' "$FOUNDER" "$USER_NAME" > "$TMP"
  # visudo -c refuses to install a file that would break sudo for everyone.
  sudo visudo -cf "$TMP" || { rm -f "$TMP"; die "sudoers validation failed — nothing installed"; }
  sudo install -m 0440 -o root -g wheel "$TMP" "$SUDOERS_FILE"
  rm -f "$TMP"
  say "installed and syntax-checked"
else
  printf '    would write: %s ALL=(%s) NOPASSWD: ALL\n' "$FOUNDER" "$USER_NAME"
  say "(validated with visudo -c before install)"
fi

# ── 3. the repo must be reachable ───────────────────────────────────────────
step "repository reachability"
REPO="${STWIN_REPO:-$PWD}"
say "checking: $REPO"
UNREACHABLE=""
probe="$REPO"
while [ "$probe" != "/" ]; do
  if ! sudo -n -u "$USER_NAME" /usr/bin/test -x "$probe" 2>/dev/null; then UNREACHABLE="$probe"; fi
  probe="$(dirname "$probe")"
done
if [ -n "$UNREACHABLE" ]; then
  say "BLOCKED — $USER_NAME cannot traverse: $UNREACHABLE"
  say ""
  say "  Isolation cannot work here, and no sudo rule will fix it."
  say "  Move the governed checkout somewhere world-traversable:"
  say "      $SHARED_DIR/$(basename "$REPO")"
  say "  Do NOT chmod your home directory to solve this — that removes the"
  say "  boundary you are provisioning."
else
  say "reachable"
fi

# ── 4. verify, do not assume ────────────────────────────────────────────────
step "verification"
if [ "$APPLY" = "1" ]; then
  if sudo -n -u "$USER_NAME" true 2>/dev/null; then say "founder -> agent: OK"; else say "founder -> agent: FAILED"; exit 1; fi
  # This one MUST fail. A success here means the boundary is gone.
  if sudo -n -u "$USER_NAME" sudo -n -u "$FOUNDER" true 2>/dev/null; then
    say "agent -> founder: *** GRANTED — THIS IS A SECURITY FAILURE ***"
    say "    Remove that rule. The agent must never be able to act as you."
    exit 1
  else
    say "agent -> founder: correctly refused"
  fi
  AGENT_UID="$(id -u "$USER_NAME")"; SELF_UID="$(id -u)"
  [ "$AGENT_UID" != "$SELF_UID" ] && say "distinct uid: OK ($AGENT_UID vs $SELF_UID)" \
    || { say "SAME uid — that is not isolation"; exit 1; }
  SUDOERS_PROVEN=1
  say "rule kept — every check above passed"
else
  say "(dry run — re-run with --apply, then this section verifies the grants)"
fi

printf '\nNext: stwin init in the governed checkout. It says whether stwin run can start a participant here.\n\n'
