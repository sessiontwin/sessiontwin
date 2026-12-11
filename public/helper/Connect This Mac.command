#!/usr/bin/env bash
# SessionTwin Connect — double-click helper.
# Starts existing `morning companion` on 127.0.0.1. Does not mint or print tokens.
# Ignores URL query strings (never take a repo path from the browser).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SELF="${BASH_SOURCE[0]:-$0}"
SELF_PATH="$HERE/$(basename "$SELF")"

# URL-scheme launches pass sessiontwin-connect://start — ignore all args.
# Never take a repo or token from the browser.

# The sha256 of the worker tarball this helper ships beside it. Written into
# the DOWNLOAD's copy by bin/bundle-worker.js when it builds the zip; empty in
# the source. A helper with no checksum installs no tarball (SEC-08).
EXPECTED_WORKER_SHA256=""

say() {
  printf 'SessionTwin: %s\n' "$1"
}

# This helper is unsigned. It cannot fix that, and it must not pretend otherwise.
# It can at least say out loud why macOS is unhappy, instead of dying quietly.
is_quarantined() {
  local target="${1:-}"
  [[ -n "$target" && -e "$target" ]] || return 1
  command -v xattr >/dev/null 2>&1 || return 1
  xattr -p com.apple.quarantine "$target" >/dev/null 2>&1
}

app_bundle_of_self() {
  case "$SELF_PATH" in
    */Contents/MacOS/*) printf '%s\n' "${SELF_PATH%/Contents/MacOS/*}" ;;
    *) return 1 ;;
  esac
}

first_run_report() {
  say "unsigned helper. Apple has not checked this file, and we have not asked Apple to."

  local bundle=""
  bundle="$(app_bundle_of_self || true)"

  local flagged=""
  if is_quarantined "$SELF_PATH"; then
    flagged="$SELF_PATH"
  elif [[ -n "$bundle" ]] && is_quarantined "$bundle"; then
    flagged="$bundle"
  fi

  if [[ -n "$flagged" ]]; then
    say "macOS still marks this copy as downloaded (com.apple.quarantine)."
    say "You got past the warning this time; macOS will show it again on the next copy."
    say "To stop it for this one file, run this yourself in Terminal:"
    say "    xattr -d com.apple.quarantine \"$flagged\""
    say "Do not switch Gatekeeper off for the whole Mac. We never do that for you."
  fi

  if [[ ! -x "$SELF_PATH" ]]; then
    say "this file has no execute permission, so a double-click fails with \"Unable to execute\"."
    say "Fix it yourself, then Open again:  chmod +x \"$SELF_PATH\""
  fi

  if [[ ! -t 1 ]]; then
    say "no terminal is attached, so these lines may be invisible. If the helper seems to do nothing, open it from Terminal to read them."
  fi
}

first_run_report

find_root() {
  # A development checkout is named, never walked into (SEC-08, 2026-11-13).
  # The upward walk that used to find one ran whatever sat in a folder above
  # this helper; a developer sets STWIN_ROOT to their checkout instead.
  if [[ -n "${STWIN_ROOT:-}" && -f "${STWIN_ROOT}/packages/morning/bin/morning.js" ]]; then
    printf '%s\n' "$STWIN_ROOT"
    return 0
  fi
  return 1
}

find_morning_bin() {
  if command -v morning >/dev/null 2>&1; then
    command -v morning
    return 0
  fi
  return 1
}

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

choose_repo() {
  if [[ -n "${STWIN_REPO:-}" && -d "${STWIN_REPO}" ]]; then
    (cd "$STWIN_REPO" && pwd)
    return 0
  fi
  if [[ -n "${STWIN_LAST_REPO:-}" && -d "${STWIN_LAST_REPO}" ]]; then
    (cd "$STWIN_LAST_REPO" && pwd)
    return 0
  fi
  local picked
  picked="$(osascript -e 'try
    POSIX path of (choose folder with prompt "Choose the company folder (a git repo) for this Mac")
  on error
    return ""
  end try' 2>/dev/null || true)"
  picked="${picked%$'\r'}"
  picked="${picked%/}"
  if [[ -z "$picked" || ! -d "$picked" ]]; then
    return 1
  fi
  (cd "$picked" && pwd)
}

fail_dialog() {
  local msg="$1"
  local escaped="${msg//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display dialog \"$escaped\" buttons {\"OK\"} default button \"OK\" with icon caution" >/dev/null 2>&1 || true
  fi
  echo "$msg" >&2
  exit 1
}

ROOT=""
if ROOT="$(find_root)"; then
  :
else
  ROOT=""
fi

NODE_BIN=""
if NODE_BIN="$(find_node)"; then
  :
else
  fail_dialog "Node.js is not on this Mac. Install Node, then Open the helper again. Classic setup (Terminal) is the escape hatch."
fi

REPO=""
if REPO="$(choose_repo)"; then
  :
else
  fail_dialog "No folder chosen. Open the helper again and pick the company repo."
fi

# ── What this Mac grants (SEC-05) ────────────────────────────────────────────
#
# The connect page's ticks travel over loopback, where any local process can
# send them, so the companion honours a tick only when it was granted HERE, by
# whoever opened this helper. Asked on this screen; anything but an explicit
# "Allow" (no osascript, a closed dialog, no screen) grants nothing.
ask_allow() {
  local prompt="$1" answer=""
  command -v osascript >/dev/null 2>&1 || return 1
  answer="$(osascript -e "try
    button returned of (display dialog \"$prompt\" buttons {\"Not now\", \"Allow\"} default button \"Not now\" with icon caution)
  on error
    return \"\"
  end try" 2>/dev/null || true)"
  [[ "$answer" == "Allow" ]]
}

GRANT=()
if ask_allow "Let SessionTwin's agent run as your macOS user ($(id -un))? It can then read and change any file you can. Only allow this if you ticked the same box on the Connect page."; then
  GRANT+=(--run-as-my-user)
  say "granted on this Mac: the agent may run as your macOS user."
fi
if ask_allow "Keep the company online after this Mac sleeps? This installs a launchd agent for your user."; then
  GRANT+=(--keep-online)
  say "granted on this Mac: keep the company online (launchd)."
fi

if [[ -n "$ROOT" && -f "$ROOT/packages/morning/bin/morning.js" ]]; then
  say "running the worker from the development checkout at $ROOT."
  exec "$NODE_BIN" "$ROOT/packages/morning/bin/morning.js" companion --repo "$REPO" ${GRANT[@]+"${GRANT[@]}"}
fi

# ── The worker a stranger installs ───────────────────────────────────────────
#
# The site ships this helper INSIDE a folder, beside the worker packed as one
# npm tarball (morning with stwin bundled — no registry, no network). The
# helper installs that tarball into a folder of their own and runs it from there.
# Never sudo, never -g, never outside $WORKER_HOME. A tarball whose checksum was
# already installed is not reinstalled; a different one replaces it.
WORKER_HOME="${SESSIONTWIN_WORKER_HOME:-$HOME/.sessiontwin/worker}"
INSTALLED_JS="$WORKER_HOME/node_modules/@sessiontwin/morning/bin/morning.js"

# Exactly the file bin/bundle-worker.js writes (WORKER_TGZ) — never the first
# thing beside this helper that matches a pattern (SEC-08).
bundled_worker() {
  local f="$HERE/sessiontwin-worker.tgz"
  if [[ -f "$f" && ! -L "$f" ]]; then
    printf '%s\n' "$f"
    return 0
  fi
  return 1
}

install_bundled_worker() {
  local tgz="$1"
  local sum marker npm_bin
  sum="$(shasum -a 256 "$tgz" | awk '{print $1}')"
  # The worker must be the one this helper was built with (SEC-08).
  if [[ -z "$EXPECTED_WORKER_SHA256" ]]; then
    fail_dialog "This copy of the helper carries no checksum for the worker beside it, so it installs nothing. Download Connect again from the Connect page. Nothing was connected."
  fi
  if [[ "$sum" != "$EXPECTED_WORKER_SHA256" ]]; then
    fail_dialog "The worker beside this helper is not the one it was built with (checksum mismatch), so it was not installed. Download Connect again from the Connect page. Nothing was connected."
  fi
  marker="$WORKER_HOME/.installed-from"
  if [[ -f "$INSTALLED_JS" && -f "$marker" && "$(cat "$marker")" == "$sum" ]]; then
    return 0
  fi
  npm_bin="$(dirname "$NODE_BIN")/npm"
  if [[ ! -x "$npm_bin" ]]; then
    npm_bin="$(command -v npm || true)"
  fi
  if [[ -z "$npm_bin" ]]; then
    fail_dialog "Node.js is on this Mac but npm is not, so the worker that came with this helper cannot be installed. Reinstall Node (it includes npm), then Open the helper again. Nothing was connected."
  fi
  say "installing the worker into $WORKER_HOME, from the file beside this helper (no network)."
  mkdir -p "$WORKER_HOME"
  if ! PATH="$(dirname "$NODE_BIN"):$PATH" "$npm_bin" install --offline --ignore-scripts --no-audit --no-fund --prefix "$WORKER_HOME" "$tgz"; then
    fail_dialog "The worker that came with this helper did not install into $WORKER_HOME. Nothing was connected. Open the helper from Terminal to read npm's reason."
  fi
  if [[ ! -f "$INSTALLED_JS" ]]; then
    fail_dialog "npm reported success but the worker is not at $INSTALLED_JS. Nothing was connected."
  fi
  printf '%s' "$sum" > "$marker"
  restart_workers_on_shift
}

# A worker kept on shift by launchd ("Keep the company online") runs the code
# it started with. After an upgrade, launchd would keep the OLD worker running
# until it died, and `morning watch install` sees an identical plist and does
# nothing (review, 2026-09-24). So every launchd worker whose plist points into
# $WORKER_HOME is restarted onto the code just installed. Only those: a worker
# started from a development checkout is not ours to touch.
restart_workers_on_shift() {
  local plist label
  for plist in "$HOME/Library/LaunchAgents"/ai.sessiontwin.morning.watch.*.plist; do
    [[ -f "$plist" ]] || continue
    grep -qF "$WORKER_HOME/" "$plist" || continue
    label="$(basename "$plist" .plist)"
    if launchctl kickstart -k "gui/$(id -u)/$label" >/dev/null 2>&1; then
      say "restarted $label on the worker just installed."
    fi
  done
}

BUNDLE=""
if BUNDLE="$(bundled_worker)"; then
  install_bundled_worker "$BUNDLE"
fi

if [[ -f "$INSTALLED_JS" ]]; then
  say "running the worker installed in $WORKER_HOME."
  exec "$NODE_BIN" "$INSTALLED_JS" companion --repo "$REPO" ${GRANT[@]+"${GRANT[@]}"}
fi

MORNING_CLI=""
if MORNING_CLI="$(find_morning_bin)"; then
  say "running the morning found on PATH at $MORNING_CLI."
  exec "$MORNING_CLI" companion --repo "$REPO" ${GRANT[@]+"${GRANT[@]}"}
fi

fail_dialog "SessionTwin could not find the worker on this Mac, and there was none beside this helper — that is not something you did wrong. Download Connect again from the Connect page: it arrives as one folder holding this helper and the worker. Open the helper from inside that folder. Nothing was connected."
