#!/usr/bin/env bash
# One-time operator setup: platform OAuth apps so founders only click Connect.
# Run from sessiontwin/ after `base44 login`. Never paste secrets into chat.
#
# Fail-loud: GitHub Client ID + Secret are required. Empty skip is not success.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# The site the OAuth apps send people back to is configuration (2026-10-24). It
# used to be the hosted product's retired app, written here, so anyone else who
# followed these instructions registered OAuth apps that return to that site.
# Unset, the script refuses before it touches a secret.
# Guarded by test/a-retired-plane-script-names-no-hosted-app.test.js.
SITE="${SITE_URL:-}"
SITE="${SITE%/}"
if [[ ! "${SITE}" =~ ^https://[^/[:space:]]+$ ]]; then
  echo "ERROR: set SITE_URL to your site's origin (https://<your-site>, no path) — the OAuth apps' homepage and callbacks are built from it. Nothing was set." >&2
  exit 1
fi

echo "SessionTwin — platform OAuth (Cursor-style connectors)"
echo "Founders never create apps or paste tokens. You do this once."
echo ""

if ! command -v base44 >/dev/null 2>&1; then
  echo "base44 CLI required: npm install -g base44@latest && base44 login" >&2
  exit 1
fi

# Encryption envelope for stored OAuth tokens (idempotent if already set)
if ! base44 secrets list 2>/dev/null | grep -q '^GIT_TOKEN_ENCRYPTION_SECRET$'; then
  ENC="$(openssl rand -hex 32)"
  base44 secrets set "GIT_TOKEN_ENCRYPTION_SECRET=${ENC}"
  echo "Set GIT_TOKEN_ENCRYPTION_SECRET"
else
  echo "GIT_TOKEN_ENCRYPTION_SECRET already present"
fi

echo ""
echo "── GitHub OAuth App (required) ──"
echo "1. Open: https://github.com/settings/applications/new"
echo "2. Application name: SessionTwin"
echo "3. Homepage URL: ${SITE}"
echo "4. Authorization callback URL: ${SITE}/github/callback"
echo "   (must match SITE_URL origin + /github/callback)"
echo "5. Create → copy Client ID and generate Client secret"
echo ""

# Non-interactive / CI: pass via env (never echo secrets).
GH_ID="${GITHUB_CLIENT_ID:-}"
GH_SECRET="${GITHUB_CLIENT_SECRET:-}"
if [[ -z "${GH_ID}" || -z "${GH_SECRET}" ]]; then
  if [[ ! -t 0 ]]; then
    echo "ERROR: GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are required (non-interactive)." >&2
    echo "Export them or run this script in a terminal." >&2
    exit 1
  fi
  read -r -p "GitHub Client ID: " GH_ID
  read -r -s -p "GitHub Client secret: " GH_SECRET
  echo ""
fi

if [[ -z "${GH_ID}" || -z "${GH_SECRET}" ]]; then
  echo "ERROR: GitHub OAuth Client ID and Secret are required — refusing to skip." >&2
  echo "Without them Connections shows NOT CONFIGURED and founders cannot Connect with GitHub." >&2
  exit 1
fi

base44 secrets set "GITHUB_CLIENT_ID=${GH_ID}" "GITHUB_CLIENT_SECRET=${GH_SECRET}"
echo "Set GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET"

echo ""
echo "── Google OAuth (Gmail, optional) ──"
echo "1. Google Cloud Console → APIs & Services → Credentials → OAuth client (Web)"
echo "2. Authorized redirect URI: ${SITE}/gmail/callback"
echo "3. Enable Gmail API for the project"
echo ""
GO_ID="${GOOGLE_CLIENT_ID:-}"
GO_SECRET="${GOOGLE_CLIENT_SECRET:-}"
if [[ -z "${GO_ID}" && -t 0 ]]; then
  read -r -p "Google Client ID (empty to skip): " GO_ID
fi
if [[ -n "${GO_ID}" ]]; then
  if [[ -z "${GO_SECRET}" ]]; then
    if [[ ! -t 0 ]]; then
      echo "ERROR: GOOGLE_CLIENT_SECRET required when GOOGLE_CLIENT_ID is set." >&2
      exit 1
    fi
    read -r -s -p "Google Client secret: " GO_SECRET
    echo ""
  fi
  if [[ -z "${GO_SECRET}" ]]; then
    echo "ERROR: Google Client secret empty while Client ID was provided." >&2
    exit 1
  fi
  base44 secrets set "GOOGLE_CLIENT_ID=${GO_ID}" "GOOGLE_CLIENT_SECRET=${GO_SECRET}"
  echo "Set GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET"
else
  echo "Skipped Google (optional)."
fi

echo ""
echo "Done. In the product: Settings → Connections → Connect with GitHub / Google."
echo "No PAT. Authorize once → pick a repo."
