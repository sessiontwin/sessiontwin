/**
 * Workspace + operator readiness — no secret values, only configured / missing.
 */
import { environmentPresence } from "./execution-environment.js";
import { isMachineQueueMission, leaseIsActive } from "./machine-claim.js";
import {
  resolveMachineToolStatus,
  machineToolFlags,
} from "./machine-tools.js";
import { hookCapabilityOf } from "./github-oauth.js";
import { sendCapabilityOf, sendCapabilityReason } from "./gmail-oauth.js";
import {
  oauthCredentialExpired,
  githubConnectorStatus,
  gmailConnectorStatus,
} from "./github-connector-status.js";

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

function envConfigured(k) {
  return Boolean(String(envGet(k) || "").trim());
}

/** Operator-level secrets (Base44 app env). Values never returned. */
export function operatorSecretsHealth() {
  const stripe =
    envConfigured("STRIPE_SECRET_KEY")
    || envConfigured("STRIPE_PAYMENT_LINK_URL")
    || envConfigured("STRIPE_CHECKOUT_URL");
  const git_encrypt =
    envConfigured("GIT_TOKEN_ENCRYPTION_SECRET") || envConfigured("OAUTH_JWT_SECRET");
  const internal =
    envConfigured("CRON_SECRET")
    || envConfigured("INTERNAL_SECRET")
    || envGet("ALLOW_OPEN_INTERNAL") === "1";

  return {
    stwin_signing_jwk: envConfigured("STWIN_SIGNING_JWK"),
    github_token: envConfigured("GITHUB_TOKEN"),
    github_webhook_secret: envConfigured("GITHUB_WEBHOOK_SECRET"),
    git_token_encryption_secret: git_encrypt,
    stripe,
    google_oauth: envConfigured("GOOGLE_CLIENT_ID") && envConfigured("GOOGLE_CLIENT_SECRET"),
    github_oauth: envConfigured("GITHUB_CLIENT_ID") && envConfigured("GITHUB_CLIENT_SECRET"),
    resend_api_key: envConfigured("RESEND_API_KEY"),
    internal_gate: internal,
  };
}

/* ── webhook health, measured ─────────────────────────────────────────────────
 *
 * Two questions a founder actually has, and neither of them is answerable from
 * configuration:
 *
 *   1. Does the hook exist on GitHub's side?
 *   2. Has an event ever arrived?
 *
 * The first is only knowable by asking GitHub, and the answer is stamped with
 * when it was asked. The second is only knowable from a delivery that verified.
 * Where neither has happened, the answer is UNKNOWN — never a flattering
 * default, and never "configured" wearing the costume of "working".
 */

/* ── how old the answer is ────────────────────────────────────────────────────
 *
 * `hook_present_on_github: "yes"` with no age beside it is the same shape of
 * claim this file exists to refuse. It was true when it was measured, and a
 * measurement taken at install time is a record of an intention that has since
 * had months to stop being true — someone deletes the hook by hand, the repo
 * transfers, the org revokes the app. None of those produce an event, so the
 * only thing that can catch them is the age of the answer.
 *
 * So presence is always reported WITH its age, and the age has a name a founder
 * can read. `stale` is not "wrong" and not "broken" — it is "this answer is old
 * enough that it is no longer evidence about now", which is a third thing.
 */

/** Younger than this and the answer still describes the present. */
export const WEBHOOK_PRESENCE_FRESH_MS = 6 * 60 * 60 * 1000;
/** Older than this and the answer is a historical record, not a measurement. */
export const WEBHOOK_PRESENCE_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * The age of a presence answer, and what that age means.
 *
 *   never    nothing has ever been measured
 *   fresh    measured within WEBHOOK_PRESENCE_FRESH_MS
 *   aging    measured, older than fresh, younger than stale
 *   stale    older than WEBHOOK_PRESENCE_STALE_MS — due for a re-check
 *   unknown  a timestamp we cannot parse. Not zero, not fresh: unknown.
 *
 * A timestamp in the future is clock disagreement, not a fresher answer, so the
 * age clamps at 0 rather than going negative and reading as "measured later
 * than now".
 *
 * @param {string|null|undefined} checkedAt ISO time the answer was taken
 * @param {number} [nowMs]
 * @returns {{ age_seconds: number|null, freshness: "never"|"fresh"|"aging"|"stale"|"unknown" }}
 */
export function webhookPresenceAge(checkedAt, nowMs = Date.now()) {
  if (!checkedAt) return { age_seconds: null, freshness: "never" };
  const t = Date.parse(String(checkedAt));
  if (!Number.isFinite(t)) return { age_seconds: null, freshness: "unknown" };
  const ageMs = Math.max(0, nowMs - t);
  const freshness = ageMs >= WEBHOOK_PRESENCE_STALE_MS
    ? "stale"
    : ageMs >= WEBHOOK_PRESENCE_FRESH_MS
      ? "aging"
      : "fresh";
  return { age_seconds: Math.round(ageMs / 1000), freshness };
}

/**
 * Whether a repo's presence answer is old enough to be worth re-measuring.
 *
 * Deliberately separate from "is it broken". A stale answer is not a fault; it
 * is the absence of a recent measurement, and the only correct response to it
 * is to take one — never to downgrade what was last actually observed.
 *
 * @param {object} repo @param {number} [nowMs] @param {number} [ttlMs]
 */
export function webhookPresenceIsStale(repo, nowMs = Date.now(), ttlMs = WEBHOOK_PRESENCE_STALE_MS) {
  if (!repo?.webhook_hook_id) return false; // nothing to look up; not staleness
  const { freshness } = webhookPresenceAge(repo?.webhook_checked_at, nowMs);
  if (freshness === "never" || freshness === "unknown") return true;
  const t = Date.parse(String(repo.webhook_checked_at));
  return Math.max(0, nowMs - t) >= ttlMs;
}

/** @param {object} repo Repository row @param {number} [nowMs] */
export function repoWebhookHealth(repo, nowMs = Date.now()) {
  const state = String(repo?.webhook_install_state || "unknown");
  const checkedAt = repo?.webhook_checked_at || null;
  const lastEventAt = repo?.webhook_last_event_at || null;

  // Presence is a claim about GitHub's side. Only a recorded check may make it.
  const present = checkedAt && (repo?.webhook_present_on_github === "yes" || repo?.webhook_present_on_github === "no")
    ? repo.webhook_present_on_github
    : "unknown";

  // The age travels with the answer, always. A caller that wants to render
  // "present" cannot get it without also getting how old "present" is.
  const age = present === "unknown"
    ? { age_seconds: null, freshness: "never" }
    : webhookPresenceAge(checkedAt, nowMs);

  /* "never" is a strong claim, and we may only make it about a window we were
   * watching. If we installed the hook ourselves we know when the watch began,
   * so silence since then is real silence. Otherwise — a repo registered before
   * any of this existed — silence is just absence of evidence. */
  let events = "unknown";
  if (lastEventAt) events = "yes";
  else if (state === "installed" && repo?.webhook_installed_at) events = "none_since_install";

  return {
    full_name: repo?.full_name || null,
    install_state: state,
    install_error: repo?.webhook_install_error || null,
    hook_id: repo?.webhook_hook_id || null,
    installed_at: repo?.webhook_installed_at || null,
    delivery_url: repo?.webhook_delivery_url || null,
    // "yes" / "no" as of `checked_at`; "unknown" until something has checked.
    hook_present_on_github: present,
    checked_at: checkedAt,
    check_source: checkedAt ? (repo?.webhook_check_source || null) : null,
    /* How old that answer is. Null where there is no answer — never 0, because
     * 0 means "measured just now" and would make the never-measured case the
     * freshest thing on the page. */
    checked_age_seconds: age.age_seconds,
    presence_freshness: age.freshness,
    event_ever_received: events,
    last_event_at: lastEventAt,
    // Absent field means we never counted, which is null. Not zero — zero is a
    // count, and we do not have one.
    event_count: repo?.webhook_event_count === null || repo?.webhook_event_count === undefined
      ? null
      : (Number.isFinite(Number(repo.webhook_event_count)) ? Number(repo.webhook_event_count) : null),
  };
}

/**
 * Roll the per-repo rows up without inventing an aggregate that hides an
 * unknown. `receiving` counts only repos that have actually received something.
 */
export function webhookSummary(repos = [], nowMs = Date.now()) {
  const rows = (repos || []).map((r) => repoWebhookHealth(r, nowMs));
  const count = (pred) => rows.filter(pred).length;
  return {
    repos: rows.length,
    installed: count((r) => r.install_state === "installed"),
    reconsent_required: count((r) => r.install_state === "reconsent_required"),
    failed: count((r) => r.install_state === "failed"),
    not_configured: count((r) => r.install_state === "not_configured"),
    unknown: count((r) => r.install_state === "unknown"),
    // Verified on GitHub's side at some point, and when.
    verified_present: count((r) => r.hook_present_on_github === "yes"),
    never_checked: count((r) => r.hook_present_on_github === "unknown"),
    /* Split of the checked population by the age of the answer. `verified_present`
     * deliberately still counts a stale "yes" — it WAS measured, and deleting the
     * observation because it got old would be inventing an absence. These say how
     * much of that count is still evidence about now. */
    presence_fresh: count((r) => r.presence_freshness === "fresh"),
    presence_aging: count((r) => r.presence_freshness === "aging"),
    presence_stale: count((r) => r.presence_freshness === "stale"),
    receiving: count((r) => r.event_ever_received === "yes"),
    silent_since_install: count((r) => r.event_ever_received === "none_since_install"),
    delivery_unknown: count((r) => r.event_ever_received === "unknown"),
  };
}

function missionSummary(m) {
  if (!m) return null;
  return {
    id: m.id,
    status: m.status,
    source: m.source,
    goal: String(m.goal || "").slice(0, 120),
    created_date: m.created_date,
  };
}

/**
 * Hard blockers — integrations that would silently strand work if ignored.
 * Pure helper for tests + buildConnectionHealth.
 */
export function integrationBlockingFailures({
  cli_linked,
  worker_online,
  queue_waiting = 0,
  stuck_leases = 0,
  operator = null,
  github_connected = false,
  repos_registered = 0,
} = {}) {
  const blocking = [];
  if (!cli_linked) {
    blocking.push({
      id: "cli_unlinked",
      message: "No CLI token — machine_queue missions cannot be claimed.",
    });
  } else if (!worker_online && (queue_waiting > 0 || stuck_leases > 0)) {
    blocking.push({
      id: "worker_offline_with_work",
      message: `Worker offline while ${queue_waiting + stuck_leases} machine mission(s) wait — Start will not run until morning watch is online.`,
      queue_waiting,
      stuck_leases,
    });
  }
  if (github_connected && repos_registered === 0) {
    blocking.push({
      id: "github_without_repos",
      message: "GitHub connected but zero repos registered — routing cannot target a repository.",
    });
  }
  if (operator && !operator.stwin_signing_jwk) {
    blocking.push({
      id: "signing_key",
      message: "STWIN_SIGNING_JWK missing — cloud step signing will fail.",
    });
  }
  if (operator && github_connected && !operator.github_webhook_secret) {
    blocking.push({
      id: "github_webhook_secret",
      message: "GitHub linked but GITHUB_WEBHOOK_SECRET unset — the operator fallback cannot verify "
        + "deliveries for env-allowlisted repos. Workspace-registered repos use their own secret.",
    });
  }
  return blocking;
}

/**
 * @param {object} sr service role client
 * @param {object} ws workspace row
 */
export async function buildConnectionHealth(sr, ws) {
  const [connections, repos, missions, mailConnections, environments] = await Promise.all([
    sr.entities.GitConnection.filter({ workspace_id: ws.id, status: "active" }, "-created_date", 5),
    sr.entities.Repository.filter({ workspace_id: ws.id, status: "active" }, "-created_date", 100),
    sr.entities.Mission.filter({ workspace_id: ws.id }, "-created_date", 50),
    sr.entities.MailConnection
      ? sr.entities.MailConnection.filter({ workspace_id: ws.id, status: "active" }, "-created_date", 5)
      : [],
    sr.entities.Environment?.filter
      ? sr.entities.Environment.filter({ workspace_id: ws.id }, "-last_seen_at", 20).catch(() => [])
      : Promise.resolve([]),
  ]);

  const conn = connections[0] || null;
  const mail = mailConnections[0] || null;
  const cli_linked = Boolean(ws.cli_token_hash);
  const github_connected = Boolean(conn);
  const gmail_connected = Boolean(mail);
  const repos_registered = repos.length;
  const github_expired = oauthCredentialExpired(conn);
  const gmail_expired = oauthCredentialExpired(mail);
  const github_hook_capability = conn ? hookCapabilityOf(conn) : null;
  const gmail_send_capability = mail ? sendCapabilityOf(mail) : null;

  const nowMs = Date.now();
  const envPresence = (environments || []).map((e) => ({
    env: e,
    ...environmentPresence(e, nowMs),
  }));
  const onlineEnv = envPresence.find((e) => e.status === "online");
  const staleEnv = envPresence.find((e) => e.status === "stale");
  const worker_online = Boolean(onlineEnv);
  const worker_stale = !worker_online && Boolean(staleEnv);
  const worker_last_seen_at = (onlineEnv || staleEnv)?.env?.last_seen_at || null;

  const machine_tools = resolveMachineToolStatus(environments || [], nowMs);
  const toolFlags = machineToolFlags(machine_tools);

  const webhooks = (repos || []).map((r) => repoWebhookHealth(r, nowMs));
  const webhook_summary = webhookSummary(repos || [], nowMs);

  let queue_waiting = 0;
  let stuck_leases = 0;
  for (const m of missions) {
    if (!isMachineQueueMission(m) || m.status !== "running") continue;
    if (leaseIsActive(m, nowMs)) continue;
    if (!m.lease_holder) queue_waiting += 1;
    else stuck_leases += 1;
  }

  const workspace_health = {
    cli_linked,
    cli_token_prefix: ws.cli_token_prefix || null,
    github_connected,
    github_login: conn?.github_login || null,
    github_expired,
    github_hook_capability,
    github_last_auth_error: conn?.last_auth_error || conn?.auth_error || null,
    github_token_expires_at: conn?.token_expires_at || conn?.expires_at || null,
    gmail_connected,
    gmail_address: mail?.gmail_address || null,
    gmail_expired,
    gmail_send_capability,
    gmail_last_auth_error: mail?.last_auth_error || mail?.auth_error || null,
    gmail_token_expires_at: mail?.token_expires_at || mail?.expires_at || null,
    repos_registered,
    ready_for_cli: cli_linked,
    ready_for_git_routing: github_connected && repos_registered > 0 && !github_expired,
    ready_for_email_agent: gmail_connected && !gmail_expired,
    worker_online,
    worker_stale,
    worker_last_seen_at,
    queue_waiting,
    stuck_leases,
    /* NOT `github_connected && repos_registered > 0` — that is readiness to
     * route a mission at a repo, which is a different sentence from "GitHub can
     * reach us". This one is true only where a delivery has actually verified. */
    receiving_github_events: webhook_summary.receiving > 0,
    ...toolFlags,
  };

  const checks = [];
  if (!cli_linked) {
    checks.push({
      id: "cli",
      level: "warn",
      message: "Mint a CLI token, run morning link, then morning watch — so /os Start reaches your machine.",
    });
  } else if (!worker_online) {
    const workWaiting = queue_waiting + stuck_leases;
    checks.push({
      id: "cli_watch",
      level: workWaiting > 0 ? "error" : "warn",
      message: workWaiting > 0
        ? `Worker offline with ${workWaiting} queued/stuck machine mission(s) — restart morning watch or work will not run.`
        : worker_stale
          ? "Linked machine went stale — restart `morning watch` so employees stay online."
          : "Token linked but worker offline — run `morning watch` (or install the launchd agent) so /os Start is claimed.",
    });
  } else {
    checks.push({
      id: "cli_watch",
      level: "info",
      message: "Worker online — Company OS Start missions will be claimed automatically.",
    });
  }
  if (!gmail_connected) {
    checks.push({
      id: "gmail",
      level: "info",
      message: "Connect Gmail in Settings → Mail for the Email Agent on secretary instruct.",
    });
  } else if (gmail_expired) {
    checks.push({
      id: "gmail_expired",
      level: "error",
      message: "Gmail credential expired — reconnect with Google.",
    });
  } else if (gmail_send_capability === "reconsent_required") {
    checks.push({
      id: "gmail_send",
      level: "info",
      message: sendCapabilityReason(mail)
        || "Gmail is read-only for send — reconnect to grant send access.",
    });
  }
  if (!github_connected) {
    checks.push({
      id: "github",
      level: "info",
      message: "Connect GitHub to register repos for mission routing.",
    });
  } else if (github_expired) {
    checks.push({
      id: "github_expired",
      level: "error",
      message: "GitHub credential expired — reconnect with GitHub.",
    });
  } else if (repos_registered === 0) {
    checks.push({
      id: "repos",
      level: "error",
      message: "GitHub connected but no repos registered — mission routing has nowhere to go.",
    });
  }
  if (cli_linked && worker_online && !toolFlags.any_machine_tool_connected) {
    checks.push({
      id: "machine_tools",
      level: "warn",
      message: "Worker online but no Claude Code / Cursor / Codex / Gemini on PATH — Connect a local tool in Settings.",
    });
  } else {
    for (const t of machine_tools) {
      if (t.connected) {
        checks.push({
          id: `tool_${t.id}`,
          level: "info",
          message: `${t.label} connected via ${t.environment_label || "linked machine"}.`,
        });
      }
    }
  }
  /* Webhook checks. Deliberately `info`: none of these can be an `error`
   * without re-teaching the surface to treat an unverified state as a failure,
   * and the whole point is that unverified is neither pass nor fail. They are
   * worded so a founder reads the difference. */
  if (repos_registered > 0) {
    if (webhook_summary.reconsent_required > 0) {
      checks.push({
        id: "webhook_reconsent",
        level: "info",
        message: `${webhook_summary.reconsent_required} repo(s) have no webhook because this GitHub `
          + "connection predates webhook permission — reconnect GitHub to grant it. "
          + "Until then those repos receive no events.",
      });
    }
    if (webhook_summary.failed > 0) {
      checks.push({
        id: "webhook_failed",
        level: "info",
        message: `${webhook_summary.failed} repo(s) — GitHub refused the webhook install. `
          + "Usually the connected account does not administer the repository.",
      });
    }
    if (webhook_summary.never_checked > 0) {
      checks.push({
        id: "webhook_unverified",
        level: "info",
        message: `${webhook_summary.never_checked} repo(s) — whether the webhook exists on GitHub `
          + "has never been checked. UNKNOWN, not broken and not working.",
      });
    }
    if (webhook_summary.presence_stale > 0) {
      const hours = Math.round(WEBHOOK_PRESENCE_STALE_MS / 3600000);
      checks.push({
        id: "webhook_presence_stale",
        level: "info",
        message: `${webhook_summary.presence_stale} repo(s) — the last time GitHub was asked whether `
          + `the hook exists was more than ${hours}h ago. That answer is a record of the past, not `
          + "evidence about now; nothing has gone wrong, and nothing has been re-measured.",
      });
    }
    if (webhook_summary.receiving === 0) {
      checks.push({
        id: "webhook_delivery",
        level: "info",
        message: "No GitHub delivery has ever verified for this workspace. That is not proof "
          + "nothing works — it is the absence of proof that anything does.",
      });
    }
  }

  if (cli_linked && missions.length === 0) {
    checks.push({
      id: "first_run",
      level: "info",
      message: "Run morning in a repo — evidence will appear in Mission Control.",
    });
  }

  const operator = operatorSecretsHealth();
  const github_status = githubConnectorStatus({
    github_connected,
    github_login: conn?.github_login || null,
    repos_registered,
    operator,
    expired: github_expired,
    hook_capability: github_hook_capability,
    last_auth_error: conn?.last_auth_error || conn?.auth_error,
    token_expires_at: conn?.token_expires_at || conn?.expires_at,
  });
  const gmail_status = gmailConnectorStatus({
    gmail_connected,
    gmail_address: mail?.gmail_address || null,
    operator,
    expired: gmail_expired,
    send_capability: gmail_send_capability,
    last_auth_error: mail?.last_auth_error || mail?.auth_error,
    token_expires_at: mail?.token_expires_at || mail?.expires_at,
  });
  if (!operator.stwin_signing_jwk) {
    checks.push({
      id: "signing_key",
      level: "error",
      message: "Operator: STWIN_SIGNING_JWK is not set — cloud missions cannot sign steps.",
      operator_only: true,
    });
  }
  if (!operator.github_token) {
    checks.push({
      id: "platform_github",
      level: "warn",
      message: "Operator: GITHUB_TOKEN is not set — cloud PR missions will fail.",
      operator_only: true,
    });
  }
  if (github_connected && !operator.github_webhook_secret) {
    checks.push({
      id: "github_webhook_secret",
      level: "error",
      message: "Operator: GITHUB_WEBHOOK_SECRET unset — GitHub triggers will not verify.",
      operator_only: true,
    });
  }
  if (!operator.google_oauth) {
    checks.push({
      id: "gmail_oauth",
      level: "info",
      message: "Operator: GOOGLE_CLIENT_ID/SECRET not set — Gmail OAuth connect will fail in production.",
      operator_only: true,
    });
  }
  if (!operator.github_oauth) {
    checks.push({
      id: "github_oauth",
      level: "error",
      message: "Operator: GITHUB_CLIENT_ID/SECRET not set — GitHub Connect shows NOT CONFIGURED (PAT harness only).",
      operator_only: true,
    });
  }

  const blocking = integrationBlockingFailures({
    cli_linked,
    worker_online,
    queue_waiting,
    stuck_leases,
    operator,
    github_connected,
    repos_registered,
  });

  const ready =
    cli_linked
    && blocking.length === 0
    && checks.every((c) => {
      // Operator-only rows are visible to the owner (Connections / doctor) but
      // must not mark the workspace unready: a linked machine + connected repo
      // can be healthy while GITHUB_CLIENT_ID is still unset (PAT / harness),
      // and teammates never see these rows at all.
      if (c.operator_only) return true;
      if (c.level === "error") return false;
      if (c.id === "cli_watch" || c.id === "github") return true;
      return c.level !== "warn";
    });

  return {
    ok: ready,
    workspace: workspace_health,
    machine_tools,
    webhooks,
    webhook_summary,
    last_mission: missionSummary(missions[0]),
    checks,
    blocking,
    operator,
    github_status,
    gmail_status,
    mcp_url: "https://mcp.sessiontwin.ai/health",
  };
}
