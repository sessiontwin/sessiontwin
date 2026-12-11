import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  chmodSync,
  openSync,
  writeSync,
  fsyncSync,
  closeSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { morningHome } from "./paths.js";
import { planeBaseFor, planeProblem } from "./plane.js";
import { createHash } from "node:crypto";
import {
  storeCliToken,
  loadCliToken,
  clearCliToken,
  clearAllCliTokens,
  resolveActiveToken,
  tokenTtlMs,
} from "./credential-store.js";
import { materializedTreeDigest } from "./knowledge-pack.js";
import { attemptCostEvidence, redactSecrets, redactSecretsDeep } from "./ledger.js";
import { boundStep } from "./step-bounds.js";
// Hosted mode (lib/hosted.js): the plane credential comes from the environment,
// the link from MORNING_HOME/hosted.json, and the CLI token store is never read.
import {
  hostedMode,
  hostedCloudConfig,
  noteHostedAuthFailure,
  noteHostedSuccess,
  hostedTokenRefused,
} from "./hosted.js";
// The runtime's own write-lease ceiling. Read, never restated — see FLEET_DECLARED.
import { MAX_WRITERS } from "stwin/fleet/leases";

/**
 * THIS WORKER CAN RUN A FLEET, AND HAS TO SAY SO.
 *
 * A fleet mission is its own kind server-side (`fleet_queue`), which already
 * hides it from `isClaimableByMachine`. The declaration below is the SECOND,
 * independent lock on the same door (`workerAcceptsFleet` in
 * sessiontwin/supabase/functions/_shared/fleet-streams.ts): a fleet is listed
 * and leased only to a worker that said, in the request, that it knows what one
 * is. An older `morning` sends nothing here, so it can never be handed N streams
 * to run as one ordinary mission and report a result nobody asked for.
 *
 * It is UNCONDITIONAL and it is a statement about this BUILD, not about this
 * machine's mood: `lib/fleet-claim.js` is present, `runClaimedFleet` is wired
 * into `watchOnce`, and whether a fleet can actually run tonight — the
 * participant's reach into the worktree — is measured per-run by the pre-flight
 * there, which refuses loudly rather than claiming and dying N times.
 *
 * It is sent as its own field rather than as a `"fleet"` entry in `tools`.
 * `tools` is the list of EXECUTORS this machine has on PATH — `executorClaimAllowed`
 * matches a mission's executor against it — and "fleet" is not one of those.
 * The server accepts either spelling; only one of them is true.
 */
const FLEET_DECLARED = true;

/**
 * Parallel streams a fleet claim may ask this worker for.
 *
 * `stwin/src/fleet/leases.js` sets MAX_WRITERS and `fleetRun` clamps
 * `--concurrency` with it, so it is the number the machine can actually hold.
 * This used to be a literal `4` here — above the real cap — which meant the one
 * number the cloud was told about our parallelism was the wrong one.
 */
export const FLEET_MAX_STREAMS = MAX_WRITERS;

function cloudPaths() {
  // MORNING_HOME, else ~/.morning — one resolver for every morning-owned path.
  const dir = morningHome();
  return { dir, file: join(dir, "cloud.json") };
}

export function cloudConfigPath() {
  return cloudPaths().file;
}

/**
 * WHAT THE CONFIG READ ACTUALLY FOUND — three answers, never two.
 *
 * `readMeta` used to return `null` both for "this machine has never been
 * linked" and for "the bytes on disk are not JSON". Those are opposite facts.
 * The first says there is nothing to protect; the second says there is
 * something on disk and we could not read it, which is the moment to STOP.
 * Collapsing them is what let a bookkeeping write author the whole file from
 * `{}` — see `patchMeta` — and it is also what made `doctor` print "not linked"
 * over a machine that was linked and whose config had been shredded.
 *
 * §38: an unreadable measurement is UNKNOWN, and unknown is its own state.
 *
 * @returns {{state: "absent"|"unreadable"|"ok", meta: object|null, error: string|null}}
 */
function readMetaOutcome() {
  const { file } = cloudPaths();
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { state: "absent", meta: null, error: null };
    return { state: "unreadable", meta: null, error: err?.message || String(err) };
  }
  try {
    const parsed = JSON.parse(raw);
    // A JSON scalar is not a config. `null`, `3` and `"x"` all parse.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { state: "unreadable", meta: null, error: "cloud.json is not a JSON object" };
    }
    return { state: "ok", meta: parsed, error: null };
  } catch (err) {
    return { state: "unreadable", meta: null, error: err?.message || String(err) };
  }
}

/**
 * The parsed config, or null for BOTH absent and unreadable.
 *
 * Kept in this shape for the read-only callers that genuinely only want "the
 * config, if there is a usable one" — `loadCloudConfig`, `cachedCloudPlan`,
 * `probeCloud`. Every caller that WRITES goes through `readMetaOutcome`,
 * because for a writer the difference decides whether it may write at all.
 */
function readMeta() {
  return readMetaOutcome().meta;
}

/**
 * A reader must never be able to observe a half-written config.
 *
 * MEASURED IN THIS WORKTREE, 2026-08-11, against the previous `writeFileSync`
 * implementation. Two processes calling `noteCloudSuccess()` in a loop under a
 * sandboxed HOME — which is exactly two `morning watch` workers on one machine,
 * only faster — with a third process reading the file:
 *
 *     workers=2  writes=6000   reads=21500   unparseable reads=3217 (15%)
 *     final cloud.json: { "last_success_at": "2026-08-11T19:58:56.715Z" }
 *
 * Three runs of two workers, three corruptions. Six workers, 36000 writes:
 * 12746 of 42500 reads unparseable, and the surviving file was, again, that one
 * bookkeeping key and nothing else — byte for byte the file found on the
 * founder's machine that night, with `workspace_id`, `api_base`, `token_prefix`,
 * `linked_at` and `credential_store` gone.
 *
 * One run ended worse than that, and the artifact is worth keeping:
 *
 *     { "last_success_at": "…" } //sessiontwin-ai.base44.app/api/functions", …
 *
 * A short write landed at offset 0 of a longer file and left the old tail
 * behind. That file is not a config missing some fields — it is not JSON at
 * all, and no read will ever recover it. `writeFileSync` truncates and then
 * writes as two separate steps, so a second writer's O_TRUNC can land between
 * the first writer's open and its write; the length that survives is whichever
 * write was longer, and the bytes are whichever landed last.
 *
 * So: write a temp file in the SAME directory, fsync it, then `rename`. POSIX
 * rename is atomic — a reader holds either the whole old file or the whole new
 * one, and there is no instant at which the credential is a fragment. The temp
 * name carries pid and randomness so two writers cannot collide on the scratch
 * file either.
 */
function writeMetaFile(meta, { beforeRename = null } = {}) {
  const { dir, file } = cloudPaths();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore on platforms that don't support chmod */
  }

  const body = `${JSON.stringify(meta, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeSync(fd, body);
    // Durable before it is visible: a rename that outruns its own contents
    // would survive a power loss as an empty credential, which is the failure
    // this function exists to prevent, arriving by a slower road.
    try {
      fsyncSync(fd);
    } catch {
      /* some filesystems refuse fsync; the rename is still atomic */
    }
    closeSync(fd);
    fd = undefined;
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* ignore */
    }
    // The last look before the write becomes visible (see `patchMeta`): a
    // writer that may not replace what is there now declines here, after the
    // slow part (fsync) and immediately before the rename.
    if (beforeRename && beforeRename() !== true) {
      try { unlinkSync(tmp); } catch { /* never leave scratch behind */ }
      return false;
    }
    renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
    try { unlinkSync(tmp); } catch { /* never leave scratch behind */ }
    throw err;
  }
  return true;
}

function writeMeta(cfg) {
  // Never persist raw bearer token in cloud.json when we can avoid it.
  const {
    token: _tok,
    ...meta
  } = cfg || {};
  writeMetaFile(meta);
}

/**
 * Merge a few fields into cloud.json without rewriting what is already there.
 *
 * The bookkeeping writers below (auth failures, last contact) describe the link;
 * they do not re-establish it. Routing them through `writeMeta` would have
 * stripped a `token` that is on disk **on purpose** — the `plaintext_fallback`
 * branch in `loadCloudConfig`, taken when the secret store refuses the token, is
 * the one case where cloud.json is the only copy. A machine in that state used
 * to lose its credential to the first 401 it noted, i.e. to a diagnostic.
 *
 * `patchMeta` never introduces a token; it only declines to delete one.
 * `revokeLocalCredential` still goes through `writeMeta`, because stripping is
 * the whole point there.
 *
 * A key whose patch value is `undefined` is removed.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * AND IT MAY NOT AUTHOR A CONFIG IT DID NOT READ. 2026-08-11.
 *
 * The line above used to be `readMeta() || {}`, and that `|| {}` is the whole
 * incident. A patch is by definition a change TO something; `|| {}` quietly
 * turned it into a creation. So `noteCloudSuccess`, whose entire job is to
 * write down a timestamp, was one failed read away from being the author of
 * cloud.json — and the config it authored contained exactly what it knew, which
 * is one timestamp and no credential.
 *
 * The atomic write above closes the window that made the read fail. This closes
 * the CLASS: it no longer matters what makes a read fail — a disk error, a
 * hand-edit, a manual truncation, a pre-fix `morning` still running from an old
 * install, or some future writer nobody has thought of. A caller that could not
 * read the config does not get to replace it. Two independent guarantees,
 * neither trusting the other, which is the standard `installWatchAgent` already
 * holds for launchd.
 *
 * `absent` is refused for the same reason as `unreadable`. Both patch callers
 * only ever run after the link has been established and read — `noteAuthFailure`
 * downstream of a `loadCloudConfig` that returned a token, `noteCloudSuccess`
 * downstream of a call that authenticated. Neither has any business creating a
 * link, and a machine that is genuinely unlinked must stay unlinked rather than
 * acquire a cloud.json full of bookkeeping. Linking is `saveCloudConfig`, which
 * is a deliberate act with a token in its hand.
 *
 * @returns {{ok: true} | {ok: false, reason: "absent"|"unreadable"|"relinked", error: string}}
 */
function patchMeta(patch) {
  const cur = readMetaOutcome();
  if (cur.state !== "ok") {
    return {
      ok: false,
      reason: cur.state,
      error: cur.state === "absent"
        ? "refusing to write bookkeeping into a cloud.json that does not exist"
        : `refusing to overwrite a cloud.json that could not be read: ${cur.error}`,
    };
  }
  const next = { ...cur.meta, ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  /* AND IT MAY NOT WRITE BACK A LINK THAT IS NO LONGER THE LINK. 2026-11-13
   * (hand-port of morning afb5a0f, 2026-11-20).
   *
   * Atomic rename makes each write whole; it does not make read-modify-write
   * one step. `morning watch` patches after every successful call, and a
   * `morning link` / `connect` that landed between this read and this rename
   * was overwritten with the OLD link's metadata — while `saveCloudConfig` had
   * already deleted the old workspace's token — so the machine was left naming
   * a credential that no longer exists (linkStatus: missing_credential). The
   * same race could undo `revokeLocalCredential`'s `revoked_at`.
   *
   * So the file is read once more at the last instant before the rename, and
   * if the link it describes is not the link this patch was built on, the
   * patch is dropped — the same rule `refreshCloudPlan` applies to itself.
   * NARROWED, NOT CLOSED: a link written between that last read and the rename
   * (no I/O but the read itself) still loses. Closing it needs one lock over
   * every cloud.json writer, which is a change to the credential path's crash
   * ordering and is not made here.
   * test/a-bookkeeping-write-does-not-undo-a-new-link.test.js */
  return guardedWrite(cur.meta, next);
}

/**
 * The fields that say WHICH credential cloud.json describes. Bookkeeping
 * (`last_success_at`, `auth_failures`, `plan`, `office_url`) is not among them:
 * a patch may land beside another patch, never on top of a different link.
 */
const LINK_IDENTITY_KEYS = [
  "workspace_id", "linked_at", "token_prefix", "token", "credential_store",
  "revoked_at", "revoked_token_account",
];
function sameLink(a, b) {
  return LINK_IDENTITY_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));
}

/**
 * Write `next` over cloud.json only if, at the last instant before the rename,
 * the file still describes the link `read` described. `{ok:true}` when written.
 */
function guardedWrite(read, next) {
  let latest = null;
  const wrote = writeMetaFile(next, {
    beforeRename: () => {
      latest = readMetaOutcome();
      return latest.state === "ok" && sameLink(read, latest.meta);
    },
  });
  if (wrote) return { ok: true };
  if (latest?.state !== "ok") {
    return {
      ok: false,
      reason: latest?.state || "unreadable",
      error: `cloud.json became ${latest?.state || "unreadable"} while it was being patched — not recording over it`,
    };
  }
  return {
    ok: false,
    reason: "relinked",
    error: "the link changed while it was being patched — kept the new link, dropped this patch",
  };
}

/**
 * Record an office on the link that is already here (K3), decided against the
 * SAME read the write uses: `pick(meta)` returns the office to record or
 * undefined. Nothing else in cloud.json changes, a plaintext token kept on
 * purpose included (see `patchMeta`). An absent or unreadable cloud.json is
 * never written.
 * @returns {{ ok: true, office_url: string } | { ok: false, reason: string }}
 */
export function recordLinkOffice(pick) {
  const cur = readMetaOutcome();
  if (cur.state !== "ok") return { ok: false, reason: cur.state };
  const office_url = pick(cur.meta);
  if (!office_url) return { ok: false, reason: "nothing_to_record" };
  // The same last look as `patchMeta`: an office decided against one link is
  // never written over another (a `morning link` landing mid-write).
  const wrote = guardedWrite(cur.meta, { ...cur.meta, office_url });
  if (!wrote.ok) return { ok: false, reason: wrote.reason, error: wrote.error };
  return { ok: true, office_url };
}

/**
 * The same read, with the reason attached — what `doctor` must ask.
 *
 * `cloudMeta()` (removed 2026-09-29, debt D5: nothing called it once
 * `doctor` moved here) answering `null` for an unreadable cloud.json made `doctor`
 * print "not linked — Mission Control missions will never reach this machine"
 * over a machine that IS linked and whose config is damaged. That is the same
 * sentence for "you never linked" and for "your credential file is corrupt",
 * and they need opposite actions: one is `morning link`, the other is a file to
 * repair before anything overwrites it. Rule 11 — a failed measurement must
 * never print as a clean one.
 *
 * @returns {{state: "absent"|"unreadable"|"ok", meta: object|null, error: string|null, path: string}}
 */
export function cloudMetaState() {
  const out = readMetaOutcome();
  const meta = out.meta ? (({ token: _tok, ...rest }) => rest)(out.meta) : null;
  return { state: out.state, meta, error: out.error, path: cloudPaths().file };
}

/**
 * Load link metadata + resolve token from Keychain/file.
 * Returns null when unlinked OR when the local credential is expired/missing (fail-closed).
 */
export function loadCloudConfig(env = process.env, nowMs = Date.now()) {
  // Hosted: SESSIONTWIN_WORKER_TOKEN + hosted.json, and nothing else. Neither
  // cloud.json nor the Keychain/file token store is read or written.
  if (hostedMode(env)) return hostedCloudConfig(env);
  const meta = readMeta();
  if (!meta) return null;
  // A revoked link is not a link, whatever MORNING_TOKEN_TTL_MS says. With
  // TTL=0 resolveActiveToken ignores the epoch expiry, so without this a
  // revocation interrupted before its active-slot clear — or a legacy
  // plaintext token beside revoked_at, which the migration below would put
  // back into the store — read as LINKED. Only `saveCloudConfig` (a fresh
  // link) and `restoreQuarantinedCredential` remove revoked_at.
  if (meta.revoked_at) return null;

  // Migrate legacy plaintext token out of cloud.json into the credential store.
  // FAIL CLOSED: never strip cloud.json token unless the secret store accepted it.
  if (meta.token && meta.workspace_id) {
    const stored = storeCliToken(meta.workspace_id, meta.token, env);
    if (!stored.ok) {
      // Keep plaintext meta so the operator is not permanently unlinked.
      const active = resolveActiveToken(meta, env, nowMs);
      if (!active.ok) return null;
      return { ...meta, token: active.token, credential_store: "plaintext_fallback", store_error: stored.error };
    }
    const { token: _t, ...rest } = meta;
    const migrated = {
      ...rest,
      token_prefix: rest.token_prefix || `${String(_t).slice(0, 12)}…`,
      linked_at: rest.linked_at || new Date(nowMs).toISOString(),
      token_expires_at: rest.token_expires_at || (
        tokenTtlMs(env) != null
          ? new Date(nowMs + tokenTtlMs(env)).toISOString()
          : null
      ),
      credential_store: stored.store || "migrated",
    };
    writeMeta(migrated);
    const active = resolveActiveToken({ ...migrated, token: _t }, env, nowMs);
    if (!active.ok) return null;
    return { ...migrated, token: active.token };
  }

  const active = resolveActiveToken(meta, env, nowMs);
  if (!active.ok) return null;
  return { ...meta, token: active.token };
}

/**
 * Persist link. Raw token goes to Keychain (or file secret); cloud.json is metadata.
 */
export function saveCloudConfig(cfg, env = process.env, nowMs = Date.now()) {
  const workspace_id = cfg?.workspace_id;
  const token = cfg?.token;
  const ttl = tokenTtlMs(env);
  let credential_store = cfg?.credential_store || null;
  const previousWorkspace = readMeta()?.workspace_id;

  if (token && workspace_id) {
    const stored = storeCliToken(workspace_id, token, env);
    credential_store = stored.store;
    if (!stored.ok) {
      throw new Error(stored.error || "failed to store CLI token");
    }
    // A new link REPLACES the old one: the previous workspace's live token must
    // not stay behind in ~/.morning or the Keychain once cloud.json forgets it
    // (audit F222).
    if (previousWorkspace && previousWorkspace !== workspace_id) clearCliToken(previousWorkspace, env);
  }

  const meta = {
    workspace_id,
    api_base: cfg?.api_base || cfg?.api || undefined,
    plan: cfg?.plan,
    plan_checked_at: cfg?.plan_checked_at,
    token_prefix: cfg?.token_prefix || (token ? `${String(token).slice(0, 12)}…` : cfg?.token_prefix),
    linked_at: cfg?.linked_at || (token ? new Date(nowMs).toISOString() : cfg?.linked_at),
    token_expires_at: cfg?.token_expires_at
      ?? (token && ttl != null ? new Date(nowMs + ttl).toISOString() : cfg?.token_expires_at ?? null),
    credential_store,
    expected_workspace_id: cfg?.expected_workspace_id,
  };
  // Preserve fields we don't model explicitly.
  for (const [k, v] of Object.entries(cfg || {})) {
    if (k === "token") continue;
    if (meta[k] === undefined) meta[k] = v;
  }
  writeMeta(meta);
}

/**
 * Remove the link and EVERY CLI token this machine stored — not only the one
 * cloud.json names (audit F222).
 * @returns {{ ok: boolean, failed: string[] }} what could not be removed, by name
 */
export function clearCloudConfig(env = process.env) {
  const { failed } = clearAllCliTokens(env);
  const { file } = cloudPaths();
  if (existsSync(file)) {
    try {
      unlinkSync(file);
    } catch {
      failed.push(file);
    }
  }
  return { ok: failed.length === 0, failed };
}


/**
 * HOW MANY TIMES THE SERVER MUST SAY IT BEFORE WE BELIEVE IT.
 *
 * Measured against production on 2026-08-11, three reads roughly four seconds
 * apart with a valid `stsa_` service token:
 *
 *     HTTP 200
 *     HTTP 200
 *     HTTP 500 {"error":"Rate limit exceeded"}
 *
 * and, minutes earlier, the same token on the same endpoint:
 *
 *     HTTP 401 {"error":"Unauthorized — service-account token rejected"}
 *
 * The token was fine. The platform expresses its rate limit as a 500 sometimes
 * and as a 401 that BLAMES THE CREDENTIAL other times — and `report()` wiped
 * the local secret on any 401, so a burst of ordinary polling could unlink the
 * machine and leave every future mission Ready forever until a human re-ran
 * `morning link`.
 *
 * That is the same defect §14 already fixed once from the other side: a
 * mission-scoped 403 was misread as credential revocation and unlinked the
 * whole machine. The 403 branch was narrowed then; the 401 branch was not, and
 * the platform emits 401 for a condition that heals in seconds.
 *
 * So: a revocation must be CONFIRMED. One refusal is noted and returned to the
 * caller as an ordinary failure (the caller retries — that is what a poll is).
 * A second refusal of the same shape, inside the window below, is a revocation
 * and the credential is wiped. Any success clears the count.
 *
 * Two, not three: a genuinely revoked token refuses forever, so the second call
 * is enough, and every extra attempt is one more mission-cycle spent talking to
 * a door that is closed.
 */
export const AUTH_FAILURES_BEFORE_REVOKE = 2;

/** A burst of polling clears in seconds; a revocation does not clear at all. */
export const AUTH_FAILURE_WINDOW_MS = 10 * 60 * 1000;

/** Where the count lives: beside the credential meta, not in memory — a worker
 *  that restarts between the two refusals must not forget the first. */
function authFailureState(nowMs = Date.now()) {
  const meta = readMeta() || {};
  const noted = meta.auth_failures;
  if (!noted || typeof noted !== "object") return { count: 0, first_at: null, last_reason: null };
  const firstAt = Date.parse(noted.first_at || "");
  if (!Number.isFinite(firstAt) || nowMs - firstAt > AUTH_FAILURE_WINDOW_MS) {
    return { count: 0, first_at: null, last_reason: null, expired: !!noted.count };
  }
  return {
    count: Number(noted.count) || 0,
    first_at: noted.first_at,
    last_reason: noted.last_reason || null,
  };
}

/**
 * What the counter holds right now, without touching it.
 *
 * `doctor` needs the state between "one refusal seen" and "revoked", because
 * that interval is the only moment an operator can act on the difference: if it
 * is a rate limit the count clears itself on the next success, and if the token
 * really was revoked the next call takes the credential. Nothing here writes.
 */
export function authFailureReport(nowMs = Date.now()) {
  const st = authFailureState(nowMs);
  return {
    count: st.count,
    first_at: st.first_at,
    last_reason: st.last_reason,
    remaining: Math.max(0, AUTH_FAILURES_BEFORE_REVOKE - st.count),
    revoke_at: AUTH_FAILURES_BEFORE_REVOKE,
    window_ms: AUTH_FAILURE_WINDOW_MS,
    /** A count that aged out of the window: recorded, no longer counting. */
    expired: !!st.expired,
  };
}

/**
 * Record one credential-shaped refusal.
 * @returns {boolean} true when this one confirms a revocation
 */
export function noteAuthFailure(reason = "unauthorized") {
  // Hosted: counted in hosted.json against the env token's digest; a
  // confirmation latches it there (exit 78) instead of revoking anything.
  if (hostedMode()) return noteHostedAuthFailure(reason);
  const prior = authFailureState();
  const count = prior.count + 1;
  const wrote = patchMeta({
    auth_failures: {
      count,
      first_at: prior.first_at || new Date().toISOString(),
      last_reason: String(reason).slice(0, 200),
    },
  });
  /**
   * A count we could not write down is not a count.
   *
   * The caller revokes the local credential on `true`, and the whole point of
   * `AUTH_FAILURES_BEFORE_REVOKE` is that the first refusal is REMEMBERED
   * across restarts — "beside the credential meta, not in memory". If the
   * remembering failed, this refusal is the first one all over again for every
   * future process, so returning "confirmed" would destroy a credential on the
   * strength of a number that exists nowhere. Unconfirmed is the safe reading
   * and the honest one: the caller retries, which is what a poll does.
   */
  if (!wrote.ok) return false;
  return count >= AUTH_FAILURES_BEFORE_REVOKE;
}

/**
 * A call got through — write down WHEN.
 *
 * Nothing on this machine recorded the last time it successfully reached the
 * company. On 2026-08-11 every GitHub Actions tick for three days died at the
 * 8-minute job timeout without ever authenticating, and the only trace was a log
 * nobody read: `doctor` could not have said "this machine has not talked to the
 * cloud since Saturday" because no such fact existed anywhere. Now it does, and
 * `doctor` reads it without a network call.
 *
 * The cost is one small rewrite of cloud.json per successful call (`morning
 * watch` polls every 15s). A failure to write is swallowed on purpose: a
 * diagnostic must never be the thing that breaks the call it describes.
 *
 * THE GUARD THAT WAS NOT ONE. This function used to read `if (!readMeta())
 * return;` and then call `patchMeta`, which read AGAIN. Two reads, and the
 * credential could be destroyed between them: the first said "linked, go
 * ahead", the second returned nothing, and `|| {}` turned the go-ahead into a
 * licence to write a cloud.json containing this timestamp and nothing else.
 * Guarding a read-modify-write with an earlier read cannot work — the check and
 * the use are two different observations of a file two processes share. The
 * refusal now lives inside the single read that the write actually uses.
 */
export function noteCloudSuccess(nowMs = Date.now()) {
  try {
    return patchMeta({ last_success_at: new Date(nowMs).toISOString(), auth_failures: undefined });
  } catch {
    /* never let bookkeeping fail a call that succeeded */
    return { ok: false, reason: "unreadable", error: "cloud.json could not be written" };
  }
}

/** Every quarantine slot's account starts with this; restore refuses any other. */
const QUARANTINE_PREFIX = "revoked-";
/** fileSecretPath keeps 64 characters of an account; past that, names collide. */
const ACCOUNT_MAX = 64;

/**
 * The account a revoked token is quarantined under:
 * `revoked-<YYYYMMDDTHHMMSSZ>-<workspace_id>`.
 *
 * It must survive `fileSecretPath` unchanged — that function rewrites any
 * character outside [A-Za-z0-9._-] to `_` and keeps 64 characters, so two
 * workspaces that differ only past the cut, or only in a rewritten character,
 * would share one file. A workspace id that would not survive verbatim is
 * replaced by a digest of itself, which does.
 */
function quarantineAccount(workspaceId, nowMs = Date.now()) {
  const stamp = new Date(nowMs).toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
  const head = `${QUARANTINE_PREFIX}${stamp}-`;
  const ws = String(workspaceId || "default");
  const room = ACCOUNT_MAX - head.length;
  const part = /^[A-Za-z0-9._-]+$/.test(ws) && ws.length <= room
    ? ws
    : `h${createHash("sha256").update(ws).digest("hex")}`.slice(0, room);
  return `${head}${part}`;
}

/**
 * Fail-closed revoke of local credential (server revoke, wrong workspace, expiry).
 *
 * QUARANTINED, NOT DESTROYED. 2026-10-08.
 *
 * This used to delete the token. Two refusals of the credential's shape are
 * the best evidence this machine has that the token is dead, but they are not
 * proof: the plane has answered 401 for a rate limit and for its own failed
 * lookup (both now carved out), and the next lie will not be announced. On
 * 2026-10-08 the live workers went dark because a refusal deleted the only
 * token, and nothing short of re-pairing could bring a customer's overnight
 * worker back.
 *
 * So the revocation is unchanged — cloud.json says revoked, the epoch expiry,
 * the active slot is cleared, `isLinked` is false — but the bytes move to
 * their own slot, `revoked-<stamp>-<workspace>`, which no code path reads as
 * the active credential (`loadCliToken` is only ever asked for
 * `meta.workspace_id`). cloud.json names that slot in `revoked_token_account`
 * and never holds the secret. `restoreQuarantinedCredential` undoes it;
 * `morning unlink` removes it with every other `cli.token.*`.
 *
 * A quarantine that cannot be written does not stop the revocation: fail
 * closed first, and say `quarantine_failed: true` so nobody looks for a token
 * that is not there.
 */
export function revokeLocalCredential(reason = "revoked", env = process.env) {
  // Hosted: there is no stored credential to revoke — the token lives in the
  // host's environment — and cloud.json here may be nobody's. Never touched.
  if (hostedMode(env)) return;
  const meta = readMeta() || {};
  const nowMs = Date.now();
  let token = null;
  /* A store that REFUSED to be read (SEC-30: a symlinked slot, a store
   * directory another account can write) is not an empty store. Until
   * 2026-11-13 the throw was swallowed into "no token", nothing was
   * quarantined, and the clear below destroyed the token. Now the refusal is
   * recorded in cloud.json and the active slot is left exactly as it is:
   * cloud.json's revoked_at already makes it not a credential. */
  let readRefused = null;
  try {
    token = meta.token || (meta.workspace_id ? loadCliToken(meta.workspace_id, env) : null);
  } catch (err) {
    token = null;
    readRefused = String(err?.message || err).slice(0, 300);
  }

  const quarantine = {};
  if (readRefused) {
    quarantine.revoked_token_account = undefined;
    quarantine.revoked_token_expires_at = undefined;
    quarantine.quarantine_failed = true;
    quarantine.quarantine_error = readRefused;
  }
  if (token) {
    const account = quarantineAccount(meta.workspace_id, nowMs);
    let stored;
    try {
      stored = storeCliToken(account, token, env);
    } catch (err) {
      stored = { ok: false, error: err?.message || String(err) };
    }
    if (stored.ok) {
      quarantine.revoked_token_account = account;
      // The expiry the token had, so a restore does not mint a fresh one. An
      // already-revoked meta carries the epoch, which is not that expiry.
      const epoch = new Date(0).toISOString();
      quarantine.revoked_token_expires_at = meta.token_expires_at && meta.token_expires_at !== epoch
        ? meta.token_expires_at
        : undefined;
      quarantine.quarantine_failed = undefined;
      quarantine.quarantine_error = undefined;
    } else {
      // Never leave cloud.json pointing at an older slot that is not THIS token.
      quarantine.revoked_token_account = undefined;
      quarantine.revoked_token_expires_at = undefined;
      quarantine.quarantine_failed = true;
    }
  }

  // ORDER: quarantine slot (above) → cloud.json → active slot. Round 3.
  //
  // cloud.json is written BEFORE the active slot is cleared, and the slot is
  // cleared even if that write throws. Every prefix of this sequence is then
  // safe for a process killed between two steps:
  //   · killed before cloud.json is written: nothing changed but an extra
  //     quarantine slot — the revocation did not happen, the next refusal
  //     repeats it;
  //   · killed after cloud.json is written, before the clear: cloud.json says
  //     revoked_at, names the quarantine slot and holds no token, and
  //     loadCloudConfig / linkStatus read revoked_at as NOT LINKED whatever
  //     MORNING_TOKEN_TTL_MS says — so the token still in the active slot is
  //     not a credential.
  // The round-2 order (clear first, cloud.json in a finally) left a crash
  // between the two with the token in a quarantine slot cloud.json never
  // named: unlinked and unrestorable. And with a legacy plaintext `token` in
  // cloud.json, the old order's clear removed nothing.
  //
  // A cloud.json write that throws (ENOSPC, EPERM, an immutable file) still
  // clears the active slot in the finally, so the machine is not left linked
  // to the token the server just refused twice. The quarantine copy exists, so
  // clearing destroys nothing. RESIDUAL, not closed by any ordering: an
  // immutable cloud.json that still holds a legacy plaintext token cannot be
  // revoked here — the token stays in the one file that cannot be written.
  try {
    writeMeta({
      ...meta,
      ...quarantine,
      token: undefined,
      revoked_at: new Date(nowMs).toISOString(),
      revoke_reason: reason,
      token_expires_at: new Date(0).toISOString(),
    });
  } finally {
    // Never clear what could not be read, and so could not be quarantined.
    if (!readRefused) {
      if (meta.workspace_id) clearCliToken(meta.workspace_id, env);
      clearCliToken(meta.workspace_id || "default", env);
    }
  }
  if (readRefused) {
    console.error(`! the credential could not be quarantined — ${readRefused}. It was left in place, and this machine is unlinked (revoked_at). Fix the store, then run morning link again.`);
  }
}

/**
 * Undo a revocation whose token was quarantined: the token named by
 * `revoked_token_account` goes back to the workspace's active slot, the
 * revocation bookkeeping is cleared, and the quarantine slot is deleted.
 *
 * Refuses, and changes nothing, when there is no quarantine, when the named
 * account is not a quarantine slot (a hand-edited cloud.json must not copy
 * another account's live token into this one), or when the slot is empty.
 *
 * Wiring this to a CLI verb is a separate decision.
 *
 * @returns {{ok: true, workspace_id: string} | {ok: false, reason: string, error: string}}
 */
export function restoreQuarantinedCredential(env = process.env) {
  const out = readMetaOutcome();
  if (out.state !== "ok") {
    return { ok: false, reason: out.state === "absent" ? "not_linked" : "unreadable", error: out.error || "cloud.json does not exist" };
  }
  const meta = out.meta;
  const account = meta.revoked_token_account;
  if (!account) {
    return { ok: false, reason: "no_quarantine", error: "no revoked token is quarantined on this machine" };
  }
  if (typeof account !== "string" || !account.startsWith(QUARANTINE_PREFIX) || account.length > ACCOUNT_MAX) {
    return { ok: false, reason: "not_a_quarantine", error: `revoked_token_account ${JSON.stringify(account)} is not a quarantine slot` };
  }
  if (!meta.workspace_id) {
    return { ok: false, reason: "missing_workspace", error: "cloud.json names no workspace to restore the token to" };
  }
  const token = loadCliToken(account, env);
  if (!token) {
    return { ok: false, reason: "quarantine_empty", error: `quarantine slot ${account} holds no token` };
  }
  let stored;
  try {
    stored = storeCliToken(meta.workspace_id, token, env);
  } catch (err) {
    stored = { ok: false, error: err?.message || String(err) };
  }
  if (!stored.ok) {
    return { ok: false, reason: "store_failed", error: stored.error || "could not store the restored token" };
  }
  const patched = patchMeta({
    // Where the token now lives. loadCliToken reads the recorded store, so a
    // restore whose Keychain write fell back to the file must say so.
    credential_store: stored.store,
    revoked_at: undefined,
    revoke_reason: undefined,
    auth_failures: undefined,
    revoked_token_account: undefined,
    revoked_token_expires_at: undefined,
    quarantine_failed: undefined,
    quarantine_error: undefined,
    token_expires_at: meta.revoked_token_expires_at ?? undefined,
  });
  if (!patched.ok) {
    // cloud.json still says revoked; do not leave a live token behind it.
    clearCliToken(meta.workspace_id, env);
    return { ok: false, reason: patched.reason, error: patched.error };
  }
  clearCliToken(account, env);
  return { ok: true, workspace_id: meta.workspace_id };
}

/**
 * THE PLANE IS CONFIGURATION, NOT A CONSTANT (lib/plane.js).
 *
 * 2026-08-21: this file pointed a fresh link at the DEAD retired plane, and the
 * fix was a default naming the live production project. 2026-10-24 (Apache-2.0
 * release, maintainer decision): the production project ref is never a default
 * anywhere. A call goes to the plane in this machine's link (cloud.json
 * `api_base`, written by `morning link` / `morning connect`), else to the one
 * MORNING_API_BASE / MORNING_SUPABASE_REF / a distribution's plane.json names
 * — and with none of them, it is refused by name (`planeProblem`), before any
 * request. A fresh machine is no longer pointed anywhere it did not choose.
 *
 * The old comment's rule still holds: prefer the platform domain
 * (*.supabase.co) — custom domains often reject external function calls.
 */

/**
 * How long ONE cloud call may take before this machine stops waiting for it.
 *
 * `report()` is the single funnel for every network call morning makes —
 * pending, claim, steps, close, release, start, status — and it had no bound at
 * all. `fetch` is not bounded by default in any way that survives a hostile or
 * sick server. Measured on this host, 2026-08-10, node v22.22.0:
 *
 *   server accepts and never answers   → rejects after 301_071 ms (undici's
 *                                        300s headersTimeout — five minutes for
 *                                        ONE poll of a 15s loop)
 *   server sends headers, then one
 *   byte every 20s, forever            → `await res.json()` NEVER returns.
 *                                        Still waiting at 480s when the probe
 *                                        was killed. undici's bodyTimeout
 *                                        restarts on every chunk received, so a
 *                                        trickle is unbounded by construction.
 *
 * That second row is the whole product failing: `morning watch` is the
 * always-on unattended loop, and a wedged body read freezes it with no message,
 * no ledger entry and no timeout — the operator finds it in the morning having
 * done nothing all night. It is the SAME freeze `credential-store.js` bounds at
 * 2s for `security`, one layer over, in the layer this file's own header claims
 * is safe ("There is no TTY question that can hang a headless `morning watch`
 * forever").
 *
 * 30s is far beyond a normal Base44 function round trip and far below the
 * 15-minute lease TTL, so a bounded call can never be the thing that loses a
 * lease. A timeout is reported as an ordinary transient failure — NOT as a
 * definitive claim loss (`isDefinitiveClaimLoss` does not match it) — so the
 * worker keeps its lease and retries, which is the correct reading: nobody told
 * us we lost anything, we simply got no answer.
 *
 * A value that is not a positive finite number is refused and reported, not
 * silently honoured: a ceiling that becomes NaN is not a loose ceiling, it is no
 * ceiling at all (rule 11).
 */
export const DEFAULT_CLOUD_TIMEOUT_MS = 30_000;

export function cloudTimeoutMs(env = process.env) {
  const raw = env.MORNING_CLOUD_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_CLOUD_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    console.error(
      `  ⚠ MORNING_CLOUD_TIMEOUT_MS=${JSON.stringify(raw)} is not a positive number of milliseconds`
      + ` — using ${DEFAULT_CLOUD_TIMEOUT_MS}`,
    );
    return DEFAULT_CLOUD_TIMEOUT_MS;
  }
  return Math.floor(n);
}

/** Did this rejection come from our own deadline, rather than the network? */
function isTimeoutError(err) {
  return err?.name === "TimeoutError"
    || err?.cause?.name === "TimeoutError"
    || err?.name === "AbortError";
}

/**
 * WHAT KIND OF "NO" IS THIS.
 *
 * One function, because `report()` and `doctor` must never disagree about it.
 * The worker acts on this reading (keep the credential, or wipe it) and the
 * operator is told the same reading in words; if the two drifted apart, `doctor`
 * would print reassurance about a machine that was quietly unlinking itself.
 *
 * A 403 about the per-mission CLAIM token is not a credential revocation.
 * P1 §14: the server refuses steps/close/release on a lease we no longer hold
 * with "claim_token required — this mission is leased to another machine" and
 * "claim_token does not hold this lease". Both contain the word "token", so the
 * revoke heuristic used to wipe the workspace CLI credential and unlink the
 * whole machine. One crash between a close and its local record — the most
 * ordinary crash there is — took the worker out of the fleet entirely and left
 * every future mission Ready forever until a human re-ran `morning link`.
 * Mission-scoped authorization failures must never touch the bearer credential.
 *
 * A rate limit is not a revocation either, whatever status it arrives as. The
 * platform sends this one as a 500 and, sometimes, as a 401 that BLAMES THE
 * CREDENTIAL — so it is named first and never reaches the counter.
 *
 * Nor is the plane failing to LOOK THE TOKEN UP. When its read of the token
 * table fails, `_shared/auth.ts` answered 401 {"error":"auth lookup failed"}
 * (503 `auth_lookup_failed` since the plane fix; a plane not yet redeployed
 * still says the old words). Nobody said the token is wrong, and two polls
 * inside one database fault wiped the credential of every Mac polling through
 * it. Named here beside the rate limit, for the same reason.
 */
export function classifyCloudRefusal(status, errorText) {
  const why = String(errorText || "");
  const claimScoped = /claim_token|claim lease|lease/i.test(why);
  const rateLimited = status === 429 || /rate limit|too many requests/i.test(why);
  const planeDegraded = /auth lookup failed|auth_lookup_failed/i.test(why);
  const credentialShaped = !rateLimited && !planeDegraded
    && (status === 401 || (status === 403 && !claimScoped && /token|unauthorized|forbidden|cli/i.test(why)));
  return { rateLimited, claimScoped, credentialShaped, planeDegraded };
}

/**
 * How long DOCTOR may wait for the cloud.
 *
 * Deliberately much shorter than `DEFAULT_CLOUD_TIMEOUT_MS`: a worker that waits
 * 30s for one poll of a night-long loop is being patient, but a founder typing
 * `morning doctor` because something is wrong is standing there, and "no answer
 * yet" is itself one of the answers the user needs. A timeout is reported as its own
 * state, never as a refusal and never as reachability.
 */
export const DEFAULT_DOCTOR_PROBE_TIMEOUT_MS = 5_000;

export function doctorProbeTimeoutMs(env = process.env) {
  const raw = env.MORNING_DOCTOR_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_DOCTOR_PROBE_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DOCTOR_PROBE_TIMEOUT_MS;
  return Math.floor(n);
}

/** The host we are failing to reach, for a message that names something. */
function hostOf(base) {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

/**
 * ONE BOUNDED, READ-ONLY QUESTION: is the link to the company still working?
 *
 * Deliberately NOT `report()`. `report()` is the worker's path and it MUTATES —
 * it counts credential-shaped refusals and, on the second, wipes the local
 * secret. A diagnostic that could revoke the credential it was asked to inspect
 * would be the 2026-08-11 incident with a new trigger: run `doctor` twice while
 * the platform is rate-limiting you with 401s and the machine unlinks itself.
 * So this function reads, classifies, and writes nothing — not the counter, not
 * `last_success_at`, not the plan.
 *
 * States, which are the three-plus-one distinction the operator needs:
 *   reachable     the cloud answered us
 *   refused       the cloud says this credential is not welcome    → re-link
 *   rate_limited  the cloud says "not so fast" — credential fine   → wait
 *   unreachable   we never got an answer out of the network        → check link
 *   timeout       it accepted the call and did not answer in time  → wait/retry
 *   server_error  the platform is unwell, and said so
 *   unreadable    a 2xx whose body we could not read (rule 11)
 *   skipped       we did not ask, and here is why
 */
export async function probeCloud({
  env = process.env,
  nowMs = Date.now(),
  fetchImpl,
  timeoutMs,
} = {}) {
  const meta = readMeta();
  if (!meta) {
    return { state: "skipped", reason: "not_linked", error: "this machine is not linked" };
  }
  const cfg = loadCloudConfig(env, nowMs);
  if (!cfg?.token) {
    const why = linkStatus(env, nowMs);
    return {
      state: "skipped",
      reason: why.reason || "missing_credential",
      error: why.error || "no usable credential on this machine",
    };
  }
  if (String(env.MORNING_DOCTOR_NO_NETWORK || "") === "1") {
    return { state: "skipped", reason: "no_network_requested", error: "MORNING_DOCTOR_NO_NETWORK=1" };
  }

  const base = planeBaseFor(cfg, env);
  if (!base) {
    return { state: "skipped", reason: "plane_not_configured", error: planeProblem(env, undefined, "this link") };
  }
  const host = hostOf(base);
  const ms = timeoutMs ?? doctorProbeTimeoutMs(env);
  const call = fetchImpl || globalThis.fetch;
  if (typeof call !== "function") {
    return { state: "skipped", reason: "no_fetch", error: "this runtime has no fetch", host };
  }

  const started = Date.now();
  let res;
  try {
    res = await call(`${base}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.token}` },
      // `status` is the read-only action — it reports the plan and changes nothing.
      body: JSON.stringify({ action: "status", workspace_id: cfg.workspace_id }),
      signal: AbortSignal.timeout(ms),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      return { state: "timeout", host, base, ms, error: `no answer from ${host} within ${ms}ms` };
    }
    // Everything else out of `fetch` is the network refusing to carry the call:
    // DNS, connection refused, TLS, offline. Never the credential's fault.
    const code = err?.cause?.code || err?.code || null;
    return {
      state: "unreachable",
      host,
      base,
      code,
      elapsed_ms: Date.now() - started,
      error: `cannot reach ${host}${code ? ` (${code})` : ""}: ${err?.cause?.message || err?.message || String(err)}`,
    };
  }

  let data = {};
  let bodyError = null;
  try {
    data = await res.json();
  } catch (err) {
    if (isTimeoutError(err)) {
      return {
        state: "timeout",
        host,
        base,
        ms,
        status: res.status,
        error: `${host} answered ${res.status} but never finished the body within ${ms}ms`,
      };
    }
    bodyError = err?.message || String(err);
    data = {};
  }

  const elapsed_ms = Date.now() - started;
  if (!res.ok) {
    const { rateLimited, credentialShaped, planeDegraded } = classifyCloudRefusal(res.status, data.error);
    const said = data.error || res.statusText || `HTTP ${res.status}`;
    if (rateLimited) {
      return { state: "rate_limited", host, status: res.status, elapsed_ms, error: said };
    }
    if (credentialShaped) {
      return { state: "refused", host, status: res.status, elapsed_ms, error: said };
    }
    if (res.status >= 500 || planeDegraded) {
      return { state: "server_error", host, status: res.status, elapsed_ms, error: said };
    }
    return { state: "error", host, status: res.status, elapsed_ms, error: said };
  }
  if (bodyError) {
    return {
      state: "unreadable",
      host,
      status: res.status,
      elapsed_ms,
      error: `${host} answered ${res.status} but its body could not be read: ${bodyError}`,
    };
  }
  return { state: "reachable", host, status: res.status, elapsed_ms, plan: data.plan ?? null };
}

export function isLinked(env = process.env, nowMs = Date.now()) {
  const c = loadCloudConfig(env, nowMs);
  return Boolean(c?.token && c?.workspace_id);
}

/**
 * Diagnose why link is inactive (for tests / doctor).
 */
export function linkStatus(env = process.env, nowMs = Date.now()) {
  if (hostedMode(env)) {
    const cfg = hostedCloudConfig(env);
    return cfg
      ? { ok: true, workspace_id: cfg.workspace_id, store: "env", hosted: true }
      : { ok: false, reason: "missing_credential", error: "hosted worker not bootstrapped (SESSIONTWIN_WORKER_TOKEN)", hosted: true };
  }
  const meta = readMeta();
  if (!meta) return { ok: false, reason: "missing_credential", error: "not linked" };
  // Same rule as loadCloudConfig: revoked_at is not linked at any TTL.
  if (meta.revoked_at) {
    return {
      ok: false,
      reason: "revoked_token",
      error: `the cloud credential was revoked ${meta.revoked_at} — reconnect: ${CLOUD_RECONNECT}`,
    };
  }
  const active = resolveActiveToken(
    { ...meta, token: meta.token || loadCliToken(meta.workspace_id, env) },
    env,
    nowMs,
  );
  if (!active.ok) return active;
  return { ok: true, workspace_id: meta.workspace_id, store: meta.credential_store || null };
}

/** Warn this far ahead of the local expiry (doctor, heartbeat, log). */
export const CLOUD_CREDENTIAL_WARN_MS = 7 * 24 * 60 * 60 * 1000;
export const CLOUD_RECONNECT = "morning connect";

function spanWords(ms) {
  const abs = Math.abs(ms);
  const H = 60 * 60 * 1000;
  if (abs < H) return `${Math.max(1, Math.round(abs / 60_000))}m`;
  if (abs < 48 * H) return `${Math.round(abs / H)}h`;
  return `${Math.round(abs / (24 * H))}d`;
}

/**
 * HOW LONG THIS MACHINE'S CLOUD CREDENTIAL HAS LEFT — said BEFORE it dies.
 *
 * The CLI token's local expiry lives in `~/.morning/cloud.json`
 * (`token_expires_at`, 30 days from link by default — `tokenTtlMs`). When it
 * passes, `resolveActiveToken` refuses and `isLinked()` turns false — correct,
 * and fail-closed. What was wrong is what the worker SAID: "not linked — run:
 * morning link --token …", on a machine that was linked yesterday, with no
 * date and no warning beforehand. A worker on launchd then sat online-looking
 * and claimed nothing, and the only advance notice was a 72-hour amber row in a
 * `morning doctor` nobody runs on a night shift.
 *
 * One reader for every place that has to say it — `morning doctor`, the watch
 * heartbeat, the watch log and the refusal — so the four cannot disagree.
 * Pure: reads cloud.json and the clock it is given, writes nothing.
 *
 * @returns {{ state: "absent"|"unreadable"|"revoked"|"no_expiry"|"expiry_disabled"|"valid"|"expiring"|"expired",
 *   expires_at: string|null, ms_left: number|null, message: string|null, fix: string|null }}
 */
export function cloudCredentialHorizon({ env = process.env, nowMs = Date.now(), warnMs = CLOUD_CREDENTIAL_WARN_MS } = {}) {
  /* Hosted: the token is the host's, with no local expiry this file can read —
   * and the remedy is an environment variable, never `morning connect`. */
  if (hostedMode(env)) {
    const none = { expires_at: null, ms_left: null };
    return hostedCloudConfig(env)
      ? { state: "no_expiry", ...none, message: null, fix: null }
      : {
        state: "absent",
        ...none,
        message: "this hosted worker is not bootstrapped",
        fix: "set SESSIONTWIN_WORKER_TOKEN and start `morning watch --hosted`",
      };
  }
  const out = readMetaOutcome();
  const none = { expires_at: null, ms_left: null };
  if (out.state === "absent") {
    return { state: "absent", ...none, message: "this machine is not linked to a company", fix: CLOUD_RECONNECT };
  }
  if (out.state === "unreadable") {
    return {
      state: "unreadable",
      ...none,
      message: `${cloudPaths().file} could not be read (${out.error}) — whether the credential is current is UNKNOWN`,
      fix: `copy ${cloudPaths().file} somewhere safe, then ${CLOUD_RECONNECT}`,
    };
  }
  const meta = out.meta;
  if (meta.revoked_at) {
    return {
      state: "revoked",
      ...none,
      message: `the cloud credential was revoked ${meta.revoked_at}${meta.revoke_reason ? ` (${meta.revoke_reason})` : ""}`
        + " — this worker claims nothing until it is reconnected",
      fix: CLOUD_RECONNECT,
    };
  }
  const exp = meta.token_expires_at ? Date.parse(meta.token_expires_at) : NaN;
  if (!Number.isFinite(exp)) {
    return { state: "no_expiry", ...none, message: null, fix: null };
  }
  const expires_at = new Date(exp).toISOString();
  const ms_left = exp - nowMs;
  if (tokenTtlMs(env) == null) {
    // MORNING_TOKEN_TTL_MS=0 — the operator turned local expiry off on purpose.
    return { state: "expiry_disabled", expires_at, ms_left, message: null, fix: null };
  }
  if (ms_left < 0) {
    return {
      state: "expired",
      expires_at,
      ms_left,
      message: `the cloud credential expired ${expires_at} (${spanWords(ms_left)} ago) — this worker claims `
        + `nothing and reports nothing until you run \`${CLOUD_RECONNECT}\``,
      fix: CLOUD_RECONNECT,
    };
  }
  if (ms_left <= warnMs) {
    return {
      state: "expiring",
      expires_at,
      ms_left,
      message: `the cloud credential expires ${expires_at} (in ${spanWords(ms_left)}) — run \`${CLOUD_RECONNECT}\` `
        + "before then; after it, this worker claims nothing",
      fix: CLOUD_RECONNECT,
    };
  }
  return { state: "valid", expires_at, ms_left, message: null, fix: null };
}

/**
 * @param {string} action
 * @param {object} body
 */
export async function report(action, body = {}) {
  return cloudPost("report", { action, ...body });
}

/**
 * Independent Verdict writer — different Edge isolate from `report` close.
 * Never sends `passed`. Close remains the worker's report.
 *
 * FIVE EVIDENCE FIELDS, ALL OPTIONAL, ALL SHAPED EXACTLY AS THE CLOUD'S
 * WRITER READS THEM (`_shared/verdict-evidence-write.ts`):
 *
 *   pack_digest            `sha256:<64 hex>` — verbatim `packDigest()` output.
 *   self_critique_path     repo-relative, never sent without a real file.
 *   self_critique_digest   64 hex, dropped by the caller unless a path came
 *                          with it — this function trusts the caller here.
 *   attempt_cost           `{wall_seconds, input_tokens?, output_tokens?,
 *                          usd?}` — never an object of zeros; a key this
 *                          worker did not measure is simply absent.
 *   local_head             the SAME head `cloudClose` just sent, re-derived
 *                          from the same snapshot, so the cloud's
 *                          stored-vs-cited check has a second citation to
 *                          compare against. See `verifyEvidence` below.
 *
 * Every one of the five is a self-report about this machine's own run — the
 * cloud names that explicitly and stamps `machine_reported` on each, never
 * `evidence_authenticated`. This function does not, and must not, try to look
 * more independent than that: see `verifyEvidence`'s header on why a
 * cloud-side recomputation of `pack_digest` was rejected rather than added.
 *
 * Nothing here may ever THROW or refuse to send because a field is missing —
 * an absent value is simply not spread into the body. The cloud's own rule is
 * the same: "a Verdict that cannot be written is strictly worse than one
 * written without its evidence" (`verify/index.ts`).
 */
export async function cloudVerify(missionId, {
  claimToken,
  packDigest,
  selfCritiquePath,
  selfCritiqueDigest,
  attemptCost,
  localHead,
} = {}) {
  return cloudPost("verify", {
    mission_id: missionId,
    ...(claimToken ? { claim_token: claimToken } : {}),
    ...(packDigest ? { pack_digest: packDigest } : {}),
    ...(selfCritiquePath ? {
      self_critique_path: selfCritiquePath,
      ...(selfCritiqueDigest ? { self_critique_digest: selfCritiqueDigest } : {}),
    } : {}),
    ...(attemptCost ? { attempt_cost: attemptCost } : {}),
    ...(localHead ? { local_head: localHead } : {}),
  });
}

/**
 * A self-critique file, IF this mission wrote one.
 *
 * `lib/self-critique.js`'s `writeSelfCritique` is the writer — called from
 * `run.js`'s `syncToCloud`, after the participant's own work is done and
 * before this evidence is gathered — and it writes a document DERIVED FROM
 * THE LEDGER, never a model's judgment of its own work (NOW.md: the Verdict
 * and every ledger fact are never a model's). This function stays a reader
 * only, on purpose: report the file when it exists on disk, report nothing
 * when it does not, and never assume the writer ran — a repo whose mission
 * predates the writer, or whose write failed, has no file, and that is
 * reported honestly rather than papered over here. A digest with no path to
 * attribute it to is meaningless — the cloud's own column comment says "NULL
 * whenever self_critique_path is NULL" — so the digest is only ever returned
 * alongside the path, never alone.
 *
 * @param {string} repo
 * @returns {{path:string, digest:string}|null}
 */
export const SELF_CRITIQUE_RELATIVE_PATH = ".sessiontwin/self-critique.md";

export function selfCritiqueEvidence(repo) {
  try {
    const abs = join(repo, ".sessiontwin", "self-critique.md");
    if (!existsSync(abs)) return null;
    const bytes = readFileSync(abs);
    const digest = createHash("sha256").update(bytes).digest("hex");
    return { path: SELF_CRITIQUE_RELATIVE_PATH, digest };
  } catch {
    return null;
  }
}

/**
 * THE FIVE FIELDS `cloudVerify` ACCEPTS, GATHERED FROM WHAT THIS MACHINE
 * ALREADY HOLDS — never fabricated, never a placeholder.
 *
 * Four of five are claims about this machine's own run; `cloudVerify`'s own
 * header says what that is worth. `local_head` is the one exception, and it
 * is not new evidence: it is the SAME ledger head `cloudClose` already sent a
 * few lines earlier in `syncToCloud`, re-derived from the SAME snapshot via
 * the SAME `localHeadFromSnapshot`. Sending it here makes the cloud's
 * stored-vs-cited check (`headDisagreement`, `_shared/verdict-write.ts`) live
 * for the first time on the real wire — `verify/index.ts:99` has read
 * `body.local_head` since it shipped, and nothing ever sent it. If nothing
 * else wrote a newer `ledger_head` step for this mission between this
 * worker's own close and its own verify, the two values are byte-identical
 * and the check stays silent. If something else did — a second worker
 * closing the same mission, the double-mission shape this repository has
 * already paid for once — the cloud now refuses the verify with
 * `head_disagree` instead of binding a Verdict to a head it no longer holds.
 * The check was always correct; it simply had nothing to compare.
 *
 * WHY `pack_digest` IS NOT RECOMPUTED HERE INSTEAD OF BEING SENT: it was
 * considered, on the cloud side, and rejected — the materialized tree is a
 * strict superset of what any claim carried, so a value derived from the
 * claim payload would be a DIFFERENT number under the same column name, "not
 * a weaker measurement, a fabricated one." The same argument applies with the
 * words swapped if this function tried to derive it from anything other than
 * the tree itself, which is exactly what `materializedTreeDigest` reads.
 *
 * Every piece is independently optional and independently guarded: a digest
 * that cannot be computed, a critique file that does not exist, a ledger with
 * no `BudgetConsumed` event, a snapshot that failed to parse — none of that
 * may ever turn into a blocked or malformed verify call.
 *
 * @param {{repo:string, snapshot:object|null, events:object[]}} args
 */
export function verifyEvidence({ repo, snapshot, events } = {}) {
  let packDigest = null;
  try {
    packDigest = repo ? materializedTreeDigest(repo) : null;
  } catch {
    packDigest = null;
  }

  let critique = null;
  try {
    critique = repo ? selfCritiqueEvidence(repo) : null;
  } catch {
    critique = null;
  }

  let attemptCost = null;
  try {
    attemptCost = attemptCostEvidence(events);
  } catch {
    attemptCost = null;
  }

  let localHead = null;
  try {
    localHead = localHeadFromSnapshot(snapshot);
  } catch {
    localHead = null;
  }

  return {
    packDigest,
    selfCritiquePath: critique?.path ?? null,
    selfCritiqueDigest: critique?.digest ?? null,
    attemptCost,
    localHead,
  };
}

async function cloudPost(fn, body = {}) {
  const cfg = loadCloudConfig();
  if (!cfg?.token) {
    return { ok: false, skipped: true, error: "not linked — run: morning link <token>", reason: "missing_credential" };
  }
  if (body.workspace_id && body.workspace_id !== cfg.workspace_id) {
    return {
      ok: false,
      status: 403,
      error: "wrong workspace — linked token does not match requested workspace_id",
      reason: "wrong_workspace",
    };
  }
  const base = planeBaseFor(cfg);
  if (!base) {
    return { ok: false, skipped: true, error: planeProblem(process.env, undefined, "this link"), reason: "plane_not_configured" };
  }
  const url = `${base}/${fn}`;
  const label = body.action || fn;
  const timeoutMs = cloudTimeoutMs();
  // One deadline covers the whole exchange — connect, headers AND body. Bounding
  // only the request would leave the trickle case (measured: unbounded) open.
  const deadline = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({ workspace_id: cfg.workspace_id, ...body }),
      signal: deadline,
    });
  } catch (err) {
    if (!isTimeoutError(err)) throw err;
    return {
      ok: false,
      reason: "timeout",
      timedOut: true,
      error: `cloud ${label} timed out after ${timeoutMs}ms — no answer from ${base}`,
    };
  }

  /**
   * A 2xx whose body we could not read is NOT a success.
   *
   * `await res.json().catch(() => ({}))` turned every unreadable body — a
   * truncated response, a proxy's HTML error page, and now a body read that hit
   * our own deadline — into `{}`, and `res.ok` then returned `{ok: true}` from
   * it. Every caller reads the body for the thing it came for: `claim_token`,
   * `mission_id`, `count`, `status`. The worst of them is `close`: an
   * unreadable 200 became `{ok:true, status: undefined}`, `runMission`
   * persisted `closed: true`, and `flushPendingCloud` then skips the mission
   * forever as "nothing pending". A close that never landed, recorded as
   * landed. Rule 11 — a failed measurement must never print as a clean one.
   *
   * The failure half stays lenient on purpose: an error response with an HTML
   * body must still report its status rather than be masked by a parse error.
   */
  let data = {};
  let bodyError = null;
  try {
    data = await res.json();
  } catch (err) {
    // Our own deadline firing mid-body is a TIMEOUT, not a malformed answer.
    // The two need different names because they need different responses: a
    // timeout is transient and the lease is kept, a malformed 2xx is the
    // server disagreeing with us about what it just said.
    if (isTimeoutError(err) || deadline.aborted) {
      return {
        ok: false,
        reason: "timeout",
        timedOut: true,
        status: res.status,
        error: `cloud ${label} timed out after ${timeoutMs}ms — ${base} answered`
          + ` ${res.status} but never finished the body`,
      };
    }
    bodyError = err?.message || String(err);
    data = {};
  }
  if (res.ok && bodyError) {
    return {
      ok: false,
      reason: "unreadable_response",
      status: res.status,
      error: `cloud ${label} answered ${res.status} but its body could not be read: ${bodyError}`,
    };
  }
  if (!res.ok) {
    const { credentialShaped } = classifyCloudRefusal(res.status, data.error);

    if (credentialShaped) {
      // Confirmed, never assumed: see AUTH_FAILURES_BEFORE_REVOKE above.
      const confirmed = noteAuthFailure(data.error || `http_${res.status}`);
      if (confirmed && cfg.hosted) {
        // Hosted: latched in hosted.json by noteAuthFailure; the worker stops
        // with 78. revokeLocalCredential never runs — there is nothing local.
        return hostedTokenRefused(res.status, data.error || res.statusText);
      }
      if (!confirmed) {
        return {
          ok: false,
          status: res.status,
          error: data.error || res.statusText,
          reason: "auth_unconfirmed",
          data,
        };
      }
      revokeLocalCredential(data.error || `http_${res.status}`);
      return {
        ok: false,
        status: res.status,
        error: data.error || res.statusText,
        reason: "revoked_token",
        data,
      };
    }
    return { ok: false, status: res.status, error: data.error || res.statusText, data };
  }
  if (cfg.hosted) noteHostedSuccess();
  else noteCloudSuccess();
  return { ok: true, ...data };
}

export async function cloudStart({ goal, repo, doneWhen, executor, fleet, max_streams, agentId }) {
  /* A transport error (refused, DNS, dropped Wi-Fi) is an ANSWER here, not a
   * throw. `cloudPost` rethrows every non-timeout fetch error and neither
   * caller of this function catches it: `lib/run.js` runs after
   * `bin/morning.js` has called `recordRun()`, whose refund fires only on a
   * returned result, and `lib/fleet.js` runs after `stwin fleet init` has
   * written the fleet's opening events. Both already read `{ok:false}` (not
   * `skipped`) as "continue locally" — run.js says so in words — so the
   * caught error takes exactly that shape. A timeout never reaches the catch:
   * `cloudPost` already answers it. `cloudPost` itself is unchanged for every
   * other caller. */
  try {
    return await startReport({ goal, repo, doneWhen, executor, fleet, max_streams, agentId });
  } catch (e) {
    return { ok: false, skipped: false, network: true, error: String(e?.message || e) };
  }
}

function startReport({ goal, repo, doneWhen, executor, fleet, max_streams, agentId }) {
  return report("start", {
    goal,
    repo,
    done_when: doneWhen || null,
    executor: executor || "cli://claude-code",
    // `?? 4` stood here, above the runtime's real cap of MAX_WRITERS. The one
    // number the cloud was told about this machine's parallelism was the wrong
    // one, and it was a second copy of a limit the runtime already owns.
    ...(fleet ? { fleet: true, max_streams: Math.min(max_streams ?? FLEET_MAX_STREAMS, FLEET_MAX_STREAMS) } : {}),
    // `sessiontwin` `3283acd`: `start` now takes an optional `agent_id`, ONE
    // name, no alias. Sent only when the operator named one — never
    // `agent_id: null`, the same way `fleet` above is never sent as `false`.
    // The cloud validates it against THIS workspace's `agents` BEFORE it
    // reserves a run and refuses with `blocked` otherwise; the caller
    // (`lib/run.js`) is the one that turns that refusal into a stopped run.
    ...(agentId ? { agent_id: agentId } : {}),
  });
}

export async function cloudSteps(missionId, steps, { claimToken } = {}) {
  return report("steps", {
    mission_id: missionId,
    // Bounded before it leaves this machine (B7) — `lib/step-bounds.js`. A
    // step inside both caps is sent exactly as it was built.
    steps: Array.isArray(steps) ? steps.map(boundStep) : steps,
    ...(claimToken ? { claim_token: claimToken } : {}),
  });
}

/**
 * The local ledger head this close is entitled to cite.
 *
 * Read straight out of the runtime snapshot `stwin report --json` produced —
 * one source, carried by reference, never recomputed here. If this function
 * derived a head of its own from the events, Mission Control could be shown a
 * head that disagrees with the one inside the snapshot beside it, and there
 * would be no way to say which of the two the founder is reading.
 *
 * Absent is `null`. Failed and refused closes still send that null — they do
 * not claim verified, and omitting the field is a different claim from "we
 * looked and there was none". A completed locally-started close with no head
 * is not sent at all; see `completedCloseNeedsHead`.
 *
 * @param {object|null} snapshot  a `stwin.report.v1` object, or null
 */
export function localHeadFromSnapshot(snapshot) {
  const head = snapshot?.citations?.local_head;
  return head && typeof head === "object" ? head : null;
}

/**
 * A completed close that cites no chain is not a close this client will send
 * for a locally-started CLI run.
 *
 * machine_queue is already refused by the server when the head is absent.
 * Locally-started CLI (`morning run` / fleet — no lease token) used to post
 * `{passed:true}` with `local_head: null` and land UNBOUND: a real Verdict
 * whose `passed` boolean was true. That is the Session C leftover. This is
 * the client half: no head, no completed close. Failed and refused closes
 * still travel. machine_queue still posts — the server check is not weakened.
 *
 * @returns {{ok:false, error:string, ledger_binding:"absent", reason:string, phase:"close"}|null}
 */
export function completedCloseNeedsHead(snapshot, { passed, status, refused, claimToken } = {}) {
  const completed = refused !== true
    && status !== "failed"
    && status !== "refused"
    && (passed === true || status === "completed");
  if (!completed) return null;
  if (localHeadFromSnapshot(snapshot)) return null;
  // A lease token means machine_queue: the server already 400s an unsigned
  // completion. Do not duplicate that refusal here — crash-recovery fixtures
  // post through this function with a token and an unhashed ledger.
  if (claimToken) return null;
  return {
    ok: false,
    error: "local ledger head required to close as completed —"
      + " this close cites no chain, so nothing distinguishes it from a report"
      + " nobody's runtime produced",
    ledger_binding: "absent",
    reason: "unbound_head",
    phase: "close",
  };
}

export async function cloudClose(missionId, {
  passed,
  refused,
  status,
  summary,
  executor,
  runtime_snapshot,
  claimToken,
} = {}) {
  const blocked = completedCloseNeedsHead(runtime_snapshot, {
    passed,
    status,
    refused,
    claimToken,
  });
  if (blocked) return blocked;
  /* Nothing in a close leaves this machine unredacted (audit v2, roadmap item
   * 8). The snapshot carries the goal, every verdict's detail, every denial's
   * target and every crash reason, and the summary falls back to `stwin
   * report`'s stdout — a denied `curl -H "Authorization: Bearer …"` put the
   * bearer on the wire. Every close goes through this function (run.js, fleet.js,
   * fleet-claim.js, and the retry of each), so the masking is here: the same
   * shapes step titles get, masked in place, never dropped. The head is read
   * from the redacted snapshot below, so the two copies sent are one object. */
  runtime_snapshot = redactSecretsDeep(runtime_snapshot);
  if (typeof summary === "string") summary = redactSecrets(summary);
  return report("close", {
    mission_id: missionId,
    passed,
    refused,
    status,
    summary,
    executor,
    runtime_snapshot: runtime_snapshot || null,
    // The same object the snapshot carries, hoisted to the top level so the
    // binding does not depend on a consumer reaching three levels into an
    // evidence blob. The server refuses the two if they ever disagree.
    // Local-start and machine_queue both go through this line — dropping it
    // is the mutation that turns a bound close back into an unbound one.
    local_head: localHeadFromSnapshot(runtime_snapshot),
    ...(claimToken ? { claim_token: claimToken } : {}),
  });
}

/**
 * Post session learnings for a mission that has already closed.
 *
 * SEPARATE FROM `cloudClose` ON PURPOSE. Close is the mission's evidence and it
 * must be the smallest, most reliable request this client makes — it carries
 * the ledger head that binds the verdict. Learnings are a nice-to-have that
 * involves a local model call and can fail for a dozen ordinary reasons. Riding
 * them on the close payload would mean an extraction problem could delay, or
 * enlarge, the one request that must not fail.
 *
 * So: close first, learn second, and a failure here is logged and dropped.
 *
 * @param {string} missionId
 * @param {{learnings: object[], tool?: string, sessionId?: string, digest?: string, claimToken?: string}} opts
 */
export async function cloudLearnings(missionId, { learnings, tool, sessionId, digest, claimToken } = {}) {
  if (!Array.isArray(learnings) || !learnings.length) {
    return { ok: true, stored: 0, reason: "nothing to send" };
  }
  return report("learnings", {
    mission_id: missionId,
    // Only the typed rows. No transcript, no prompt, no model prose — this
    // object is the entire surface that leaves the machine.
    learnings: learnings.map((l) => ({ kind: l.kind, statement: l.statement })),
    ...(tool ? { tool } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(digest ? { digest } : {}),
    ...(claimToken ? { claim_token: claimToken } : {}),
  });
}

/**
 * Post the worker's report of what `materializeSkills` did with the skills
 * this claim carried — the report half of `public.skill_carries`
 * (`lib/skill-carriage.js` shapes the body; this is the wire only).
 *
 * SEPARATE FROM `cloudClose` for the same reason `cloudLearnings` is: close
 * is the mission's evidence and must stay the smallest, most reliable request
 * this client makes. A skill report is bookkeeping about a side effect that
 * already happened on disk before this call is ever made, so a failure here
 * must never touch the mission's own `ok`. `body` is `null` (never built,
 * never sent) whenever `buildSkillCarriageReport` found nothing reportable —
 * that is not this function's failure to detect, it is the caller's.
 *
 * @param {{action: string, mission_id: string, claim_token?: string,
 *   skills: object[]}|null} body  the exact wire body `buildSkillCarriageReport`
 *   returned, or null/undefined for "nothing to send".
 */
export async function cloudSkillCarriage(body) {
  if (!body || !Array.isArray(body.skills) || !body.skills.length) {
    return { ok: true, sent: 0, reason: "nothing to send" };
  }
  const { action, ...rest } = body;
  return report(action, rest);
}

/** Release a machine_queue claim after local abort (doctor/license/init). */
export async function cloudRelease({ missionId, claimToken, reason } = {}) {
  return report("release", {
    mission_id: missionId,
    claim_token: claimToken,
    reason: reason || "aborted before local execution",
  });
}

/** List CLI missions waiting for this linked machine. */
export async function cloudPending({ repo, machineId, tools, machineLabel } = {}) {
  return report("pending", {
    ...(repo ? { repo } : {}),
    ...(machineId ? { machine_id: machineId } : {}),
    ...(machineLabel ? { machine_label: machineLabel } : {}),
    ...(tools ? { tools } : {}),
    // See FLEET_DECLARED. Without it a fleet is invisible to this worker, and
    // an invisible fleet reads as an empty queue rather than as work refused.
    fleet: FLEET_DECLARED,
    // Same two-layer visibility for scans: this build carries scan-claim.js,
    // so it declares. An older morning sends nothing and is never shown one.
    scan: true,
  });
}

/**
 * Claim a queued CLI mission (or the next matching pending).
 */
export async function cloudClaim({ missionId, repo, machineId, claimToken, tools, machineLabel } = {}) {
  return report("claim", {
    ...(missionId ? { mission_id: missionId } : {}),
    ...(repo ? { repo } : {}),
    ...(machineId ? { machine_id: machineId } : {}),
    ...(machineLabel ? { machine_label: machineLabel } : {}),
    ...(claimToken ? { claim_token: claimToken } : {}),
    ...(tools ? { tools } : {}),
    /* On BOTH the fresh claim and the `already_claimed` heartbeat, because the
     * server re-checks it on both and answers a declared worker with the fleet's
     * streams either way — which is how a restarted worker gets its streams back
     * instead of resuming a fleet it can no longer describe. Omitting it here
     * earns a 409 `fleet_worker_required`, not a silent empty queue. */
    fleet: FLEET_DECLARED,
    scan: true,
  });
}

/**
 * Upload the derived company map of a claimed scan mission. Rides the same
 * trust seam as steps — claim token, heartbeat server-side — and lands in
 * company_maps, never in mission_steps.payload. Paths and counts only; the
 * server refuses a payload carrying file contents (checkCompanyMap).
 */
export async function cloudScanResult(missionId, { map, opportunities, claimToken } = {}) {
  return report("scan_result", {
    mission_id: missionId,
    map,
    // Criterion 3: the repository's own commands, observed (lib/scan-opportunities.js).
    // Absent, not empty, when none were run — an empty list says "ran, none".
    ...(Array.isArray(opportunities) ? { opportunities } : {}),
    ...(claimToken ? { claim_token: claimToken } : {}),
  });
}

/** Cached plan from cloud.json (no network). */
export function cachedCloudPlan() {
  const meta = readMeta();
  if (!meta) return { plan: null, checkedAt: null };
  return {
    plan: meta.plan ?? null,
    checkedAt: meta.plan_checked_at ?? null,
  };
}

/**
 * POST report action `status`, then persist `plan` + `plan_checked_at` on cloud.json.
 */
export async function refreshCloudPlan() {
  const cfg = loadCloudConfig();
  if (!cfg?.token) {
    return { ok: false, skipped: true, error: "not linked — run: morning link <token>", reason: "missing_credential" };
  }
  const res = await report("status", {});
  if (!res.ok) return res;
  const plan = res.plan ?? "free";
  const plan_checked_at = new Date().toISOString();

  /**
   * THE THIRD DOOR INTO THE SAME ROOM.
   *
   * This was `readMeta() || {}` too, and it was worse than the other two,
   * because what followed was `saveCloudConfig` — the full author, not a patch
   * (a patch since 2026-10-08, below).
   * On a failed read it would have called `saveCloudConfig({ token, plan,
   * plan_checked_at })` with no `workspace_id` and no `api_base`; both are
   * `undefined`, `JSON.stringify` drops them, and the machine unlinks itself
   * while recording what plan it is on. `morning license` and `morning doctor`
   * both reach this path, so the founder could have lost the credential by
   * asking a question about their subscription.
   *
   * Two writers erasing a credential is the defect that was found. `|| {}` on a
   * read that a writer then acts on is the CLASS, and it had three doors in
   * this file alone: `noteAuthFailure` (fixed earlier today, from the outside,
   * by routing it through `patchMeta`), `noteCloudSuccess`, and this one. The
   * rule that closes it is the same rule in all three places — you may not
   * rewrite a config you did not successfully read.
   */
  const latest = readMetaOutcome();
  if (latest.state !== "ok") {
    return {
      ok: false,
      reason: latest.state === "absent" ? "missing_credential" : "unreadable_config",
      plan,
      plan_checked_at,
      error: latest.state === "absent"
        ? "cloud.json disappeared while checking the plan — not recording it"
        : `refusing to rewrite an unreadable ${cloudPaths().file}: ${latest.error}`,
    };
  }

  /**
   * AND IT MAY NOT WRITE BACK THE LINK IT READ BEFORE ITS NETWORK CALL.
   *
   * This was `saveCloudConfig({ ...latest.meta, token: cfg.token, … })`: the
   * link author, with the token loaded before the round trip. A re-link during
   * that round trip (`morning link` in another terminal, the companion pairing
   * a new workspace) put `latest.meta` on the NEW workspace and `cfg.token` on
   * the OLD one, so the refresh wrote the old token into the new workspace's
   * slot. The new link then presented a token the plane does not know for it
   * and, two refusals later, revoked itself
   * (test/a-plan-refresh-does-not-overwrite-a-new-link.test.js).
   *
   * Two rules. The answer is about the link that asked: if the link on disk is
   * not that link any more, nothing is recorded. And a plan refresh records the
   * plan and nothing else — `patchMeta`, which never introduces a token.
   */
  const relinked = ["workspace_id", "linked_at", "token_prefix"]
    .filter((k) => (latest.meta[k] ?? null) !== (cfg[k] ?? null));
  if (relinked.length > 0) {
    return {
      ok: false,
      reason: "relinked",
      plan,
      plan_checked_at,
      error: `the link changed while checking the plan (${relinked.join(", ")}) — kept the new link, did not record the old link's plan`,
    };
  }
  const patched = patchMeta({ plan, plan_checked_at });
  if (!patched.ok) {
    return {
      ok: false,
      reason: patched.reason === "absent" ? "missing_credential"
        : patched.reason === "relinked" ? "relinked" : "unreadable_config",
      plan,
      plan_checked_at,
      error: patched.error,
    };
  }
  return { ok: true, plan, plan_checked_at };
}

export { resolveActiveToken };
