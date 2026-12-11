/**
 * Founder-facing GitHub / Gmail connector honesty.
 *
 * THE-COMPANY.md §38 — GitHub OAuth is not invented.
 * Status provenance is observed | inferred | unknown.
 * Never Connected from a missing payload or a boolean claim alone.
 * Never mint OAuth URLs (no authorize links, no client_id).
 *
 * Missing platform OAuth secrets → NOT CONFIGURED / BROKEN, never Connected.
 * Expired credential → EXPIRED, never Connected.
 * Insufficient scope (GitHub webhook / Gmail send) → RECONNECT, never Connected.
 * Connected is only valid when OAuth is configured AND an OAuth token or
 * install was observed (token_prefix / has_token / installation_id /
 * github_login from whoami), the credential is not expired, and required
 * scopes are granted.
 *
 * Product reconnect is OAuth click — never PAT paste.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 1). This module has
 * no dependencies of its own, so nothing else needed to move with it. The
 * `base44/shared/github-connector-status.js` copy still exists and is still
 * the one every current importer (MachineToolConnectors.jsx, Settings.jsx,
 * ConnectionsView.jsx, and test/github-connector-honesty.test.js) reads —
 * this file is not yet referenced. Keep the two in sync until every importer
 * is repointed here and the base44 copy can be removed.
 */

export const GITHUB_STATUS_PROVENANCE = Object.freeze({
  OBSERVED: "observed",
  INFERRED: "inferred",
  UNKNOWN: "unknown",
});

const EXPIRED_ERROR_RE = /invalid_grant|token.?expired|\bexpired\b|revoked|unauthorized|\b401\b/;

/**
 * Whether a stored GitHub/Gmail credential is known-dead.
 *
 * Unknown is not expired: a missing timestamp is not a grant of immortality,
 * but it is also not evidence the token already died. Callers that have a
 * provider error (invalid_grant, 401) pass it as last_auth_error.
 *
 * @param {object|null|undefined} conn
 * @param {number} [nowMs]
 */
export function oauthCredentialExpired(conn, nowMs = Date.now()) {
  if (!conn) return false;
  if (conn.expired === true) return true;
  const status = String(conn.status || "").toLowerCase();
  if (status === "expired") return true;
  const err = String(conn.last_auth_error || conn.auth_error || conn.token_error || "").toLowerCase();
  if (err && EXPIRED_ERROR_RE.test(err)) return true;
  const exp = conn.token_expires_at || conn.expires_at || conn.expires_in_at;
  if (!exp) return false;
  const t = Date.parse(String(exp));
  if (!Number.isFinite(t)) return false;
  return t <= nowMs;
}

function actionFor(key) {
  if (key === "not_connected") return "Connect";
  if (key === "expired" || key === "reconnect") return "Reconnect";
  return null;
}

function withAction(row) {
  return {
    ...row,
    provenance: row.provenance || GITHUB_STATUS_PROVENANCE.UNKNOWN,
    action: actionFor(row.key),
    reconnect: row.key === "expired" || row.key === "reconnect",
  };
}

function nonEmpty(v) {
  if (v == null) return false;
  const s = String(v).trim();
  return s.length > 0 && s !== "undefined" && s !== "null";
}

function observedGithubToken(input) {
  if (!input || typeof input !== "object") return false;
  if (input.has_token === true || input.token_observed === true) return true;
  if (nonEmpty(input.token_prefix) || nonEmpty(input.github_token_prefix)) return true;
  if (nonEmpty(input.token_ciphertext)) return true;
  const scopes = input.granted_scopes || input.github_granted_scopes;
  return Array.isArray(scopes) && scopes.some((s) => nonEmpty(s));
}

function observedGithubInstall(input) {
  if (!input || typeof input !== "object") return false;
  return nonEmpty(input.installation_id)
    || nonEmpty(input.github_installation_id)
    || nonEmpty(input.install_id);
}

/**
 * What we actually have, not what a boolean claimed.
 *
 * observed  — token prefix / ciphertext / granted scopes / install id /
 *             github_login from whoami (whoami required a live token).
 * inferred  — `github_connected: true` with none of the above.
 * unknown   — missing payload, or no connection claim and no evidence.
 *
 * @param {object|null|undefined} input
 * @returns {{
 *   provenance: "observed"|"inferred"|"unknown",
 *   observedToken: boolean,
 *   observedInstall: boolean,
 *   login: string|null,
 * }}
 */
export function githubOAuthObservation(input) {
  if (input == null || typeof input !== "object") {
    return {
      provenance: GITHUB_STATUS_PROVENANCE.UNKNOWN,
      observedToken: false,
      observedInstall: false,
      login: null,
    };
  }
  const observedToken = observedGithubToken(input);
  const observedInstall = observedGithubInstall(input);
  const login = nonEmpty(input.github_login) ? String(input.github_login) : null;
  if (observedToken || observedInstall || login) {
    return {
      provenance: GITHUB_STATUS_PROVENANCE.OBSERVED,
      observedToken,
      observedInstall,
      login,
    };
  }
  if (input.github_connected === true) {
    return {
      provenance: GITHUB_STATUS_PROVENANCE.INFERRED,
      observedToken: false,
      observedInstall: false,
      login: null,
    };
  }
  return {
    provenance: GITHUB_STATUS_PROVENANCE.UNKNOWN,
    observedToken: false,
    observedInstall: false,
    login: null,
  };
}

function unknownGithubRow(provenance, detail) {
  return withAction({
    key: "unknown",
    label: "Unknown",
    connected: false,
    provenance,
    detail: detail || "GitHub OAuth status is unknown — no token or install was observed",
  });
}

/**
 * @param {{
 *   github_connected?: boolean,
 *   github_login?: string|null,
 *   repos_registered?: number|null,
 *   operator?: { github_oauth?: boolean }|null,
 *   expired?: boolean,
 *   hook_capability?: string|null,
 *   insufficient_scope?: boolean,
 *   last_auth_error?: string|null,
 *   token_expires_at?: string|null,
 *   token_prefix?: string|null,
 *   has_token?: boolean,
 *   token_observed?: boolean,
 *   installation_id?: string|null,
 *   granted_scopes?: string[]|null,
 *   status?: string|null,
 * }} input
 * @returns {{
 *   key: "connected"|"not_connected"|"not_configured"|"broken"|"expired"|"reconnect"|"unknown",
 *   label: string,
 *   connected: boolean,
 *   provenance: "observed"|"inferred"|"unknown",
 *   detail: string,
 *   action: "Connect"|"Reconnect"|null,
 *   reconnect: boolean,
 * }}
 */
export function githubConnectorStatus(input = {}) {
  const observation = githubOAuthObservation(input);
  const oauthKnown = input?.operator != null
    && typeof input.operator.github_oauth === "boolean";
  const oauth = Boolean(input?.operator?.github_oauth);
  const linked = observation.provenance === GITHUB_STATUS_PROVENANCE.OBSERVED;
  const login = observation.login;
  const repos = input?.repos_registered;
  const expired = Boolean(input?.expired) || oauthCredentialExpired(input);
  const insufficient = input?.hook_capability === "reconsent_required"
    || input?.insufficient_scope === true;

  if (!oauth) {
    if (linked) {
      return withAction({
        key: "broken",
        label: "BROKEN",
        connected: false,
        provenance: GITHUB_STATUS_PROVENANCE.OBSERVED,
        detail: login
          ? `Token on file as ${login}, but GITHUB_CLIENT_ID/SECRET are missing — founders cannot Connect with GitHub`
          : "A GitHub token is stored, but platform OAuth secrets are missing — Connect with GitHub is broken",
      });
    }
    if (!oauthKnown) {
      return unknownGithubRow(
        observation.provenance,
        "GitHub OAuth status is unknown — no token or install was observed",
      );
    }
    return withAction({
      key: "not_configured",
      label: "NOT CONFIGURED",
      connected: false,
      provenance: observation.provenance,
      detail: "Operator must set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET — Connect with GitHub is unavailable",
    });
  }

  if ((linked || input?.github_connected === true) && expired) {
    return withAction({
      key: "expired",
      label: "EXPIRED",
      connected: false,
      provenance: linked
        ? GITHUB_STATUS_PROVENANCE.OBSERVED
        : GITHUB_STATUS_PROVENANCE.INFERRED,
      detail: login
        ? `GitHub as ${login} expired — reconnect with GitHub`
        : "GitHub credential expired — reconnect with GitHub",
    });
  }

  if (linked && insufficient) {
    return withAction({
      key: "reconnect",
      label: "RECONNECT",
      connected: false,
      provenance: GITHUB_STATUS_PROVENANCE.OBSERVED,
      detail: login
        ? `${login} is signed in without webhook permission — reconnect GitHub to grant it`
        : "GitHub is signed in without required permission — reconnect to grant it",
    });
  }

  if (linked) {
    const repoBit = repos != null ? ` · ${repos} repositories` : "";
    return withAction({
      key: "connected",
      label: "Connected",
      connected: true,
      provenance: GITHUB_STATUS_PROVENANCE.OBSERVED,
      detail: login
        ? `Signed in as ${login}${repoBit}`
        : `Repository access for agent work${repoBit}`,
    });
  }

  if (observation.provenance === GITHUB_STATUS_PROVENANCE.INFERRED) {
    return unknownGithubRow(
      GITHUB_STATUS_PROVENANCE.INFERRED,
      "GitHub connected was claimed without an observed OAuth token or install",
    );
  }

  return withAction({
    key: "not_connected",
    label: "Not connected",
    connected: false,
    provenance: GITHUB_STATUS_PROVENANCE.UNKNOWN,
    detail: "One click — authorize GitHub, then pick a repo",
  });
}

/**
 * @param {{
 *   gmail_connected?: boolean,
 *   gmail_address?: string|null,
 *   operator?: { google_oauth?: boolean }|null,
 *   expired?: boolean,
 *   send_capability?: string|null,
 *   insufficient_scope?: boolean,
 *   read_only_for_send?: boolean,
 *   last_auth_error?: string|null,
 *   token_expires_at?: string|null,
 *   status?: string|null,
 * }} input
 */
export function gmailConnectorStatus(input = {}) {
  const oauth = Boolean(input?.operator?.google_oauth);
  const linked = Boolean(input?.gmail_connected);
  const address = input?.gmail_address ? String(input.gmail_address) : null;
  const expired = Boolean(input?.expired) || oauthCredentialExpired(input);
  const insufficient = input?.send_capability === "reconsent_required"
    || input?.insufficient_scope === true
    || input?.read_only_for_send === true;

  if (!oauth) {
    if (linked) {
      return withAction({
        key: "broken",
        label: "BROKEN",
        connected: false,
        detail: address
          ? `${address} is on file, but GOOGLE_CLIENT_ID/SECRET are missing — founders cannot Connect Gmail`
          : "A Gmail token is stored, but platform OAuth secrets are missing — Connect with Google is broken",
      });
    }
    return withAction({
      key: "not_configured",
      label: "NOT CONFIGURED",
      connected: false,
      detail: "Operator must set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET — Connect with Google is unavailable",
    });
  }

  if (linked && expired) {
    return withAction({
      key: "expired",
      label: "EXPIRED",
      connected: false,
      detail: address
        ? `Gmail ${address} expired — reconnect with Google`
        : "Gmail credential expired — reconnect with Google",
    });
  }

  if (linked && insufficient) {
    return withAction({
      key: "reconnect",
      label: "RECONNECT",
      connected: false,
      detail: address
        ? `${address} can read mail but cannot send — reconnect Gmail to grant send`
        : "Gmail is read-only for send — reconnect to grant send access",
    });
  }

  if (linked) {
    return withAction({
      key: "connected",
      label: "Connected",
      connected: true,
      detail: address || "Customer Ops mail sync",
    });
  }

  return withAction({
    key: "not_connected",
    label: "Not connected",
    connected: false,
    detail: "Customer Ops mail sync",
  });
}

/**
 * Pill tone. Danger labels (EXPIRED / RECONNECT / BROKEN / NOT CONFIGURED)
 * are never painted "ok" even if a caller still passes connected: true.
 */
export function connectorStatusPill(status, { stale = false } = {}) {
  const label = status?.label
    || (stale ? "Stale" : status?.connected ? "Connected" : "Not connected");
  const danger = /broken|not configured|expired|reconnect|unknown|not on tip/i.test(label);
  if (danger) return { className: "pill danger", label };
  if (stale) return { className: "pill warn", label: label === "Connected" ? "Stale" : label };
  if (status?.connected) return { className: "pill ok", label };
  return { className: "pill warn", label };
}

/**
 * GitHub + Gmail rows for the Connections surface, derived from health.
 * Never invents Connected from a stored row alone.
 */
export function connectionsOauthToolRows(health) {
  const w = health?.workspace || health || {};
  const operator = health?.operator || w.operator || {};
  const github = githubConnectorStatus({
    github_connected: w.github_connected,
    github_login: w.github_login,
    repos_registered: w.repos_registered,
    operator,
    expired: w.github_expired,
    hook_capability: w.github_hook_capability,
    last_auth_error: w.github_last_auth_error,
    token_expires_at: w.github_token_expires_at,
    token_prefix: w.github_token_prefix || w.token_prefix,
    has_token: w.github_has_token || w.has_token,
    token_observed: w.github_token_observed || w.token_observed,
    installation_id: w.github_installation_id || w.installation_id || w.install_id,
    granted_scopes: w.github_granted_scopes || w.granted_scopes,
  });
  const gmail = gmailConnectorStatus({
    gmail_connected: w.gmail_connected,
    gmail_address: w.gmail_address,
    operator,
    expired: w.gmail_expired,
    send_capability: w.gmail_send_capability,
    last_auth_error: w.gmail_last_auth_error,
    token_expires_at: w.gmail_token_expires_at,
  });
  return { github, gmail };
}

/**
 * Machine-tool pill honesty.
 *
 * Codex/Gemini → Ungoverned (never Connected).
 * Cursor → Blocked until LIVE-PROVEN (never Connected / available on PATH alone).
 * Claude → Connected only when a worker advertises it.
 *
 * @param {{ id?: string, connected?: boolean, label?: string, ungoverned?: boolean, unproven?: boolean }} tool
 * @returns {{ label: string, className: string, blocked: boolean }}
 */
export function machineToolStatusPill(tool = {}) {
  const id = String(tool.id || "");
  const connected = Boolean(tool.connected);
  const ungoverned = tool.ungoverned === true
    || id === "codex"
    || id === "gemini";
  if (ungoverned) {
    return { label: "Ungoverned", className: "pill warn", blocked: true };
  }
  const unproven = tool.unproven === true || id === "cursor";
  if (unproven) {
    return { label: "Blocked", className: "pill warn", blocked: true };
  }
  if (connected) {
    return { label: "Connected", className: "pill ok", blocked: false };
  }
  return { label: "Not connected", className: "pill warn", blocked: false };
}
