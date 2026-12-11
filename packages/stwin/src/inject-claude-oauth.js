/**
 * HOW A CLAUDE PARTICIPANT AUTHENTICATES — AND THE ONE THING THIS RUNTIME
 * NEVER DOES TO GET THERE.
 *
 * The file keeps its old name so its history stays findable. What it used to
 * do is the defect: it read the operator's Claude.ai OAuth access AND refresh
 * token out of the macOS login keychain (the generic-password item Claude Code
 * keeps its own login in, read with `security`) and injected both into a
 * process running as a different OS user. Anthropic's Claude Code legal page (fetched 2026-11-13):
 *
 *   "developers may not collect, store, or intermediate Claude.ai credentials
 *    or session tokens — sign-in to a Claude account must complete through
 *    Anthropic's own flow."
 *
 * Lifting an existing login out of the keychain and handing it to another
 * process is intermediating a session token, whatever the intent. Legal audit
 * 2026-11-13, finding L-01. So this module no longer reads any credential
 * store, never spawns `security`, and never puts a refresh token in a child.
 *
 * THE THREE WAYS A CLAUDE CHILD MAY AUTHENTICATE, in the order they are taken:
 *
 *   1. An API credential the OPERATOR provided in their own environment —
 *      ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN / CLAUDE_API_KEY), or a
 *      cloud provider (CLAUDE_CODE_USE_BEDROCK=1 / CLAUDE_CODE_USE_VERTEX=1
 *      with that provider's own credentials).
 *   2. A CLAUDE_CODE_OAUTH_TOKEN the operator minted THEMSELVES with
 *      `claude setup-token` (Anthropic's documented path for scripts) and
 *      exported. Passed through exactly as given. Never looked up anywhere.
 *   3. The child OS user's OWN `claude` login, made through Anthropic's own
 *      flow: `sudo -u <agent-user> claude auth login`, once. The runtime asks
 *      that user's `claude auth status` whether it is logged in and reads
 *      nothing but the exit code. The CLI holds its own credential; this
 *      process never sees it.
 *
 * None of the three → the launch is REFUSED, and the refusal names all three
 * (CLAUDE.md rule 7: refuse loudly; a refusal names the way out).
 *
 * Never log credential values.
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/** API-billed credentials the operator may provide. Same list the subscription
 * preference strips on opt-in — imported there, not duplicated. */
export const CLAUDE_API_CREDENTIAL_ENVS = Object.freeze([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_API_KEY",
]);

/** Cloud-provider switches Claude Code reads; the provider's own credential
 * chain (AWS / GCP) does the authenticating, not anything this runtime holds. */
export const CLAUDE_CLOUD_PROVIDER_SWITCHES = Object.freeze([
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
]);

/** The operator-minted long-lived token (`claude setup-token`). */
export const CLAUDE_OPERATOR_TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";

/**
 * Names that must NEVER reach a child. A refresh token is the half of a
 * Claude.ai login that renews it — forwarding it is forwarding the login.
 * Removed even when the operator's own environment carries one.
 */
export const FORBIDDEN_CHILD_AUTH_ENVS = Object.freeze([
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
]);

/** How long `claude auth status` may take before it counts as "not logged in". */
export const LOGIN_PROBE_TIMEOUT_MS = 30_000;

/**
 * What an operator reads when no way is available. Each line is a command the user
 * can run; none of them is "let the runtime fetch your login".
 */
export const CLAUDE_AUTH_WAYS_OUT = Object.freeze([
  "export ANTHROPIC_API_KEY=<your Console API key> (or CLAUDE_CODE_USE_BEDROCK=1 / "
    + "CLAUDE_CODE_USE_VERTEX=1 with that provider's credentials) before starting stwin",
  "run `claude setup-token` yourself and export CLAUDE_CODE_OAUTH_TOKEN=<that token> "
    + "before starting stwin",
  "sign the agent user in through Anthropic's own flow, once: "
    + "`sudo -u <agent-user> claude auth login` (no agent user: `claude auth login`)",
]);

export function claudeAuthRefusalText(detail) {
  return "this Claude participant has no way to authenticate"
    + (detail ? ` (${detail})` : "")
    + ", so it was not launched. This runtime never reads your Claude login from the keychain. "
    + "Choose one:\n"
    + CLAUDE_AUTH_WAYS_OUT.map((w, i) => `  ${i + 1}. ${w}`).join("\n");
}

/** @param {unknown} v */
function present(v) {
  return v != null && String(v).trim().length > 0;
}

/** @param {unknown} v */
function switchedOn(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return s === "1" || s === "true";
}

/* ── A LAUNCH INTO A TEMP HOME IS A TEST ─────────────────────────────────────
 *
 * Kept from the old module, for a narrower job. Measured 2026-10-08: attack
 * suites launch a `claude-fast` adapter with `env: { HOME: <scratch> }`. The
 * login probe below runs the participant's own `claude auth status`, and a test
 * must not ask the operator's real CLI about the operator's real login. So a
 * launch whose HOME resolves under a temp root is NOT PROBED.
 *
 * WHAT THAT COSTS, said rather than hidden (rule 11): for a temp-HOME launch the
 * third way is UNVERIFIED, not verified. Such a launch proceeds labelled
 * `STWIN_CLAUDE_AUTH=unprobed_temp_home` with a stderr line — it is not refused,
 * and it is not counted as authenticated. It cannot obtain a credential this
 * way: nothing is injected, so the child has exactly what its environment
 * already held. */
function real(p) {
  let cur = resolve(p);
  const tail = [];
  for (;;) {
    try { return join(realpathSync(cur), ...tail); } catch { /* climb */ }
    const parent = dirname(cur);
    if (parent === cur) return resolve(p);
    tail.unshift(basename(cur));
    cur = parent;
  }
}

function under(path, root) {
  if (!root || root === sep) return false;
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** @param {Record<string, string | undefined>} env */
export function tempHomeLaunch(env = process.env) {
  const home = env?.HOME;
  if (typeof home !== "string" || !home.trim()) return false;
  const homes = [real(home), resolve(home)];
  const literal = [tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"].map((r) => resolve(r));
  const roots = new Set([...literal, ...literal.map(real)]);
  for (const root of roots) {
    for (const h of homes) if (under(h, root)) return true;
  }
  return false;
}

/**
 * Ask the CHILD's own `claude` whether it is logged in. Reads the exit code
 * only — stdout is discarded unread, so no account detail passes through here.
 *
 * @param {{ command: string, argv: string[] }} spawnSpec the participant's
 *   command, already wrapped exactly as the launch will wrap it (sudo -u, sandbox).
 * @param {Record<string, string | undefined>} env the env the child will get
 * @param {typeof spawnSync} [run]
 * @returns {boolean}
 */
export function probeChildClaudeLogin(spawnSpec, env, run = spawnSync) {
  const r = run(spawnSpec.command, spawnSpec.argv, {
    env,
    stdio: ["ignore", "ignore", "ignore"],
    timeout: LOGIN_PROBE_TIMEOUT_MS,
  });
  return r?.error == null && r?.status === 0;
}

/**
 * Decide how a Claude child authenticates. Never reads a credential store.
 *
 * @param {Record<string, string | undefined>} baseEnv the env the child will receive
 * @param {{ probe?: () => boolean }} [opts] `probe` answers "is the child
 *   user's own `claude` logged in?". Absent probe = cannot answer = not taken.
 * @returns {{
 *   env: Record<string, string | undefined>,
 *   source: "api_key"|"cloud_provider"|"operator_oauth_token"|"agent_user_login"|"unprobed_temp_home"|null,
 *   removed: string[],
 *   refusal: string | null,
 * }}
 */
export function resolveClaudeChildAuth(baseEnv = process.env, opts = {}) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...baseEnv };
  const removed = [];
  for (const k of FORBIDDEN_CHILD_AUTH_ENVS) {
    if (k in env) { removed.push(k); delete env[k]; }
  }
  const done = (source) => ({ env, source, removed, refusal: null });

  if (CLAUDE_API_CREDENTIAL_ENVS.some((k) => present(env[k]))) return done("api_key");
  if (CLAUDE_CLOUD_PROVIDER_SWITCHES.some((k) => switchedOn(env[k]))) return done("cloud_provider");
  if (present(env[CLAUDE_OPERATOR_TOKEN_ENV])) return done("operator_oauth_token");

  if (tempHomeLaunch(env)) return done("unprobed_temp_home");

  let loggedIn = false;
  if (typeof opts.probe === "function") {
    try { loggedIn = opts.probe() === true; } catch { loggedIn = false; }
  }
  if (loggedIn) return done("agent_user_login");

  return {
    env,
    source: null,
    removed,
    refusal: claudeAuthRefusalText(
      typeof opts.probe === "function"
        ? "no API key, no cloud provider, no CLAUDE_CODE_OAUTH_TOKEN, and the agent user's `claude auth status` did not report a login"
        : "no API key, no cloud provider, no CLAUDE_CODE_OAUTH_TOKEN, and the agent user's login could not be asked",
    ),
  };
}
