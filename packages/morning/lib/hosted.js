/**
 * HOSTED MODE — a worker on a box that never sleeps, with no founder Mac.
 *
 * `morning watch --hosted` (or MORNING_HOSTED=1) runs headless:
 *
 *   plane credential   SESSIONTWIN_WORKER_TOKEN — stsa_… (a hosted-worker
 *                      token) or stwin_… (a CLI token). Taken out of the
 *                      environment at start (holdHostedToken) so no child
 *                      inherits it; held in memory; never written anywhere.
 *   plane              MORNING_API_BASE, else MORNING_SUPABASE_REF — the
 *                      environment only (never plane.json, never a file the
 *                      participant can write). Neither set: refused by name
 *                      (`no_plane`), with nothing sent.
 *   state              morningHome(): MORNING_HOME, else ~/.morning.
 *   label              MORNING_MACHINE_LABEL, else "Hosted worker".
 *   executor           ANTHROPIC_API_KEY, or a cloud provider
 *                      (CLAUDE_CODE_USE_BEDROCK=1 / CLAUDE_CODE_USE_VERTEX=1
 *                      with that provider's own credentials), checked by NAME
 *                      only — the value is never read into a message.
 *                      CLAUDE_CODE_OAUTH_TOKEN (a consumer Pro/Max subscription
 *                      token from `claude setup-token`) is accepted ONLY with
 *                      MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1, and then with a
 *                      printed notice: an always-on worker is not "ordinary,
 *                      individual usage", which is what consumer plan limits
 *                      assume (Anthropic, Claude Code legal page; legal audit
 *                      2026-11-13, L-17).
 *
 * There is no Keychain (MORNING_CREDENTIAL_STORE defaults to `file`, and
 * `keychain` is refused), no launchd or systemd (`watch install --hosted` is
 * refused: the host supervises), and no companion.
 *
 * What it writes is `MORNING_HOME/hosted.json`, 0600, metadata only:
 *   workspace_id, api_base, token_prefix (first 12 chars), bootstrapped_at —
 *   (api_base is what the pinned plane was, never where the token goes:
 *   MORNING_HOME is writable by the participant — see hostedPlaneMismatch) —
 *   and, when the plane confirms it refuses the token, refused_digest (a
 *   sha256 prefix, 16 hex — enough to tell two tokens apart, not the token)
 *   and refused_at. Never the token.
 *
 * A confirmed refusal does NOT revoke anything (there is no stored credential
 * to revoke — it lives in the host's environment). It stops the worker with
 * exit 78 (EX_CONFIG), and a restart with the same token inside ten minutes
 * stops at once without asking the plane: a supervisor that restarts on exit
 * must not turn one dead token into a 401 every few seconds. A different
 * token clears the latch.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { morningHome } from "./paths.js";
// A cycle with cloud.js (it asks hostedMode); every use below is at call time.
import { cloudTimeoutMs, classifyCloudRefusal, AUTH_FAILURES_BEFORE_REVOKE, AUTH_FAILURE_WINDOW_MS } from "./cloud.js";
import { configuredPlane } from "./plane.js";

export const HOSTED_TOKEN_ENV = "SESSIONTWIN_WORKER_TOKEN";
export const HOSTED_LABEL_ENV = "MORNING_MACHINE_LABEL";
export const DEFAULT_HOSTED_LABEL = "Hosted worker";
/** Accepted by default: API-billed or cloud-provider credentials. */
export const HOSTED_API_CREDENTIAL_ENVS = Object.freeze(["ANTHROPIC_API_KEY"]);
export const HOSTED_CLOUD_PROVIDER_SWITCHES = Object.freeze(["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]);
/** A consumer-subscription token. Accepted only behind the opt-in below. */
export const HOSTED_SUBSCRIPTION_TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
export const HOSTED_ALLOW_SUBSCRIPTION_ENV = "MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN";
/** Every name that can satisfy the executor check, under its own condition. */
export const EXECUTOR_CREDENTIAL_ENVS = Object.freeze([
  ...HOSTED_API_CREDENTIAL_ENVS, ...HOSTED_CLOUD_PROVIDER_SWITCHES, HOSTED_SUBSCRIPTION_TOKEN_ENV,
]);
export const HOSTED_SUBSCRIPTION_NOTICE =
  `notice: this hosted worker is running on ${HOSTED_SUBSCRIPTION_TOKEN_ENV}, a consumer Claude `
  + "subscription token, because " + HOSTED_ALLOW_SUBSCRIPTION_ENV + "=1. Anthropic's consumer plan "
  + "limits assume ordinary, individual usage; an always-on worker may not be that. For hosted "
  + "use, ANTHROPIC_API_KEY (or Bedrock / Vertex) is the supported credential.";
export const HOSTED_SUBSCRIPTION_NOT_OPTED_IN =
  `note: ${HOSTED_SUBSCRIPTION_TOKEN_ENV} is set, but a hosted worker does not run on a consumer `
  + `subscription token unless ${HOSTED_ALLOW_SUBSCRIPTION_ENV}=1 — set ANTHROPIC_API_KEY `
  + "(or CLAUDE_CODE_USE_BEDROCK=1 / CLAUDE_CODE_USE_VERTEX=1) instead.";
/** A refusal is a sentence and exit 2: something on this host must be set. */
export const HOSTED_EXIT_REFUSED = 2;
/** EX_CONFIG: the plane confirmed it refuses this worker's token. */
export const HOSTED_EXIT_TOKEN_REFUSED = 78;
/** A restart with a refused token inside this window stops without asking. */
export const HOSTED_REFUSAL_LATCH_MS = 10 * 60 * 1000;
const TOKEN_PREFIX_CHARS = 12;
const DIGEST_HEX = 16;

export const HOSTED_TOKEN_REFUSED_TEXT =
  "the hosted worker token was refused by the plane twice — this worker has stopped (exit 78). "
  + `Mint a new hosted worker token in Settings and set ${HOSTED_TOKEN_ENV} to it; `
  + "a restart with the same token stops at once.";

/** `--hosted` was given, or MORNING_HOSTED=1. */
export function hostedMode(env = process.env) {
  return String(env?.MORNING_HOSTED ?? "") === "1";
}

/**
 * The plane credential, held in this process's memory once `holdHostedToken`
 * has taken it out of process.env. Never written, never logged.
 */
let heldToken = "";

/** The plane pin `holdHostedToken` took from process.env at start, or null before it ran. */
let heldApiBase = null;

/**
 * TAKE THE BEARER OUT OF THE ENVIRONMENT BEFORE ANY CHILD EXISTS.
 *
 * SESSIONTWIN_WORKER_TOKEN is this worker's own bearer for /report (pending,
 * claim, steps, close). Left in process.env it is inherited by every child —
 * the agent participant (stwinChildEnv spreads process.env), the repo's test
 * commands, `claude -p`, git — and a mission's agent that can read it can
 * report on its own mission to the plane: a fakeable verdict. So in hosted mode
 * `bin/morning.js` calls this first, before any command is dispatched: the
 * value moves into this module's memory and the variable is deleted from
 * `env`. `hostedToken(process.env)` reads the held copy from then on.
 *
 * Outside hosted mode it does nothing — Mac mode never reads this variable.
 *
 * What it does NOT do (audit v2 F11, measured on Linux 2026-10-20): `delete`
 * cannot reach the process's initial environment, so `/proc/<this pid>/environ`
 * still holds the token for this process's life. The worker image closes that
 * where the process starts, not here: it runs this process (and tini) from
 * execute-only binaries, which makes them non-dumpable, so no process of the
 * same user — the participant — can open their environ
 * (deploy/Dockerfile, test/the-worker-image-keeps-its-plane-token-from-the-participant.test.js).
 * Started any other way, the environ is readable again — and even in the
 * image the rule holds only while the host's fs.suid_dumpable is not 1. Which
 * of those is true of a running worker is `tokenEnvironCheck`'s to say.
 *
 * @returns {boolean} true when hosted mode is on (whether or not a token was set)
 */
export function holdHostedToken(env = process.env) {
  if (!hostedMode(env)) return false;
  /* The plane pin is taken HERE, once, with the token — before any command
   * runs, any file is read or any child exists — and `hostedApiBase` answers
   * from this copy from now on. A later write to process.env, by whatever
   * route (audit v2 M8: `applyMorningServiceEnv` filled it from a file the
   * participant writes), cannot move where the token goes. */
  if (env === process.env) {
    heldApiBase = { base: hostedApiBase(env), source: apiBaseSource(env) };
  }
  if (env && HOSTED_TOKEN_ENV in env) {
    heldToken = String(env[HOSTED_TOKEN_ENV] ?? "").trim();
    delete env[HOSTED_TOKEN_ENV];
  }
  return true;
}

/**
 * WHO CAN READ THE PLANE TOKEN OUT OF /proc — measured on this process, for
 * `morning doctor --hosted` (audit v2 F11, roadmap item 8).
 *
 * `holdHostedToken` cannot reach the initial environment, so whether the
 * participant (same user) can read the token from `/proc/<pid>/environ`
 * depends on how this process was started: the worker image starts it from
 * an execute-only node, which the kernel makes non-dumpable — but only while
 * the host-global sysctl fs.suid_dumpable is not 1 (at 1, that exec leaves
 * the process dumpable). Rather than infer it from either, read the result:
 * a non-dumpable process's /proc entries are owned by root. So `pass` only
 * when /proc/self/environ is root's and this process is not root.
 *
 * Never `required`: a hosted worker on a plain Linux host is allowed, with
 * this row saying what it costs. Never a pass it did not measure: no /proc,
 * an environ it cannot stat, or an owner that is not a number is `skip`/`warn`.
 */
export function tokenEnvironCheck({
  platform = process.platform,
  uid = typeof process.getuid === "function" ? process.getuid() : null,
  environOwner = () => statSync("/proc/self/environ").uid,
  suidDumpable = () => readFileSync("/proc/sys/fs/suid_dumpable", "utf8").trim(),
} = {}) {
  const name = "Plane token in /proc";
  if (platform !== "linux") {
    return { name, state: "skip", required: false, detail: `no /proc on ${platform} — not measured` };
  }
  let owner;
  try {
    owner = environOwner();
  } catch (e) {
    return { name, state: "skip", required: false, detail: `/proc/self/environ could not be read (${e?.code || e?.message || e}) — not measured` };
  }
  let sysctl;
  try {
    sysctl = String(suidDumpable());
  } catch {
    sysctl = "unknown";
  }
  const fix = "start the worker from deploy/Dockerfile's image (morning on an execute-only node, started through env), "
    + "as a non-root user, on a host whose fs.suid_dumpable is 0 or 2 — at 1 the image cannot close this";
  if (uid === 0) {
    return { name, state: "warn", required: false, detail: `running as root — every process here, the participant included, can read every environ · fs.suid_dumpable=${sysctl}`, fix };
  }
  if (owner === 0) {
    return { name, state: "pass", required: false, detail: `this process is non-dumpable: its environ is root's, so no process of uid ${uid} — the participant — can read the token from it · fs.suid_dumpable=${sysctl}` };
  }
  return {
    name,
    state: "warn",
    required: false,
    detail: `this process's environ is owned by uid ${owner} — the participant, which runs as this user, can read the plane token from it · fs.suid_dumpable=${sysctl}`,
    fix,
  };
}

/**
 * The plane credential, or "" — from the environment (or, for process.env,
 * the copy `holdHostedToken` took out of it), never a file. Callers must not
 * log or write it; this function does neither.
 */
export function hostedToken(env = process.env) {
  const own = String(env?.[HOSTED_TOKEN_ENV] ?? "").trim();
  if (own) return own;
  return env === process.env ? heldToken : "";
}

/** "stsa" | "stwin" | null — never the token. */
export function hostedTokenKind(token) {
  const t = String(token || "");
  if (t.startsWith("stsa_") && t.length > 5) return "stsa";
  if (t.startsWith("stwin_") && t.length > 6) return "stwin";
  return null;
}

export function hostedTokenPrefix(token) {
  return String(token || "").slice(0, TOKEN_PREFIX_CHARS);
}

export function hostedTokenDigest(token) {
  return createHash("sha256").update(String(token || "")).digest("hex").slice(0, DIGEST_HEX);
}

/**
 * Where this worker sends its token. For process.env once `holdHostedToken`
 * has run, the copy it took at start — never the live environment.
 */
export function hostedApiBase(env = process.env) {
  if (env === process.env && heldApiBase) return heldApiBase.base;
  const p = configuredPlane(env, { packaged: false });
  return p && !p.error ? p.api_base : "";
}

/** Which setting named the pin: "MORNING_API_BASE" or "MORNING_SUPABASE_REF" ("" when none did). */
function apiBaseSource(env) {
  if (env === process.env && heldApiBase) return heldApiBase.source;
  const p = configuredPlane(env, { packaged: false });
  return p && !p.error ? p.source : "";
}

/** Why a hosted worker has no plane — the setting that is malformed, or the two it may set. */
function hostedPlaneProblem(env) {
  const p = configuredPlane(env, { packaged: false });
  if (p?.error) return p.error;
  return "hosted mode has no plane — set MORNING_API_BASE=<functions URL> (or MORNING_SUPABASE_REF=<project-ref>) "
    + "in this worker's own environment; there is no default plane";
}

export function hostedMachineLabel(env = process.env) {
  const l = String(env?.[HOSTED_LABEL_ENV] ?? "").trim();
  return l ? l.slice(0, 80) : DEFAULT_HOSTED_LABEL;
}

/** @param {unknown} v */
function nonEmpty(v) { return String(v ?? "").trim() !== ""; }
/** @param {unknown} v */
function on(v) { const s = String(v ?? "").trim().toLowerCase(); return s === "1" || s === "true"; }

let saidSubscription = null;
/** Once per process and per message: a notice on every poll is a notice nobody reads. */
function sayOnce(text, write) {
  if (saidSubscription === text) return;
  saidSubscription = text;
  try { write(`  ${text}\n`); } catch { /* stderr gone: nothing to tell */ }
}

/**
 * Which executor credential a HOSTED worker will use, by NAME, or null.
 *
 * Order: ANTHROPIC_API_KEY, then a cloud-provider switch, then — only with
 * MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1 — CLAUDE_CODE_OAUTH_TOKEN, which
 * prints HOSTED_SUBSCRIPTION_NOTICE. A subscription token without the opt-in is
 * NOT a credential here (null), and says why, so the refusal that follows is
 * not read as "you forgot to set it".
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ write?: (s: string) => void }} [opts]
 */
export function executorCredentialName(env = process.env, { write = (t) => process.stderr.write(t) } = {}) {
  const api = HOSTED_API_CREDENTIAL_ENVS.find((k) => nonEmpty(env?.[k]));
  if (api) return api;
  const cloud = HOSTED_CLOUD_PROVIDER_SWITCHES.find((k) => on(env?.[k]));
  if (cloud) return cloud;
  if (nonEmpty(env?.[HOSTED_SUBSCRIPTION_TOKEN_ENV])) {
    if (on(env?.[HOSTED_ALLOW_SUBSCRIPTION_ENV])) {
      sayOnce(HOSTED_SUBSCRIPTION_NOTICE, write);
      return HOSTED_SUBSCRIPTION_TOKEN_ENV;
    }
    sayOnce(HOSTED_SUBSCRIPTION_NOT_OPTED_IN, write);
  }
  return null;
}

/**
 * Hosted mode reads no Keychain. When the store is unset, it is the file store;
 * an explicit value is left for `hostedRefusal` to judge.
 */
export function applyHostedDefaults(env = process.env) {
  if (!hostedMode(env)) return;
  if (String(env.MORNING_CREDENTIAL_STORE ?? "") === "") env.MORNING_CREDENTIAL_STORE = "file";
}

export function hostedRecordPath(env = process.env) {
  return join(morningHome({ env }), "hosted.json");
}

/** The record, or null when absent or unreadable. */
export function readHostedRecord(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(hostedRecordPath(env), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Atomic 0600 write (temp + fsync + rename). Refuses anything named token. */
function writeHostedRecord(rec, env = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(rec || {})) {
    if (v === undefined || k === "token") continue;
    clean[k] = v;
  }
  const dir = morningHome({ env });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "hosted.json");
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeSync(fd, `${JSON.stringify(clean, null, 2)}\n`);
    try { fsyncSync(fd); } catch { /* some filesystems refuse fsync */ }
    closeSync(fd);
    fd = undefined;
    try { chmodSync(tmp, 0o600); } catch { /* ignore */ }
    renameSync(tmp, file);
    return true;
  } catch {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } }
    try { unlinkSync(tmp); } catch { /* never leave scratch */ }
    return false;
  }
}

function patchHostedRecord(patch, env = process.env) {
  return writeHostedRecord({ ...(readHostedRecord(env) || {}), ...patch }, env);
}

/**
 * Does MORNING_HOME already hold a Mac's link? `connect` / `link` write
 * cloud.json with a workspace_id and a token_prefix. A hosted worker beside it
 * would share — and its bookkeeping could overwrite — that link.
 */
function macLinkIn(env) {
  try {
    const meta = JSON.parse(readFileSync(join(morningHome({ env }), "cloud.json"), "utf8"));
    return Boolean(meta && typeof meta === "object" && (meta.workspace_id || meta.token_prefix));
  } catch (err) {
    // Present but unreadable is not "no link": refuse rather than guess.
    return err?.code !== "ENOENT";
  }
}

/**
 * Why this host cannot run a hosted worker as configured — or null.
 * Every refusal is exit 2 and names what to set. None prints the token.
 *
 * @returns {null | { code: 2, reason: string, error: string }}
 */
export function hostedRefusal(env = process.env) {
  const token = hostedToken(env);
  const refuse = (reason, error) => ({ ok: false, code: HOSTED_EXIT_REFUSED, exit: HOSTED_EXIT_REFUSED, phase: "hosted", reason, error });
  if (!token) {
    return refuse(
      "no_token",
      `hosted mode has no plane credential — set ${HOSTED_TOKEN_ENV} to a hosted worker token (stsa_…) `
        + "or a CLI token (stwin_…) minted in Settings.",
    );
  }
  if (!hostedTokenKind(token)) {
    return refuse(
      "token_kind",
      `${HOSTED_TOKEN_ENV} is set, but it is neither a hosted worker token (stsa_…) nor a CLI token (stwin_…) — `
        + `set ${HOSTED_TOKEN_ENV} to one minted in Settings. (The value is not printed.)`,
    );
  }
  if (!hostedApiBase(env)) {
    return refuse("no_plane", hostedPlaneProblem(env));
  }
  if (String(env.MORNING_CREDENTIAL_STORE ?? "").toLowerCase() === "keychain") {
    return refuse(
      "keychain",
      "hosted mode never reads a Keychain, and MORNING_CREDENTIAL_STORE=keychain asks it to — "
        + "unset MORNING_CREDENTIAL_STORE or set MORNING_CREDENTIAL_STORE=file.",
    );
  }
  if (macLinkIn(env)) {
    const where = morningHome({ env });
    return refuse(
      "mac_link",
      `MORNING_HOME (${where}) already holds a Mac's link (cloud.json) — a hosted worker there would share `
        + "and could overwrite it. Set MORNING_HOME to a fresh, empty directory for the hosted worker.",
    );
  }
  return null;
}

/**
 * A token the plane already refused, latched: exit 78 without asking again.
 * A different token clears the latch (and its failure count).
 *
 * @returns {null | { ok: false, exit: 78, phase: "credential", reason: string, error: string }}
 */
export function hostedLatchRefusal(env = process.env, nowMs = Date.now()) {
  const rec = readHostedRecord(env);
  if (!rec?.refused_digest) return null;
  const digest = hostedTokenDigest(hostedToken(env));
  if (rec.refused_digest !== digest) {
    patchHostedRecord({ refused_digest: undefined, refused_at: undefined, auth_failures: undefined }, env);
    return null;
  }
  const at = Date.parse(rec.refused_at || "");
  if (!Number.isFinite(at) || nowMs - at > HOSTED_REFUSAL_LATCH_MS) return null;
  return tokenRefusedResult();
}

function tokenRefusedResult() {
  return {
    ok: false,
    exit: HOSTED_EXIT_TOKEN_REFUSED,
    phase: "credential",
    reason: "hosted_token_refused",
    error: HOSTED_TOKEN_REFUSED_TEXT,
  };
}

/**
 * One credential-shaped refusal of the env token, counted in hosted.json — the
 * same confirmation rule as a Mac (`AUTH_FAILURES_BEFORE_REVOKE` inside
 * `AUTH_FAILURE_WINDOW_MS`), counted per token digest. On confirmation the
 * latch is written. Nothing is revoked: there is no stored credential.
 *
 * @returns {boolean} true when this refusal confirms it
 */
export function noteHostedAuthFailure(reason = "unauthorized", env = process.env, nowMs = Date.now()) {
  const digest = hostedTokenDigest(hostedToken(env));
  const rec = readHostedRecord(env) || {};
  const prior = rec.auth_failures && typeof rec.auth_failures === "object" ? rec.auth_failures : null;
  const firstAt = Date.parse(prior?.first_at || "");
  const live = prior && prior.digest === digest && Number.isFinite(firstAt) && nowMs - firstAt <= AUTH_FAILURE_WINDOW_MS;
  const count = (live ? Number(prior.count) || 0 : 0) + 1;
  const confirmed = count >= AUTH_FAILURES_BEFORE_REVOKE;
  const wrote = writeHostedRecord({
    ...rec,
    auth_failures: confirmed ? undefined : {
      count,
      digest,
      first_at: live ? prior.first_at : new Date(nowMs).toISOString(),
      last_reason: String(reason).slice(0, 200),
    },
    ...(confirmed ? { refused_digest: digest, refused_at: new Date(nowMs).toISOString() } : {}),
  }, env);
  // A count that could not be written down is not a count (cloud.js rule).
  return wrote && confirmed;
}

/** A call got through: forget a pending count. Writes only when there is one. */
export function noteHostedSuccess(env = process.env) {
  const rec = readHostedRecord(env);
  if (rec?.auth_failures) patchHostedRecord({ auth_failures: undefined }, env);
}

/** The result `cloudPost` hands back when a hosted refusal is confirmed. */
export function hostedTokenRefused(status, error) {
  return { ...tokenRefusedResult(), status, plane_error: error };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryDelayMs(env) {
  const n = Number(env?.MORNING_HOSTED_RETRY_MS);
  return Number.isFinite(n) && n >= 0 ? n : 2000;
}

/**
 * Ask the plane which workspace this token belongs to: POST `{action:"status"}`
 * to `<base>/report` with the bearer and NO workspace_id (the plane takes the
 * workspace from the credential). Records the answer in hosted.json.
 *
 * A credential-shaped refusal is counted, and the bootstrap asks once more
 * after a short wait — one 401 is not proof (the platform has sent 401 for a
 * rate limit). The second confirms: latched, exit 78.
 *
 * A plane that cannot be reached is not a refusal: when hosted.json already
 * records a workspace for this token's prefix, the worker keeps it (a restart
 * during a plane outage is the same worker); otherwise it reports the failure.
 *
 * @returns {Promise<{ok: true, workspace_id: string, api_base: string, recorded: boolean, from_record?: boolean}
 *   | {ok: false, exit?: number, phase: string, reason: string, error: string}>}
 */
export async function hostedBootstrap({ env = process.env, fetchImpl = globalThis.fetch, nowMs } = {}) {
  const refusal = hostedRefusal(env);
  if (refusal) return refusal;
  const latched = hostedLatchRefusal(env, nowMs ?? Date.now());
  if (latched) return latched;

  const token = hostedToken(env);
  const base = hostedApiBase(env);
  const prefix = hostedTokenPrefix(token);
  for (let attempt = 1; ; attempt += 1) {
    let res;
    let data = {};
    try {
      res = await fetchImpl(`${base}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "status" }),
        signal: AbortSignal.timeout(cloudTimeoutMs(env)),
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      return unreachable(env, base, prefix, `${base} could not be reached: ${err?.name === "TimeoutError" ? "timed out" : err?.message || err}`);
    }
    if (res.ok && data && typeof data.workspace_id === "string" && data.workspace_id) {
      const prior = readHostedRecord(env) || {};
      const sameToken = prior.token_prefix === prefix;
      const recorded = writeHostedRecord({
        // A different token or workspace starts a fresh record.
        ...(sameToken && prior.workspace_id === data.workspace_id ? prior : {}),
        workspace_id: data.workspace_id,
        api_base: base,
        token_prefix: prefix,
        bootstrapped_at: new Date(nowMs ?? Date.now()).toISOString(),
        auth_failures: undefined,
        refused_digest: undefined,
        refused_at: undefined,
      }, env);
      if (!recorded) {
        return {
          ok: false,
          phase: "bootstrap",
          reason: "record_unwritable",
          error: `could not write ${hostedRecordPath(env)} — set MORNING_HOME to a writable directory`,
        };
      }
      return { ok: true, workspace_id: data.workspace_id, api_base: base, recorded: true, plan: data.plan ?? null };
    }
    if (res.ok) {
      return unreachable(env, base, prefix, `${base}/report answered ${res.status} without a workspace_id`);
    }
    const { credentialShaped } = classifyCloudRefusal(res.status, data?.error);
    if (!credentialShaped) {
      return unreachable(env, base, prefix, `${base}/report answered ${res.status}${data?.error ? `: ${String(data.error).slice(0, 200)}` : ""}`);
    }
    const confirmed = noteHostedAuthFailure(data?.error || `http_${res.status}`, env, nowMs ?? Date.now());
    if (confirmed) return hostedTokenRefused(res.status, data?.error || null);
    if (attempt >= AUTH_FAILURES_BEFORE_REVOKE) {
      return {
        ok: false,
        phase: "bootstrap",
        reason: "auth_unconfirmed",
        error: `the plane refused ${HOSTED_TOKEN_ENV} once (${res.status}); not yet confirmed — the next start asks again`,
      };
    }
    await sleep(retryDelayMs(env));
  }
}

function unreachable(env, base, prefix, error) {
  const rec = readHostedRecord(env);
  if (rec?.workspace_id && rec.token_prefix === prefix && rec.api_base === base) {
    return { ok: true, workspace_id: rec.workspace_id, api_base: base, recorded: false, from_record: true, warning: error };
  }
  return { ok: false, phase: "bootstrap", reason: "plane_unreachable", error };
}

/**
 * THE PLANE IS PINNED WHERE THE PARTICIPANT CANNOT WRITE (audit v2 M8, attack
 * A2). The token goes only to `hostedApiBase(env)` — MORNING_API_BASE in this
 * worker's own environment, else MORNING_SUPABASE_REF's plane, taken once by
 * `holdHostedToken` at start; a hosted worker fills nothing from
 * sessiontwin-service.env (`applyMorningServiceEnv`), which sits in the same
 * volume. hosted.json lives in MORNING_HOME, which in the worker image is the
 * `node` user's, and the participant runs as `node`: read as a destination, a
 * rewritten `api_base` there handed `Authorization: Bearer stsa_…` to whatever
 * plane the participant named on the next call. So the record's `api_base` is
 * never a destination. It is checked against the pin, and a record that names
 * another plane is no link at all — refused by name (`hostedUnlinkedRefusal`,
 * the doctor's `Plane address` row) until a bootstrap against the pinned plane
 * records it again.
 *
 * @returns {null | { recorded: string, pinned: string }} null when the record
 *   is absent, names no plane, or names the pinned one
 */
export function hostedPlaneMismatch(env = process.env, rec = readHostedRecord(env)) {
  if (!rec || rec.api_base === undefined) return null;
  const pinned = hostedApiBase(env);
  const recorded = typeof rec.api_base === "string" ? rec.api_base : JSON.stringify(rec.api_base);
  return recorded === pinned ? null : { recorded, pinned };
}

/**
 * `morning doctor --hosted`'s `Plane address` row: where this worker sends its
 * token, and whether hosted.json — which the participant can write — agrees.
 * Read BEFORE the doctor's bootstrap, which re-records the pinned plane and so
 * would erase the evidence. A disagreement is a warning, not a failure: the
 * token was never sent there (hostedCloudConfig refuses the record), and an
 * operator who changed MORNING_API_BASE on an old volume sees the same row once.
 */
export function hostedPlaneCheck(env = process.env) {
  const name = "Plane address";
  const pinned = hostedApiBase(env);
  const source = apiBaseSource(env);
  if (!pinned) {
    return {
      name,
      state: "fail",
      required: true,
      detail: hostedPlaneProblem(env),
      fix: "set MORNING_API_BASE=<functions URL> (or MORNING_SUPABASE_REF=<project-ref>) in this worker's environment, then restart it",
    };
  }
  const mismatch = hostedPlaneMismatch(env);
  if (mismatch) {
    return {
      name,
      state: "warn",
      required: false,
      detail: `hosted.json named ${mismatch.recorded}, not ${pinned} (${source}) — refused; the token is sent only to ${pinned}`,
      fix: "if you did not change MORNING_API_BASE, something in this container wrote MORNING_HOME — the participant runs as the same user",
    };
  }
  return {
    name,
    state: "pass",
    required: false,
    detail: `the token is sent only to ${pinned} (${source}, in this worker's own environment) — hosted.json is a record, never a destination`,
  };
}

/**
 * The link `loadCloudConfig` returns in hosted mode — or null when this host
 * has not bootstrapped this token against the pinned plane. Never reads the CLI
 * token store, and never takes the plane's address from hosted.json.
 */
export function hostedCloudConfig(env = process.env) {
  const token = hostedToken(env);
  if (!token || !hostedTokenKind(token)) return null;
  // No pinned plane: no link. (An empty api_base would let a caller fall back to plane.json.)
  if (!hostedApiBase(env)) return null;
  const rec = readHostedRecord(env);
  if (!rec?.workspace_id || rec.token_prefix !== hostedTokenPrefix(token)) return null;
  if (rec.refused_digest && rec.refused_digest === hostedTokenDigest(token)) return null;
  if (hostedPlaneMismatch(env, rec)) return null;
  return {
    token,
    workspace_id: rec.workspace_id,
    api_base: hostedApiBase(env),
    token_prefix: rec.token_prefix,
    hosted: true,
  };
}

/** The sentence for a hosted.json that names a plane other than the pinned one. Never the token. */
export function planeMismatchText({ recorded, pinned }, env = process.env) {
  return `${hostedRecordPath(env)} names the plane ${recorded}, but this worker sends its token only to ${pinned} `
    + "(MORNING_API_BASE in its own environment, else MORNING_SUPABASE_REF's plane) — the record was refused, and "
    + "nothing was sent to the plane it names. Something wrote MORNING_HOME after the bootstrap; "
    + "a restart bootstraps against the pinned plane again.";
}

/**
 * What a hosted worker that is not (yet) bootstrapped is told. Names
 * SESSIONTWIN_WORKER_TOKEN, never `morning connect`.
 */
export function hostedUnlinkedRefusal(env = process.env) {
  const refusal = hostedRefusal(env);
  if (refusal) return { ...refusal, hosted: true };
  const latched = hostedLatchRefusal(env);
  if (latched) return { ...latched, hosted: true };
  const mismatch = hostedPlaneMismatch(env);
  if (mismatch) {
    const error = planeMismatchText(mismatch, env);
    return {
      ok: false,
      phase: "link",
      hosted: true,
      reason: "plane_mismatch",
      error,
      blocked: {
        missing: "a hosted.json recorded by the pinned plane",
        why: error,
        do: "Restart the worker (`morning watch --hosted`) so it bootstraps against the pinned plane, "
          + "and find what in this container wrote MORNING_HOME.",
      },
    };
  }
  return {
    ok: false,
    phase: "link",
    hosted: true,
    error: `hosted worker not bootstrapped — ${HOSTED_TOKEN_ENV} has not been accepted by the plane on this host yet`,
    blocked: {
      missing: `a bootstrapped ${HOSTED_TOKEN_ENV}`,
      why: `MORNING_HOME holds no hosted.json for the token in ${HOSTED_TOKEN_ENV}.`,
      do: `Set ${HOSTED_TOKEN_ENV} to a hosted worker token from Settings and start \`morning watch --hosted\`.`,
    },
  };
}

/**
 * In hosted mode without --demo, a cli://claude-code mission needs an executor
 * credential in the environment. Checked by name; the value is never read
 * into a message. null when the mission may be claimed.
 */
export function hostedExecutorRefusal(mission, env = process.env) {
  if (!hostedMode(env)) return null;
  const need = String(mission?.executor || "").trim();
  if (need !== "cli://claude-code") return null;
  if (executorCredentialName(env)) return null;
  return {
    ok: false,
    phase: "executor",
    error: `this hosted worker has no executor credential for ${need} — set ANTHROPIC_API_KEY `
      + "(or CLAUDE_CODE_USE_BEDROCK=1 / CLAUDE_CODE_USE_VERTEX=1) in its environment; "
      + `CLAUDE_CODE_OAUTH_TOKEN counts only with ${HOSTED_ALLOW_SUBSCRIPTION_ENV}=1; nothing was claimed`,
    blocked: {
      missing: "an executor credential (ANTHROPIC_API_KEY, or Bedrock / Vertex; CLAUDE_CODE_OAUTH_TOKEN "
        + `only with ${HOSTED_ALLOW_SUBSCRIPTION_ENV}=1)`,
      why: `Mission requires ${need}, and a hosted worker has no Claude login of its own.`,
      do: "Set ANTHROPIC_API_KEY on the host (or a cloud provider) and restart the worker — no claim was spent.",
    },
  };
}
