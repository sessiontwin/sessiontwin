/**
 * morning watch — claim queued Company OS missions and run them locally.
 *
 * Founder clicks Start in /os; this loop is the linked machine's pickup path.
 * Reuses runMission + existing ledger → report sync. No second runtime.
 */
import { homedir, userInfo, tmpdir } from "node:os";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  readdirSync,
  statSync,
  renameSync,
  copyFileSync,
  truncateSync,
  appendFileSync,
  realpathSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { writeFileNoFollow, writeFileNoFollowWithin } from "./fs-trust.js";
import { absolutePathOnly, DEFAULT_ABSOLUTE_PATH } from "./which.js";
import { git } from "./git.js";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { morningHome, morningPathForDisplay } from "./paths.js";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import {
  isLinked,
  cloudPending,
  cloudClaim,
  cloudRelease,
  cloudClose,
  cloudSteps,
  loadCloudConfig,
  cloudCredentialHorizon,
  linkStatus,
} from "./cloud.js";
import { resolveRepoIdentity, parseRemoteUrl } from "./repo.js";
import { planeBaseFor, planeProblem } from "./plane.js";
import {
  hostedMode,
  hostedMachineLabel,
  hostedExecutorRefusal,
  hostedUnlinkedRefusal,
  hostedLatchRefusal,
  holdHostedToken,
  HOSTED_TOKEN_ENV,
} from "./hosted.js";
import {
  runMission,
  flushPendingCloud,
  loadCloudState,
  saveCloudState,
  isDefinitiveClaimLoss,
  terminalCloudStatus,
  localLedgerOccupant,
} from "./run.js";
import { readLocalEvents } from "./ledger.js";
import { startDecisionBridge, sweepExpiredDecisions } from "./decision-bridge.js";
import { settleAllClosedForRepo } from "./decision-bridge.js";
import { planTick, planTickLine } from "./plan-tick.js";
import { salesDraftTick, salesDraftTickLine } from "./sales-draft-tick.js";
import { claimIsFleet, runClaimedFleet } from "./fleet-claim.js";
import { claimIsScan, runClaimedScan } from "./scan-claim.js";
import { surfaceClaimRecord } from "./claim-record.js";
import {
  acquireRepoLock,
  refreshRepoLock,
  releaseRepoLock,
  holdsRepoLock,
  inRepoLockPath,
  repoLockKey,
  claimLockExclusive,
  reclaimDeadLock,
  staleEnoughToReclaim,
  UNREADABLE_LOCK_STALE_MS,
  writeLockAtomic,
} from "./repo-lock.js";
import { provablyAnotherProcess, selfIdentity } from "./process-identity.js";
import { doctor, NODE_CHECK } from "./doctor.js";
import { recordRun, isPaid, usage } from "./license.js";
import { executorOnPath, workerWireTools, failoverSlug, probeExecutorStart } from "./executor-ready.js";
import { createStayAwake, stayAwakeRequested } from "./stay-awake.js";

/**
 * Repo-mismatch notices already spoken for this process, keyed by
 * `repoLockKey`. §38: nothing here re-decides the diagnosis — it only
 * remembers whether the founder was already told THIS shape of it, so a true
 * fact does not become log noise printed every 15 seconds forever.
 *
 * Map value cleared (deleted) means "announce again on the next mismatch" —
 * see the `idle_other_repos` branch below for both the write and the delete.
 */
const repoMismatchNoticeSeen = new Map();
/** Same once-per-change rule, for this repo's missions this worker cannot claim. */
const unclaimableNoticeSeen = new Map();

function sleep(ms, signal = null) {
  if (!signal) return new Promise((r) => setTimeout(r, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      done();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Abort between check and subscribe — clear immediately.
    if (signal.aborted) {
      clearTimeout(t);
      signal.removeEventListener("abort", onAbort);
      done();
    }
  });
}

/**
 * The machine half of the worker identity Mission Control sees. It used to be
 * the hostname — "Jordans-MacBook-Pro" — which put the owner's name on every
 * claim, heartbeat and mission row by default. It is now a random slug minted
 * once and kept in ~/.morning/machine-id, so it is stable across runs and
 * says nothing about who owns the Mac. If that file cannot be written the slug
 * lives for this process only: identity is lost across restarts (the lease
 * expires and the claim is re-taken), the name is still never sent.
 */
let processMachineSlug = null;
function machineSlug(home = homedir()) {
  const file = join(morningHome({ home }), "machine-id");
  try {
    const kept = readFileSync(file, "utf8").trim();
    if (/^mac-[a-f0-9]{8}$/.test(kept)) return kept;
  } catch {
    /* absent or unreadable — mint below */
  }
  const minted = `mac-${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${minted}\n`, { mode: 0o600, flag: "wx" });
    return minted;
  } catch (e) {
    // Another process minted it between our read and write: use theirs.
    if (e && e.code === "EEXIST") {
      try {
        const kept = readFileSync(file, "utf8").trim();
        if (/^mac-[a-f0-9]{8}$/.test(kept)) return kept;
      } catch {
        /* fall through */
      }
    }
    processMachineSlug ||= minted;
    return processMachineSlug;
  }
}

function machineIdFor(repo, home = homedir()) {
  const host = machineSlug(home);
  const id = resolveRepoIdentity(repo) || "repo";
  return `${host}:${String(id).replace(/[^a-zA-Z0-9._/-]/g, "").slice(0, 40)}`;
}

/**
 * The watch lock IS the repository lock (lib/repo-lock.js).
 *
 * It used to be `<repo>/.stwin/watch.lock` and nothing else — a lock stored
 * inside the directory an operator archives to clear a mission, which morning's
 * own refusal text tells them to remove. `rm -rf .stwin` therefore unlocked a
 * live run, and on 2026-08-11 that let a second `stwin start` write a second
 * MissionCreated into a ledger that already had one. The authority now lives in
 * `~/.morning/locks/`; the in-repo file is kept as a mirror so an operator can
 * still see it and a holder from before this change is still honoured.
 *
 * These names stay because `watchOnce`, `watchLoop`, the crash matrix and the
 * chaos suite all speak them.
 */
const watchLockPath = inRepoLockPath;
const acquireWatchLock = acquireRepoLock;
const refreshWatchLock = refreshRepoLock;
const releaseWatchLock = releaseRepoLock;

/** Persist claim token immediately after cloud claim (crash-safe before run). Exported for recovery tests. */
export function persistClaimLocally(repo, claimed, goal) {
  const prior = loadCloudState(repo) || {};
  const sameOpen = prior.mission_id === claimed.mission_id && prior.claimed && !prior.closed;
  const liveCount = readLocalEvents(repo).length;
  saveCloudState(repo, {
    ...prior,
    mission_id: claimed.mission_id,
    goal: goal || claimed.goal,
    claim_token: claimed.claim_token,
    claimed: true,
    closed: false,
    abandoned: false,
    agent_id: claimed.agent_id || prior.agent_id,
    /* Hosted only: the executor the mission named, so a restart's RESUME can ask
     * the hosted executor rule before it re-claims (watchOnceLocked). Mac mode
     * writes exactly the fields it always wrote. */
    ...(hostedMode() && claimed.executor ? { executor: String(claimed.executor) } : {}),
    claimed_at: new Date().toISOString(),
    // A different mission's close-retry and release markers are not this
    // mission's. `pending_error` tells flushPendingCloud "a close we already
    // attempted for a mission we DID run" — inherited by a new claim, it lets
    // a crash mid-run close the new mission from its partial ledger.
    ...(sameOpen
      ? {}
      : {
          pending_error: undefined,
          pending_phase: undefined,
          released_at: undefined,
          release_pending: undefined,
          release_reason: undefined,
          release_error: undefined,
        }),
    // Snapshot live ledger so stale prior events cannot look like "this run's work".
    before_count: sameOpen && typeof prior.before_count === "number" ? prior.before_count : liveCount,
    last_synced_index: sameOpen && typeof prior.last_synced_index === "number"
      ? prior.last_synced_index
      : liveCount,
  });
}

/**
 * Close a claimed mission as failed, with the reason in its summary — for a
 * mission that cannot be attempted at all and that another claim would only
 * refuse again (run.js `close_as_failed`). Fails soft: `{ok:false}` sends the
 * caller back to an ordinary release.
 */
async function closeFailedClaim({ missionId, claimToken, summary }) {
  try {
    const r = await cloudClose(missionId, { passed: false, status: "failed", summary, claimToken });
    return r && r.ok !== false && !r.error ? { ok: true } : { ok: false, error: r?.error || "close refused" };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

async function releaseClaim(repo, claimed, reason) {
  if (!claimed?.mission_id || !claimed?.claim_token) return { ok: false, skipped: true };
  const rel = await cloudRelease({
    missionId: claimed.mission_id,
    claimToken: claimed.claim_token,
    reason,
  });
  return applyReleaseResult(repo, claimed, rel, reason);
}

/**
 * Retry cloud release when local state is release_pending.
 * Must run before any resume/heartbeat — otherwise leased_at renews forever.
 * @param {string} repo
 * @param {(repo: string, claimed: object, reason: string) => Promise<object>} [releaseFn]
 * @returns {Promise<{ attempted: boolean, pending: boolean, error?: string, mission_id?: string }>}
 */
export async function flushReleasePending(repo, releaseFn = releaseClaim) {
  const prior = loadCloudState(repo);
  if (!(prior?.release_pending && prior?.claim_token && prior?.mission_id && !prior.closed)) {
    return { attempted: false, pending: false };
  }
  await releaseFn(
    repo,
    { mission_id: prior.mission_id, claim_token: prior.claim_token },
    prior.release_reason || "retry pending release",
  );
  const after = loadCloudState(repo);
  if (after?.release_pending && after?.claim_token) {
    return {
      attempted: true,
      pending: true,
      error: after.release_error || "cloud release still pending",
      mission_id: after.mission_id,
    };
  }
  return { attempted: true, pending: false, mission_id: prior.mission_id };
}

/**
 * Apply cloud release outcome to local claim state.
 * Exported for chaos / recovery tests — deterministic local half of release.
 *
 * - ok → clear claim
 * - 403/409 / foreign holder → poison local claim (do not stuck-resume)
 * - other failure → release_pending for retry
 */
function applyReleaseResult(repo, claimed, rel, reason) {
  const prior = loadCloudState(repo);
  if (!(prior?.mission_id === claimed.mission_id && !prior.closed)) {
    return rel;
  }
  if (rel?.ok) {
    saveCloudState(repo, {
      ...prior,
      claimed: false,
      claim_token: undefined,
      released_at: new Date().toISOString(),
      release_reason: reason,
      release_pending: false,
    });
  } else {
    // Definitive loss (wrong token / foreign holder): clear local claim so
    // watch is not stuck forever resuming a dead lease.
    const lost = rel?.status === 403 || rel?.status === 409
      || /does not hold|already claimed|not found/i.test(String(rel?.error || ""));
    if (lost) {
      saveCloudState(repo, {
        ...prior,
        claimed: false,
        claim_token: undefined,
        release_pending: false,
        released_at: new Date().toISOString(),
        release_reason: reason,
        release_error: rel?.error || "release failed — cleared local claim",
      });
    } else {
      saveCloudState(repo, {
        ...prior,
        release_pending: true,
        release_reason: reason,
        release_error: rel?.error || "release failed",
        updated_at: new Date().toISOString(),
      });
    }
  }
  return rel;
}

/** The claim this repo is holding right now, or null. */
function openClaim(repo) {
  const s = loadCloudState(repo);
  if (!(s?.claimed && s?.claim_token && s?.mission_id && !s.closed)) return null;
  return s;
}

/**
 * Give back a lease this machine is holding but cannot work.
 *
 * MEASURED GAP, 2026-08-11. `watchOnceLocked` gates on `doctor(repo)` before it
 * touches the claim at all — correct, because a machine with no agent CLI must
 * not take new work. But the gate `return`s, and the return is above every path
 * that could hand a lease back. So a worker that HELD a claim and then lost its
 * tool (claude uninstalled, PATH changed under launchd, login expired) polled
 * forever printing "Execution Worker not ready" while the mission it had already
 * claimed stayed Working in Mission Control with nobody on it — the exact shape
 * of the gap this lane exists to close, produced by the worker itself.
 *
 * A refusal to work is a decision to give the work back. No second release path:
 * this is `releaseClaim` → `cloudRelease`, the one every other refusal uses.
 */
async function releaseIfStranded(repo, reason) {
  const held = openClaim(repo);
  if (!held) return { released: false };
  const rel = await releaseClaim(
    repo,
    { mission_id: held.mission_id, claim_token: held.claim_token },
    reason,
  ).catch((e) => ({ ok: false, error: e?.message || String(e) }));
  return { released: Boolean(rel?.ok), mission_id: held.mission_id, error: rel?.ok ? undefined : rel?.error };
}

function clearLocalClaim(repo, reason) {
  const prior = loadCloudState(repo) || {};
  saveCloudState(repo, {
    ...prior,
    claimed: false,
    claim_token: undefined,
    release_pending: false,
    released_at: new Date().toISOString(),
    release_reason: reason,
  });
}

/**
 * Give up a claim this machine can never recover, and stop retrying its close.
 *
 * P1 §14 (crash points 2, 5, 9): a crash between the cloud write and the local
 * record — or a partition long enough for the cloud to reassign — left local
 * state saying `claimed` with a token the cloud has already invalidated. Every
 * later cycle resumed that dead mission, got 403/409, returned early, and never
 * polled the queue again: the worker was wedged forever on one machine while
 * real work piled up as Ready. Clearing the claim is what puts it back to work.
 *
 * When the cloud says the mission is already terminal, also mark it closed so
 * flushPendingCloud stops re-posting a close that can only ever 403.
 */
function abandonLocalClaim(repo, reason, { closedStatus = null } = {}) {
  const prior = loadCloudState(repo) || {};
  saveCloudState(repo, {
    ...prior,
    claimed: false,
    claim_token: undefined,
    release_pending: false,
    released_at: new Date().toISOString(),
    release_reason: reason,
    // Stops flushPendingCloud from re-posting evidence with a token the cloud
    // has already rejected (and, worse, with no token at all once cleared).
    abandoned: true,
    ...(closedStatus
      ? {
          closed: true,
          status: closedStatus,
          closed_at: prior.closed_at || new Date().toISOString(),
          pending_error: undefined,
          pending_phase: undefined,
        }
      : {}),
  });
}

/**
 * Does THIS process already hold the repo's watch lock?
 *
 * The pid in the lock file is the whole answer. `watchLoop` takes the lock and
 * then calls `watchOnce` in the same process, so `watchOnce` must be able to
 * tell "my own loop holds this" from "another process holds this" — and must
 * not release a lock it did not take. `holdsRepoLock` reads the durable file
 * first, so this still answers truthfully after `.stwin` was archived out from
 * under a running mission.
 */
const holdsWatchLock = holdsRepoLock;

const DOCTOR_SOFT_OPTIONAL = new Set(["Claude Code CLI"]);

const DOCTOR_WATCH_DO = Object.freeze({
  "Execution tools":
    "Install a local CLI tool (Claude Code, Codex, Cursor, …) or run morning watch --demo.",
  git: "Install git and ensure it is on PATH for this process (launchd PATH is not your interactive shell PATH).",
  [NODE_CHECK]:
    `Install ${NODE_CHECK}; the node launchd sees must be the same one \`morning doctor\` reports.`,
  "Participant isolation":
    "Provision an isolated OS user (STWIN_PARTICIPANT_USER) or set STWIN_ALLOW_SAME_UID_PARTICIPANT=1 only if you accept same-UID risk, then: morning doctor",
});

/**
 * Map a failed `doctor()` report onto the watch cycle's error + blocked shape.
 *
 * MEASURED GAP: launchd `morning watch` logged the single sentence
 * "Execution Worker not ready" for every `doctor().ok === false`. Interactive
 * `morning doctor` can be all-green — or fail isolation, git, or PATH — while
 * that log names none of them. Operators cannot tell those failures apart.
 * The first required check that is not ok is the sentence; blocked follows it.
 */
export function doctorWatchFailure(d) {
  const fail = (d?.checks || []).find((c) => !c.ok && !DOCTOR_SOFT_OPTIONAL.has(c.name));
  const name = fail?.name || "doctor";
  const detail = String(fail?.detail || "required check failed");
  return {
    error: `${name}: ${detail}`,
    blocked: {
      missing: name,
      why: detail,
      do: DOCTOR_WATCH_DO[name] || "Run `morning doctor` and fix the first failing check.",
    },
  };
}

/**
 * The pre-claim executor gate for ONE queued mission: null when this machine
 * can run it, otherwise the cycle result that refuses it (never invent Claude).
 * Zero-spawn — `executorOnPath` only reads PATH.
 */
function executorRefusal(mission) {
  const need = String(mission?.executor || "").trim();
  if (!need) {
    return {
      ok: false,
      phase: "doctor",
      error: "queued mission has no executor — refuse silent Claude fallback",
      blocked: {
        missing: "mission.executor",
        why: "Server returned a machine_queue row without a tool URI",
        do: "Re-enqueue the mission with an explicit cli:// executor",
      },
    };
  }
  const ready = executorOnPath(need);
  if (ready.ok) return null;
  return {
    ok: false,
    phase: "doctor",
    error: `${ready.label} not ready for ${need}`,
    blocked: {
      missing: ready.label,
      why: `Mission requires ${need}; ${ready.detail}`,
      do: `Install/login ${failoverSlug(need)} on this machine (customer BYOK).`,
    },
  };
}

/**
 * The second half of the pre-claim gate: the executor is on PATH (above) — can
 * it START? `probeExecutorStart` runs `<bin> --version` and, for Claude Code,
 * `claude auth status`, each under a deadline that kills its process group.
 *
 * A claim spent on a machine that cannot start the executor is not free: the
 * plane allows a mission three lifetime claims, and the real-repo worker
 * completed 5 of 49 claims — most of the rest because `claude` could not
 * start (as reported in the 2026-10-07 build brief; not re-measured here).
 * So the question is asked BEFORE `cloudClaim`, and a "no" claims nothing.
 *
 * `probes` memoises per executor URI within ONE cycle — a queue of five
 * claude-code missions costs one probe, not five. Nothing is cached across
 * cycles: a founder who signs in is picked up on the very next poll.
 */
async function executorStartRefusal(mission, probes) {
  const need = String(mission?.executor || "").trim();
  let pending = probes.get(need);
  if (!pending) {
    pending = probeExecutorStart(need);
    probes.set(need, pending);
  }
  const probe = await pending;
  if (probe.ok) return null;
  return {
    ok: false,
    phase: "executor",
    error: `${probe.label} cannot start for ${need} (${probe.stage}): ${probe.detail} — nothing was claimed`,
    executor_probe: {
      executor: need,
      stage: probe.stage,
      credential: probe.credential,
      detail: probe.detail,
    },
    blocked: {
      missing: probe.stage === "credential" ? `${probe.label} credential` : probe.label,
      why: `Mission requires ${need}; ${probe.detail}`,
      do: `${probe.fix || `repair ${failoverSlug(need)} on this machine`} — the worker re-checks on its next cycle; no claim was spent.`,
    },
  };
}

/**
 * One claim → execute → sync cycle.
 *
 * §14 CP6 (CLOSED for one machine): two processes that both called `watchOnce`
 * directly — library use, not the `morning watch` CLI, which always goes through
 * `watchLoop`'s lock — each renewed the SAME claim_token, and the cloud answered
 * `already_claimed` to both because renewal is LWW with no CAS and no fencing
 * token. Nothing downstream could tell them apart, so two supervisors ran the
 * same mission against the same repo, doubling every effect.
 *
 * `watchOnce` now takes the same on-disk lock `watchLoop` does, so the guard no
 * longer depends on the caller having chosen the right entry point. A second
 * PROCESS is refused; a `watchLoop` that already holds it passes straight
 * through and keeps its lock on the way out.
 *
 * STILL OPEN, and not closeable here: two processes that share a claim_token
 * across two MACHINES. The lock is a file on one filesystem; the platform gives
 * LWW with no CAS and mints no fencing token, so nothing on the client side can
 * separate them. That needs a server-side CAS on the lease.
 * Also still open in-process: two concurrent `watchOnce` calls inside ONE
 * process see their own pid and both proceed. In-process concurrency is the
 * embedder's to serialise — the pid cannot distinguish it, and inventing a
 * second in-memory mutex would guard a case no crash produces.
 *
 * @returns {{ ok: boolean, empty?: boolean, phase?: string, error?: string, mission_id?: string, out?: object }}
 */
/**
 * Whether a claimed mission asked for a draft pull request after a PASS
 * (lib/draft-pr.js). The plane sends `draft_pr` as a boolean; only `true` is
 * a yes. Absent (an older plane), false, "true", 1: not asked — the same rule
 * `openDraftPr` applies to its own `optIn`, so no shape of claim can push a
 * branch that the founder did not ask for in exactly one way.
 */
export function draftPrFromClaim(claimed) {
  return claimed?.draft_pr === true;
}

export async function watchOnce(opts = {}) {
  const { repo } = opts;
  // A caller inside watchLoop already holds it; anything else must take it.
  if (repo && holdsWatchLock(repo)) return watchOnceLocked(opts);
  const lock = repo ? acquireWatchLock(repo) : { ok: true };
  if (!lock.ok) {
    return { ok: false, phase: "lock", error: lock.error, retry: true };
  }
  try {
    return await watchOnceLocked(opts);
  } finally {
    if (repo) releaseWatchLock(repo);
  }
}

/**
 * The refusal for a machine whose cloud credential cannot be used — and WHICH
 * kind, because "never linked" and "linked, token expired yesterday" need the
 * same command but not the same sentence. An expired or revoked credential is
 * named with its date and the one command that fixes it; the plain unlinked
 * case keeps its original words.
 */
/** "this Mac" only where it is one: the same refusal reaches Linux and container workers. */
function thisMachine(platform = process.platform) {
  return platform === "darwin" ? "this Mac" : "this machine";
}

/**
 * The words the bin prints when `morning watch` (or `watch install`) meets a
 * missing, expired, revoked or unreadable credential — true for the platform
 * and the supervisor it is running under. It used to say "on this Mac" and
 * "restarted by launchd" and suggest `morning watch install` to a Linux
 * operator who had typed `--systemd`; that command refuses on Linux.
 *
 * @param {{credential?: object|null, error?: string}} refusal  `unlinkedRefusal()`
 * @param {{install?: boolean, systemd?: boolean, platform?: string}} opts
 */
export function unlinkedRefusalText(refusal, { install = false, systemd = false, platform = process.platform } = {}) {
  /* Hosted: the remedy is the host's environment (SESSIONTWIN_WORKER_TOKEN),
   * never `morning connect` — there is no browser and no Mac to approve on. */
  if (refusal?.hosted) {
    return `✗ ${refusal.error}${refusal.blocked?.do ? `\n  → ${refusal.blocked.do}` : ""}`;
  }
  const installCmd = systemd ? "morning watch install --systemd" : "morning watch install";
  if (refusal?.credential?.state === "keychain_unavailable") {
    // The link is intact; a re-link here would replace a good credential.
    return `✗ ${refusal.error}\n  → ${refusal.blocked?.do || "unlock the login keychain"}`;
  }
  if (!refusal?.credential) {
    return install
      ? "not linked — an installed worker with no credential is a worker that cannot claim.\n"
        + `  → morning connect (or: morning link --token stwin_… --workspace <id>), then: ${installCmd}`
      : "not linked — run: morning connect (or: morning link --token stwin_… --workspace <id>)\n  Then: morning watch";
  }
  const supervisor = platform === "darwin"
    ? " (a worker installed with `morning watch install` is restarted by launchd and picks the new credential up on its own)"
    : platform === "linux"
      ? " (a worker installed with `morning watch install --systemd` is restarted by systemd and picks the new credential up on its own)"
      : "";
  return `✗ ${refusal.error}\n  → run \`morning connect\` on ${thisMachine(platform)} and approve the code it prints, then: `
    + (install ? installCmd : `morning watch${supervisor}`);
}

export function unlinkedRefusal(nowMs = Date.now(), { platform = process.platform, env = process.env } = {}) {
  if (hostedMode(env)) return hostedUnlinkedRefusal(env);
  const h = cloudCredentialHorizon({ env, nowMs });
  if (h.state === "expired" || h.state === "revoked" || h.state === "unreadable") {
    return {
      ok: false,
      phase: "link",
      error: h.message,
      credential: { state: h.state, expires_at: h.expires_at },
      blocked: {
        missing: "a current cloud credential",
        why: h.message,
        do: `Run \`morning connect\` on ${thisMachine(platform)} and approve the code it prints — `
          + "the worker picks the new credential up on its next cycle.",
      },
    };
  }
  /* cloud.json records a link and its expiry is not past, yet no token was
   * usable. When the login Keychain holds that token and did not answer
   * (locked, timed out, an ACL prompt nobody can click), this machine is still
   * linked: "No CLI token" and a re-link would push them to re-mint a credential
   * that is still good. Said as what it is, and carrying `credential` so the
   * watch writes it where /health reads it. */
  if (h.state !== "absent") {
    const st = linkStatus(env, nowMs);
    if (!st.ok && st.reason === "keychain_unavailable") {
      return {
        ok: false,
        phase: "link",
        error: st.error,
        credential: { state: "keychain_unavailable", expires_at: h.expires_at },
        blocked: {
          missing: "a login Keychain that answers",
          why: `${st.error}.`,
          do: `Unlock the login keychain on ${thisMachine(platform)} (log in to its desktop session, or open Keychain Access);`
            + " the worker reads the credential again on its next cycle — the link itself needs nothing.",
        },
      };
    }
  }
  return {
    ok: false,
    phase: "link",
    error: "not linked — run: morning connect (or: morning link --token stwin_… --workspace <id>)",
    blocked: {
      missing: "morning link",
      why: "No CLI token on this machine.",
      do: "morning connect, then morning watch",
    },
  };
}

async function watchOnceLocked({
  repo,
  demo = false,
  cloud = true,
  missionId = null,
  signal = null,
  /* The clock the credential's expiry is read against. Injected by
   * `watchLoop` (its `now`) so the expiry path is drivable in a test. */
  nowMs = Date.now(),
} = {}) {
  if (!isLinked(process.env, nowMs)) {
    const refusal = unlinkedRefusal(nowMs);
    if (repo && refusal.credential) {
      /* A worker on launchd that silently claims nothing looks exactly like a
       * quiet queue. Write the reason where /health and `morning watch status`
       * read it. */
      const { recordWatchFailure } = await import("./companion.js");
      recordWatchFailure(repo, refusal);
    }
    return refusal;
  }
  if (repo) {
    // Linked again (`morning connect` ran): an earlier expiry record is no longer true.
    const { clearWatchFailure } = await import("./companion.js");
    clearWatchFailure(repo, "link");
  }

  // --no-cloud must not claim OS queue missions (no evidence path back).
  if (!cloud) {
    return {
      ok: false,
      phase: "cloud",
      error: "morning watch requires cloud sync — omit --no-cloud",
      blocked: {
        missing: "cloud sync",
        why: "Claimed machine_queue missions must report evidence to SessionTwin.",
        do: "Run morning watch without --no-cloud",
      },
    };
  }

  // Gate worker readiness BEFORE claiming so we never leave Working stuck.
  // Do NOT call recordRun here — empty poll cycles must not burn free quota.
  // License is checked only when there is work to claim (below) so always-on
  // heartbeats still refresh Environment / Worker online when free runs are 0.
  if (!demo) {
    // `checkDisk: false` alongside the two flags already here, for the same
    // reason: this gate runs every 15s, forever, and doctor.js's own
    // discipline for this call site is ZERO extra subprocesses. `df` costs
    // one quick spawn — real, if small — and the row it drives is for the
    // founder reading `morning doctor` by hand, not the per-cycle gate.
    const d = doctor(repo, { buildGraph: false, probeVersions: false, checkDisk: false });
    /* The companion owns the file the browser polls and the log a human opens.
     * Imported here rather than at module load so a watch that never has to
     * say anything never pays for the pair server. Nothing in companion.js
     * imports this file, so there is no cycle. */
    const { recordWatchFailure, clearWatchFailure } = await import("./companion.js");
    if (!d.ok) {
      // Refusing the work means giving it back — see releaseIfStranded.
      const report = doctorWatchFailure(d);
      /* MAKE THE REFUSAL REACHABLE.
       *
       * This return happens BEFORE cloudPending, so no `environments` row is
       * written and `worker_online` stays false — correctly, because this
       * machine cannot work. What was wrong is that nothing anywhere said so:
       * the child's stdout was discarded, the founder got a bounce back to
       * /onboarding/setup, and not one sentence named the check. On a fresh
       * Mac that check is almost always Participant isolation, whose remedy
       * needs admin rights — precisely the thing the user must be told.
       *
       * This does NOT relax the gate. The cycle still returns here, still
       * claims nothing, still hands back any lease it was holding. It only
       * writes the reason down where `morning companion` serves it on /health.
       */
      recordWatchFailure(repo, { phase: "doctor", ...report });
      const stranded = await releaseIfStranded(
        repo,
        `${report.error} — returning the lease to the queue`,
      );
      return {
        ok: false,
        phase: "doctor",
        ...report,
        ...(stranded.released
          ? { released: true, mission_id: stranded.mission_id }
          : stranded.mission_id
            ? { released: false, mission_id: stranded.mission_id, release_error: stranded.error }
            : {}),
      };
    }
    /* Doctor passed — withdraw the doctor refusal and nothing else. A repo
     * mismatch recorded by the poll below is a different, still-true fact. */
    clearWatchFailure(repo, "doctor");
  }

  await flushPendingCloud(repo);

  const repoId = resolveRepoIdentity(repo);
  const machineId = machineIdFor(repo);
  /* A hosted worker says so on every poll and claim, so Mission Control lists
   * it as one. Mac mode sends no label here, exactly as before. */
  const machineLabel = hostedMode() ? hostedMachineLabel() : undefined;
  // Wire tools: agent CLIs plus the scan lane. Local "is there an agent"
  // questions stay on detectWorkerTools; the cloud needs the full wire list so
  // executorClaimAllowed can match a scan mission's cli://scan.
  const tools = workerWireTools({ includeDemoScript: Boolean(demo) });

  // P0: never heartbeat/resume a claim that still needs cloud release.
  // Previously release_pending kept claimed+token → renew leased_at forever.
  const pendingRel = await flushReleasePending(repo);
  if (pendingRel.pending) {
    return {
      ok: false,
      phase: "release",
      error: pendingRel.error || "cloud release still pending — will retry next cycle",
      mission_id: pendingRel.mission_id,
      retry: true,
    };
  }

  const prior = loadCloudState(repo);
  const storedToken = prior?.claimed && prior?.claim_token && !prior.closed
    ? prior.claim_token
    : null;
  const resumeMissionId = missionId
    || (prior?.claimed && prior?.mission_id && !prior.closed ? prior.mission_id : null);

  function licenseBlocked() {
    if (demo) return null;
    // Linked Company OS worker: SessionTwin workspace billing owns capacity.
    // Local free-run counters must NOT strand Hire/Start missions as Ready forever
    // while the worker is online but refuses to claim.
    if (isLinked()) return null;
    if (process.env.MORNING_ALLOW_OS_CLAIMS === "1") return null;
    const u = usage();
    if (!u.paid && u.remaining === 0) {
      return {
        ok: false,
        phase: "license",
        error: `free tier: ${u.limit} verified runs per month — upgrade at morning upgrade`,
        blocked: {
          missing: "morning free/pro capacity",
          why: "No free runs remaining this month.",
          do: "morning upgrade / morning activate",
        },
      };
    }
    return null;
  }

  /* THE BRAKE — checked before any cloud call on the "new work" path, never
   * on a resume (a resume's own ledger occupant IS the mission being resumed;
   * see `localLedgerOccupant`'s header). A repo whose ledger already holds a
   * mission this cycle did not claim will refuse `ensureStartedLocked`
   * downstream no matter what gets claimed here — every cloud call between
   * this line and that refusal burns a real objective for nothing. Asking the
   * question here, with data already on disk, means NO claim is made at all:
   * the queue is never touched, and nothing is left Working with no worker on
   * it. This does not touch, clear, or archive anything beyond the terminal
   * sweep `ensureStartedLocked` already performs on every attempt. */
  if (!resumeMissionId) {
    const occupant = localLedgerOccupant(repo);
    if (occupant) {
      return {
        ok: false,
        phase: "start",
        error: `repo already holds ${occupant.description} — refusing to claim new work `
          + "while the local ledger is occupied",
        blocked: {
          missing: "a repo this mission can own",
          why: `${repo} still holds ${occupant.description}; a new claim would certainly fail `
            + "the same way and burn a real objective for nothing.",
          do: "Finish or archive the existing mission (`stwin report`, then remove .stwin/) "
            + "before this worker can claim more work.",
        },
        retry: false,
      };
    }
  }

  let claimed;
  if (resumeMissionId) {
    const lic = licenseBlocked();
    if (lic) return { ...lic, mission_id: resumeMissionId };
    /* HOSTED, not --demo: a resume re-claims, and a re-claim is a claim. A
     * worker restarted without ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN must
     * not re-take a cli://claude-code mission it cannot run. The executor is the
     * one recorded at the first claim; when none is recorded, the post-claim
     * check below releases it instead. The local claim is kept, so a restart
     * with the credential set resumes it. */
    if (!demo) {
      const recorded = prior?.mission_id === resumeMissionId ? prior?.executor : undefined;
      const hostedResume = recorded ? hostedExecutorRefusal({ executor: recorded }) : null;
      if (hostedResume) {
        return {
          ...hostedResume,
          error: `this hosted worker has no executor credential for ${recorded} — set ANTHROPIC_API_KEY or `
            + "CLAUDE_CODE_OAUTH_TOKEN in its environment; the mission it held was not re-claimed",
          blocked: {
            ...hostedResume.blocked,
            do: "Set ANTHROPIC_API_KEY (or Bedrock/Vertex credentials) on the host — a CLAUDE_CODE_OAUTH_TOKEN counts only with MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1 — and restart the worker — it resumes the mission it held.",
          },
          mission_id: resumeMissionId,
        };
      }
    }
    claimed = await cloudClaim({
      missionId: resumeMissionId,
      repo: repoId,
      machineId,
      machineLabel,
      tools,
      claimToken: storedToken || undefined,
    });
  } else {
    const pending = await cloudPending({ repo: repoId, machineId, machineLabel, tools });
    if (!pending.ok) {
      return {
        ok: false,
        phase: "pending",
        error: pending.error || "pending failed",
        status: pending.status,
        // Hosted: a confirmed token refusal stops the worker (exit 78).
        ...(pending.exit ? { exit: pending.exit, reason: pending.reason } : {}),
      };
    }
    if (!pending.count) {
      /* AN EMPTY QUEUE AND A WRONG REPOSITORY LOOK IDENTICAL FROM HERE — BUT
       * NEITHER ONE IS A FAILURE OF THIS WORKER.
       *
       * The server has always answered `repo_mismatched_count` /
       * `repo_mismatched` beside `count` (report/index.ts) — queued missions
       * this machine can see and can never claim, because they are registered
       * to a different repository. Originally this caller dropped both
       * fields, so a watch pointed at the wrong tree returned
       * `{ok: true, empty: true}` every fifteen seconds, forever: a success
       * with zero work, indefinitely, and nothing on any screen to
       * distinguish it from a quiet Tuesday.
       *
       * The fix that followed swung the other way and made it `ok: false`.
       * MEASURED LIVE 2026-09-03: a worker correctly scoped to its own repo,
       * with nothing of its own queued, sat behind another repository's
       * backlog and reported a "failed cycle" every 15s forever — `morning
       * doctor` read 601 consecutive failures off a worker that had done
       * everything asked of it. Another repository's queue is not this
       * worker's failure; it is information about the fleet, not a verdict on
       * this cycle. Three states, kept apart on purpose:
       *
       *   (a) nothing queued anywhere for this worker to see            → ok,
       *       phase "idle" (below, the `count===0 && mismatched===0` return).
       *   (b) nothing queued for THIS repo, but other repos have work    → ok,
       *       phase "idle_other_repos" — still a successful cycle. Reported
       *       ONCE per distinct set of other repos (see
       *       `repoMismatchNoticeSeen`), not on every cycle: the fact does
       *       not change between polls, so repeating it is not more
       *       information, only more scrollback.
       *   (c) this worker tried its own work and could not               →
       *       `ok: false` — unchanged, see `pending.ok` above and the claim
       *       failures below.
       *
       * Only (c) may increment `consecutiveErrors`, set the heartbeat's
       * `ok: false`, or turn `morning doctor` amber — see `watchLoop`'s
       * `consecutiveErrors = result.ok || result.empty ? 0 : …` and
       * `workerChecks`' heartbeat check, which both read straight off `ok`.
       */
      const mismatched = Number(pending.repo_mismatched_count) || 0;
      const { recordWatchNote, clearWatchNote, clearWatchFailure } = await import("./companion.js");
      const noticeKey = repoLockKey(repo);
      /* (d) THIS repo's missions that this worker cannot claim — pinned to
       * another worker's environment, or needing a `cli://` tool this machine
       * did not declare. The server used to fold them into neither count, so
       * this branch saw `count: 0, repo_mismatched_count: 0` — an empty queue —
       * and said nothing while the mission waited on this repo (found
       * 2026-10-01; sessiontwin supabase/test/a-mission-this-worker-cannot-
       * claim-is-named-to-it.test.mjs). Informational like (b): ok, and
       * announced once per distinct set, but it outranks (b) — it is about
       * this worker's own repository. An older server sends no field, and
       * this reads exactly as before. */
      const unclaimable = Number(pending.unclaimable_here_count) || 0;
      if (unclaimable > 0) {
        const rows = Array.isArray(pending.unclaimable_here) ? pending.unclaimable_here : [];
        const reasons = [...new Set(rows.map((r) => String(r?.reason || "").trim()).filter(Boolean))];
        /* §38: the server sends at most five examples. If it gave no reason,
         * say that it gave none — never guess the tool or the machine. */
        const why = reasons.length ? reasons.join("; ") : "the server did not name the reason";
        const info = {
          phase: "idle_unclaimable_here",
          error: `nothing this worker can claim on ${repoId} — ${unclaimable} mission(s) for this `
            + `repo wait on a different worker: ${why}`,
          note: {
            missing: "a worker that can claim this repo's queued mission",
            why: `${unclaimable} mission(s) registered to ${repoId} cannot be claimed here: ${why}`,
            do: "Install the named tool on this machine and restart the watch, or run a watch on the "
              + "machine the mission is assigned to — or reassign the mission.",
          },
          unclaimable_here: {
            machine_repo: repoId,
            count: unclaimable,
            reasons,
            mission_ids: rows.map((r) => String(r?.mission_id || "")).filter(Boolean),
          },
        };
        clearWatchFailure(repo, "repo_mismatch");
        recordWatchNote(repo, info);
        const signature = rows.map((r) => `${r?.mission_id}:${r?.reason}`).sort().join("|")
          || `count:${unclaimable}`;
        const changed = unclaimableNoticeSeen.get(noticeKey) !== signature;
        if (changed) {
          unclaimableNoticeSeen.set(noticeKey, signature);
          console.error(`  … idle: ${info.error} — informational, not a failure`);
        }
        return { ok: true, empty: true, matched: 0, informational: changed, ...info };
      }
      unclaimableNoticeSeen.delete(noticeKey);
      clearWatchNote(repo, "idle_unclaimable_here");
      if (mismatched > 0) {
        const rows = Array.isArray(pending.repo_mismatched) ? pending.repo_mismatched : [];
        const registered = [...new Set(
          rows.map((r) => String(r?.mission_repo || "").trim()).filter(Boolean),
        )];
        /* §38: the server sends at most five examples. If it named none, say
         * that it named none — never guess the repository on the other side. */
        const named = registered.length
          ? registered.join(", ")
          : "a repository the server did not name";
        const info = {
          phase: "idle_other_repos",
          error: `nothing to claim on ${repoId} — ${mismatched} queued mission(s) are `
            + `registered to ${named} instead; this cycle is idle, not failed`,
          note: {
            missing: "no work for this worker; other repos have their own queue",
            why: `${mismatched} queued mission(s) name ${named}; this machine polls as ${repoId}`,
            do: registered.length
              ? `Run a separate watch on ${registered[0]} `
                + `(morning watch --repo <path to ${registered[0]}>) if that repo also `
                + "needs a worker, or ignore this if it does not."
              : "Nothing to do here — the server did not name the other repository.",
          },
          repo_mismatch: {
            machine_repo: repoId,
            registered_repos: registered,
            count: mismatched,
            mission_ids: rows.map((r) => String(r?.mission_id || "")).filter(Boolean),
          },
        };
        // A prior release's `ok: false` repo_mismatch record must not keep
        // reading as a failure once this cycle proves it is not one.
        clearWatchFailure(repo, "repo_mismatch");
        recordWatchNote(repo, info);
        /* Announce the SET of other repos, not the count — a mission count
         * that wobbles between polls while the same repos stay queued is not
         * new information, and re-printing it would be exactly the noise
         * this fix removes. A newly-appearing or disappearing repo in the
         * set is. */
        const signature = registered.slice().sort().join(" ");
        const changed = repoMismatchNoticeSeen.get(noticeKey) !== signature;
        if (changed) {
          repoMismatchNoticeSeen.set(noticeKey, signature);
          console.error(
            `  … idle: nothing to claim on ${repoId} — ${mismatched} queued mission(s) `
            + `registered to ${named} — informational, not a failure`,
          );
        }
        return { ok: true, empty: true, matched: 0, informational: changed, ...info };
      }
      // Truly quiet everywhere: forget any prior "other repos" notice so a
      // mismatch that reappears later (even with the same repos) is treated
      // as news again, and withdraw both the legacy failure record and the
      // note — neither is still true.
      repoMismatchNoticeSeen.delete(noticeKey);
      clearWatchFailure(repo, "repo_mismatch");
      clearWatchNote(repo, "idle_other_repos");
      return { ok: true, empty: true };
    }
    const lic = licenseBlocked();
    if (lic) return lic;
    /* Gate the declared mission tool before claiming — never invent Claude.
     *
     * PER MISSION, NOT THE HEAD ALONE. The plane lists newest first and passes
     * any executor that is not a cli:// (e.g. a /formation `agent://secretary`
     * hire), so the head of this repo's queue can be a row no Mac can run.
     * Gating only `missions[0]` returned "doctor" every cycle and never claimed
     * the older runnable missions behind it. Each mission is still refused
     * exactly as before; the cycle fails only when NONE is runnable here, and
     * then it names the head's refusal, as it always did. */
    const refusals = [];
    let next = null;
    const probes = new Map();
    for (const candidate of pending.missions) {
      /* Hosted, not --demo: a cli://claude-code mission needs ANTHROPIC_API_KEY
       * or CLAUDE_CODE_OAUTH_TOKEN in the environment, asked BEFORE claim. */
      const refusal = demo
        ? null
        : (hostedExecutorRefusal(candidate)
          || executorRefusal(candidate)
          || await executorStartRefusal(candidate, probes));
      if (!refusal) {
        next = candidate;
        break;
      }
      refusals.push({ mission_id: String(candidate?.mission_id || ""), refusal });
    }
    const { recordWatchFailure: recordRefusal, clearWatchFailure: clearRefusal } = await import("./companion.js");
    if (!next) {
      const head = refusals[0]?.refusal;
      /* Said where the founder reads it (/health, `morning watch status`), not
       * only in a log nobody opens: this worker is online and will claim
       * nothing until the named executor can start. */
      if (head?.phase === "executor") recordRefusal(repo, head);
      return head || {
        ok: false,
        phase: "pending",
        error: "server listed queued work but returned no mission rows",
      };
    }
    // An executor that starts now withdraws the earlier "cannot start" record.
    clearRefusal(repo, "executor");
    if (refusals.length) {
      console.error(
        `  … skipped ${refusals.length} queued mission(s) this machine cannot run `
        + `(${refusals.map((r) => `${r.mission_id}: ${r.refusal.error}`).join("; ")}) `
        + `— claiming ${next.mission_id}`,
      );
    }
    claimed = await cloudClaim({
      missionId: next.mission_id,
      repo: repoId,
      machineId,
      machineLabel,
      tools,
      claimToken: storedToken && prior?.mission_id === next.mission_id ? storedToken : undefined,
    });
  }

  // Resuming a stored claim the cloud will never honour again: unwedge locally
  // instead of returning here forever. Transient failures keep the claim.
  const resumingStoredClaim = Boolean(
    resumeMissionId && prior?.claimed && prior?.mission_id === resumeMissionId,
  );
  if (!claimed.ok && resumingStoredClaim && isDefinitiveClaimLoss(claimed)) {
    const closedStatus = terminalCloudStatus(claimed);
    const reason = closedStatus
      ? `cloud mission already ${closedStatus} — abandoning stale local claim`
      : `lost claim on resume: ${claimed.error || "cloud refused this claim_token"}`;
    abandonLocalClaim(repo, reason, { closedStatus });
    console.error(`  ☁ ${reason}`);
    return {
      ok: false,
      phase: "claim",
      error: reason,
      status: claimed.status,
      mission_id: resumeMissionId,
      recovered: true,
      retry: false,
      cloud_status: closedStatus,
    };
  }

  /* THE SERVER SAYS WE DID NOT DECLARE OURSELVES — AND THAT IS NOT A BLIP.
   *
   * `fleet_worker_required` (409) means a fleet was named by id and the request
   * carried no `fleet: true`. `cloudClaim` sends that field unconditionally in
   * this build, so reaching here means the declaration did not survive the wire
   * — an old `morning` on the PATH, or something rewriting the body. Either way
   * the next poll will send the identical request and get the identical 409, so
   * retrying is not recovery, it is the same refusal at fifteen-second
   * intervals. Named, not retried, and the server's own `blocked` carried
   * through: it already names the fix. */
  if (!claimed.ok && claimed.data?.reason === "fleet_worker_required") {
    return {
      ok: false,
      phase: "claim",
      error: claimed.error || "this worker did not declare fleet support",
      status: claimed.status,
      reason: "fleet_worker_required",
      mission_id: claimed.data?.mission_id || null,
      retry: false,
      blocked: claimed.data?.blocked || {
        missing: "a fleet-capable worker",
        why: "The cloud refused this claim because the request carried no fleet declaration.",
        do: "Upgrade the linked machine's morning/stwin, or run the fleet here with `stwin fleet`.",
      },
    };
  }

  if (!claimed.ok) {
    return {
      ok: false,
      phase: "claim",
      error: claimed.error || "claim failed",
      status: claimed.status,
      ...(claimed.exit ? { exit: claimed.exit, reason: claimed.reason } : {}),
      blocked: claimed.data?.blocked || {
        missing: "claimable mission",
        why: claimed.error || "claim failed",
        do: "Ensure /os Start queued a mission for this workspace/repo.",
      },
    };
  }
  if (claimed.empty) return { ok: true, empty: true };

  const goal = claimed.goal;
  if (!goal || !claimed.claim_token) {
    return { ok: false, phase: "claim", error: "claimed mission missing goal or claim_token" };
  }

  // Persist immediately so crash mid-run can reclaim / release with the real token.
  persistClaimLocally(repo, claimed, goal);

  // Confirm we still hold the lease before starting the participant (soft-CAS client half).
  const confirm = await cloudClaim({
    missionId: claimed.mission_id,
    repo: repoId,
    machineId,
    machineLabel,
    tools,
    claimToken: claimed.claim_token,
  });
  if (!confirm?.ok || !(confirm.already_claimed || confirm.claim_token === claimed.claim_token)) {
    const definitiveLoss = confirm?.status === 409 || confirm?.status === 403
      || /already claimed|lost claim|not claimable/i.test(String(confirm?.error || ""));
    if (definitiveLoss) {
      clearLocalClaim(repo, "lost claim race before run");
      await releaseClaim(repo, claimed, "lost claim race before run").catch(() => {});
    }
    // Transient confirm failure: keep local claim + token for retry — do NOT release
    // a still-valid cloud lease (that was the bug: network blip → release → lost work).
    return {
      ok: false,
      phase: "claim",
      error: confirm?.error || "lost claim race before run — another machine may hold the lease",
      mission_id: claimed.mission_id,
      status: confirm?.status,
      retry: !definitiveLoss,
    };
  }

  const missionExecutor = String(claimed.executor || "").trim();
  if (!missionExecutor) {
    await releaseClaim(repo, claimed, "mission missing executor");
    return {
      ok: false,
      phase: "doctor",
      error: "claimed mission has no executor — refuse silent Claude fallback",
      mission_id: claimed.mission_id,
    };
  }

  // Demo must never close a real Claude/Codex mission with the script participant.
  if (demo) {
    const exec = String(missionExecutor);
    if (exec !== "cli://script" && !exec.endsWith("://script") && !/\/script$/i.test(exec)) {
      await releaseClaim(repo, claimed, "demo refuses non-script executor");
      return {
        ok: false,
        phase: "demo",
        error: `morning watch --demo cannot claim ${exec} — use a real worker (omit --demo)`,
        mission_id: claimed.mission_id,
      };
    }
  }

  if (!demo) {
    // Do not burn/block on local free quota for linked OS claims (see licenseBlocked).
    if (!isLinked()) {
      const gate = recordRun();
      if (!gate.ok) {
        await releaseClaim(repo, claimed, `license: ${gate.error}`);
        return {
          ok: false,
          phase: "license",
          error: gate.error,
          mission_id: claimed.mission_id,
          blocked: {
            missing: "morning free/pro capacity",
            why: gate.error,
            do: "morning upgrade / morning activate",
          },
        };
      }
    }
  }

  if (!demo) {
    /* HOSTED: the same rule as before the claim, for a claim whose executor
     * was not known in advance (a resume with no recorded executor). Handed
     * straight back. Mac mode: hostedExecutorRefusal is null. */
    const hostedExec = hostedExecutorRefusal({ executor: missionExecutor });
    if (hostedExec) {
      await releaseClaim(repo, claimed, "hosted worker has no executor credential");
      return {
        ...hostedExec,
        error: `this hosted worker has no executor credential for ${missionExecutor} — set ANTHROPIC_API_KEY or `
          + "CLAUDE_CODE_OAUTH_TOKEN in its environment; the claim was released",
        blocked: {
          ...hostedExec.blocked,
          do: "Set ANTHROPIC_API_KEY (or Bedrock/Vertex credentials) on the host — a CLAUDE_CODE_OAUTH_TOKEN counts only with MORNING_HOSTED_ALLOW_SUBSCRIPTION_TOKEN=1 — and restart the worker — the claim was handed back.",
        },
        mission_id: claimed.mission_id,
      };
    }
  }

  if (!demo) {
    const ready = executorOnPath(missionExecutor);
    if (!ready.ok) {
      await releaseClaim(repo, claimed, `tool not ready: ${ready.detail}`);
      return {
        ok: false,
        phase: "doctor",
        error: `${ready.label} not ready for ${missionExecutor}`,
        mission_id: claimed.mission_id,
        blocked: {
          missing: ready.label,
          why: ready.detail,
          do: `Install/login ${failoverSlug(missionExecutor)} (customer BYOK).`,
        },
      };
    }
  }

  console.log(`\n◆ Claimed ${claimed.mission_id} — ${goal}\n`);
  console.log(`  tool ${missionExecutor}${claimed.environment_id ? ` · environment ${claimed.environment_id}` : ""}`);

  /* THE PLANE'S OWN RECORD OF THIS GRANT, read instead of dropped.
   *
   * The claim response says whether the plane's claim-time writes (the
   * SkillsGranted step, the skill_carries rows) landed: `recorded`. A carriage
   * row that did not land turns this worker's own carriage report into a
   * refusal with no visible cause, so a failure is printed here and noted on
   * the mission's timeline, in the plane's words (lib/claim-record.js). Never
   * throws, never refuses the mission: it is the plane's bookkeeping, and the
   * work is still ours to do. */
  const claimRecord = await surfaceClaimRecord({ claimed, pushSteps: cloudSteps });
  if (!demo && !isPaid()) {
    /* recordRun already counted */
  }

  /* A BLOCKING QUESTION THAT ONLY THIS TERMINAL CAN SEE IS A STOPPED COMPANY.
   *
   * While the participant works it can queue decisions — a real question, with
   * a declared default and a deadline (stwin/src/decisions.js). Those live in
   * `.stwin/events.jsonl` and nowhere else, so the founder could only answer
   * them from this keyboard; anywhere else, the deadline answered for them. The
   * bridge mirrors each OPEN one into the approvals surface the user already reads
   * ("Needs You"), and relays an answer back through the real `stwin decide`.
   *
   * It never decides, and it fails soft: a cloud outage costs a log line, not
   * the mission. `stop()` runs no final cycle — once the runtime has exited,
   * every still-open decision has already been settled by its own default, and
   * asking them then would be asking for a decision the user no longer has. */
  const decisionBridge = startDecisionBridge({ repo, missionId: claimed.mission_id });

  /* A FLEET IS NOT A MISSION WITH MORE TEXT IN IT.
   *
   * `stwin fleet` runs N streams in N git worktrees on N branches and merges the
   * verified ones onto `fleet/<id>/integration`; `runMission` runs one
   * participant on this working tree. Until tonight every claimed mission went
   * to the second one, whatever the first said it was (`grep -c fleet` on this
   * file: 0), so a fleet enqueued in Mission Control was executed as a single
   * stream and closed as one.
   *
   * The branch is here, inside the bridge's try/finally, and not earlier: a
   * fleet's streams queue the same blocking decisions a single mission does,
   * into the same `.stwin/events.jsonl`, and a fleet whose questions only this
   * terminal can see is the stopped company §7 describes — N times over. The
   * refusals that must happen BEFORE anything launches (no streams on the claim,
   * a done_when this machine did not author, a participant that cannot read the
   * repo) live inside `runClaimedFleet` and return the `blocked` shape below. */
  const isFleet = claimIsFleet(claimed);
  /* Third arm (Stage 3, 2026-08-29): a scan never enters runMission — there is
   * no participant, no model, no brief. scan-claim.js owns the whole claim and
   * returns the same {ok, phase, error, mission_id} contract. */
  const isScan = claimIsScan(claimed);

  let out;
  try {
    out = isScan
      ? await runClaimedScan({ repo, claimed })
      : isFleet
      ? await runClaimedFleet({
        repo,
        claimed,
        demo,
        executorUri: missionExecutor,
        failover: demo ? "script" : failoverSlug(missionExecutor),
        // The lease heartbeat renews as this machine, as runMission's does.
        machineId,
        tools,
        // The watch's SIGTERM/SIGINT stop, as runMission gets it below.
        signal,
      })
      : await runMission({
        repo,
        goal,
        /* A TYPED BAR ARRIVES AS ITS OWN FIELD (2026-09-17). The cloud learnt
         * to carry parameters — `{"verifier":"path-exists","path":"src/login.jsx"}`
         * in `missions.done_when_typed` — so a founder can state a bar about
         * THIS work instead of naming a whole suite. `done_when` still carries
         * the verifier name beside it for every reader that expects one, so
         * preferring the typed object here loses nothing: when it is absent
         * this is exactly the old line.
         *
         * It is not trusted because it came from our own plane.
         * `resolveClaimedDoneWhen` validates it again below (the object and
         * its JSON text are both accepted), and `typed-verifier.js` validates
         * it a third time in the checkout, because between those points it
         * sits in a column and then in a file. */
        doneWhen: claimed.done_when_typed || claimed.done_when || null,
        // G-4. `claimed.done_when` is a string the cloud account chose, and it
        // used to reach `spawnSync(…, {shell: true})` on this machine unexamined.
        // Saying so here is what makes runMission resolve it through the local
        // verifier vocabulary instead of executing it.
        provenance: "remote",
        demo,
        cloud: true,
        claimedMissionId: claimed.mission_id,
        claimToken: claimed.claim_token,
        agentId: claimed.agent_id || null,
        // The identity behind that id, as the claim now returns it.
        employee: claimed.employee || null,
        /* WHAT THE COMPANY KNOWS, beside who the worker is. Compiled on the
         * cloud from the Twin and handed over WITH the lease, so the worker
         * finds it when it opens the repository rather than deducing it.
         * `contextPackStatus` travels even when the pack does not: an absent
         * pack because the migration is unpushed and an absent pack because it
         * blew its budget are different problems with different fixes. */
        contextPack: claimed.context_pack || null,
        contextPackDigest: claimed.context_pack_digest || null,
        contextPackStatus: claimed.context_pack_status || null,
        // Beside the pack, never in it: the pack carries nothing a model wrote.
        assertedLearnings: Array.isArray(claimed.asserted_learnings) ? claimed.asserted_learnings : null,
        // Why they are absent, when they are: no_repo | not_deployed | load_failed.
        assertedLearningsStatus: claimed.asserted_learnings_status || null,
        executorUri: missionExecutor,
        machineId,
        tools,
        signal,
        /* THEIR OPT-IN TO A DRAFT PULL REQUEST AFTER A PASS (2026-10-07). The
         * founder ticks it in Employee Chat, the plane stores it on the
         * mission (`missions.draft_pr`) and the claim carries it. Until today
         * this call named its fields and this was not one of them, so a cloud
         * mission could never ask for what `morning run --draft-pr` does.
         * Only the boolean `true` is a yes — see `draftPrFromClaim`. */
        draftPr: draftPrFromClaim(claimed),
      });
  } catch (e) {
    await releaseClaim(repo, claimed, `run crashed: ${e.message || e}`);
    return {
      ok: false,
      phase: "run",
      error: e.message || String(e),
      mission_id: claimed.mission_id,
    };
  } finally {
    // Every exit from the run — completed, failed, crashed, aborted — stops the
    // bridge. `finally` and not a line after the try, because the catch above
    // returns and a leaked interval would keep asking about a mission that
    // ended.
    const bridged = await decisionBridge.stop();
    if (bridged.mirrored || bridged.applied || bridged.refused || bridged.failed) {
      console.error(`  ⏸ decisions: ${bridged.mirrored} asked · ${bridged.applied} answered by the founder`
        + ` · ${bridged.refused} refused · ${bridged.failed} failed`);
    }
  }

  // Lease was reassigned while we worked: the mission belongs to someone else.
  // Do NOT release (our token holds nothing — release would 403 and set
  // release_pending) and do NOT keep the claim. Drop it and take new work.
  if (out.lease_lost) {
    // WHEN the lease was lost is runMission's to say ("before launch", "mid-run",
    // "after the run"); a hard-coded "mid-run" here recorded a claim lost before
    // any participant launched as lost in the middle of a run. "mid-run" stays
    // the fallback for a producer that does not say.
    const lostWhen = out.lease_lost_when || "mid-run";
    abandonLocalClaim(repo, `lease lost ${lostWhen}: ${out.error || "cloud reassigned this mission"}`);
    return {
      ok: false,
      phase: "lease-lost",
      error: out.error || `claim lease lost ${lostWhen}`,
      mission_id: claimed.mission_id,
      recovered: true,
      retry: false,
    };
  }

  // Init/hooks failure after claim — release so another machine (or retry) can pick up.
  // `done-when` joins them: a mission whose definition of done this machine
  // refuses to execute has not been attempted, so the lease must go back rather
  // than be held by a worker that will never run it.
  /* `fleet` and `participant-isolation` join them for the same reason. Both are
   * refusals raised BEFORE a stream launched — a claim marked fleet that carries
   * no streams, and a participant on this machine that cannot read the worktree
   * — so the work has not been attempted and the lease belongs to the queue, not
   * to a worker that has already decided it will not do it. */
  if (!out.ok && out.close_as_failed && claimed?.mission_id && claimed?.claim_token) {
    const closed = await closeFailedClaim({
      missionId: claimed.mission_id,
      claimToken: claimed.claim_token,
      summary: `Not started — ${out.blocked?.missing || "no bar"}: ${out.blocked?.why || out.error || ""}. ${out.blocked?.do || ""}`.slice(0, 900),
    });
    if (!closed?.ok) await releaseClaim(repo, claimed, `done-when failed: ${out.error || "unknown"}`);
    return {
      ok: false,
      phase: out.phase,
      error: out.error,
      blocked: out.blocked,
      mission_id: claimed.mission_id,
      retry: false,
      closed: Boolean(closed?.ok),
    };
  }
  if (!out.ok && (out.phase === "init" || out.phase === "hooks" || out.phase === "start"
                  || out.phase === "doctor" || out.phase === "done-when"
                  || out.phase === "fleet" || out.phase === "participant-isolation")) {
    await releaseClaim(repo, claimed, `${out.phase} failed: ${out.error || "unknown"}`);
  }
  // A refusal the operator cannot act on is a dead end. `blocked` is the shape
  // every other pre-flight gate in this file already returns, so `morning watch`
  // surfaces it through the path that already exists.
  // A refusal the operator cannot act on is a dead end (rule 7). `start` joins
  // `done-when` here: "this repo already holds a different mission" is a refusal
  // only a human can clear, and the lease has just gone back to the queue, so the
  // Founder must be told which repo is occupied rather than watch the mission
  // cycle between Ready and Working forever.
  // `fleet` and `participant-isolation` are the same kind of refusal: only a
  // human can clear them, and the user can only clear them if the user is told which one
  // it was. The isolation refusal in particular replaces N identical stream
  // deaths and an unexplained 0/N, so losing it here would cost the whole point.
  if (!out.ok && (out.phase === "done-when" || out.phase === "start"
                  || out.phase === "fleet" || out.phase === "participant-isolation")
      && out.blocked) {
    return {
      ok: false,
      phase: out.phase,
      error: out.error,
      blocked: out.blocked,
      mission_id: claimed.mission_id,
      retry: false,
    };
  }
  if (out.aborted || signal?.aborted) {
    await releaseClaim(repo, claimed, "watch aborted (SIGINT/SIGTERM)");
    return {
      ok: false,
      phase: "abort",
      error: "watch aborted during mission",
      mission_id: claimed.mission_id,
      aborted: true,
    };
  }

  const flush = await flushPendingCloud(repo);
  return {
    ok: out.ok,
    phase: out.phase,
    error: out.error,
    exit: out.exit,
    mission_id: claimed.mission_id,
    report: out.report,
    cloud: flush,
    ...(claimRecord.reported ? { claim_record: claimRecord } : {}),
    out,
  };
}

/**
 * Poll until stopped. intervalMs default 15s.
 * Survives transient claim/network failures so the company worker stays online.
 */
export async function watchLoop({
  repo,
  demo = false,
  cloud = true,
  intervalMs = 15_000,
  once = false,
  onEmpty = null,
  onResult = null,
  signal = null,
  /* Injected so the sleep/wake path can be driven in a test without a test
   * that literally sleeps. `now` is the wall clock the suspension detector
   * reads; `sleepFn` is the timer it measures. Nothing else about the loop
   * changes shape for tests. */
  now = () => Date.now(),
  sleepFn = sleep,
  suspensionMs = suspensionThresholdMs(intervalMs),
  rotateLog = rotateWatchLog,
  /* Injected for the same reason `rotateLog` is: the only way to prove the
   * management tick is CONNECTED to the loop is to drive the real loop and
   * count. Note that it is never passed `intervalMs` — the tick's cadence comes
   * from the server's staleness budget, and a loop that handed it a poll
   * interval would be the exact derivation this repository refuses. */
  managementTick = driveManagementTick,
  /* Injected for the same reason `managementTick` is: the only way to prove a
   * decision's declared default is actually reached once nothing is running
   * it is to drive the real loop and count. See `sweepExpiredDecisions` in
   * lib/decision-bridge.js for the gap this closes, and the call site below
   * (beside `managementTick`, unconditional every cycle) for why it is not
   * gated on `result.empty` — the repository this was measured against sits
   * at `phase: "start"`, not idle. Deliberately not gated on any cadence of
   * its own: `stwin sweep` recomputes the due set from the ledger on every
   * call and writes nothing when nothing is due, so one call per poll cycle
   * is the interval this loop already uses — inventing a second one would be
   * exactly the derivation `managementTick` refuses. */
  sweepDecisions = sweepExpiredDecisions,
  /* Injected for the same reason: proving the planner is CONNECTED to the loop
   * means driving the real loop. Idle cycles only — see lib/plan-tick.js. */
  planObjectives = planTick,
  /* Injected for the same reason: the Sales employee's drafting is proven
   * CONNECTED by driving the real loop. Idle cycles only, right after the
   * planner; it proposes drafts and sends nothing (lib/sales-draft-tick.js). */
  draftSales = salesDraftTick,
  /* Injected like the rest: the idle close of questions the sweep settled. */
  settleClosed = settleAllClosedForRepo,
  /* OPT-IN, default OFF (`--stay-awake` / MORNING_STAY_AWAKE=1). While this
   * worker is on shift it asks macOS not to IDLE-sleep — it does not defeat a
   * closed lid, and lib/stay-awake.js says so on the console. Injected for the
   * same reason `managementTick` is: a test must be able to prove the wiring
   * without spawning a real caffeinate. Defaulted BELOW rather than here, so
   * the decision is read after `applyMorningServiceEnv`. */
  stayAwake = null,
} = {}) {
  /* BEFORE THE GATES, not after them — and this is the case that matters most.
   *
   * The per-cycle rotation below only runs for a worker that reaches its loop.
   * A worker that cannot (`KeepAlive` restarting it every ThrottleInterval
   * because it is not linked, or because another process holds the repo lock)
   * still writes a line through launchd on every restart, forever, and would be
   * the one worker whose log nothing ever bounds. That is the same failure this
   * section exists to prevent, reached by the worker that is already broken. */
  if (repo) rotateLog(repo);
  const serviceEnv = applyMorningServiceEnv();
  if (serviceEnv.ignored?.includes(HOSTED_TOKEN_ENV)) {
    // Computed in applyMorningServiceEnv and, until this line, never said: a
    // worker whose bearer sits only in that file is refused below for "no
    // plane credential" while the operator can see it in the file
    // (hand-port of morning 9b3a1ca). The key and the path, never the value.
    console.error(`  ! ${serviceEnv.path} sets ${HOSTED_TOKEN_ENV} — ignored: the hosted bearer is read from the `
      + "host's environment only, never from a file in MORNING_HOME (every mission's agent could read it there). "
      + `Pass it with \`-e ${HOSTED_TOKEN_ENV}\` and remove it from the file.`);
  }
  /* AFTER the service env is filled in, never before: launchd inherits no
   * shell profile, so `~/.morning/sessiontwin-service.env` is how an installed
   * worker is opted in — the same door every other MORNING_* key uses. */
  stayAwake ||= createStayAwake({ enabled: stayAwakeRequested() });

  /* A DELIBERATE STOP IS NOT A REFUSAL — AND IT STILL HANDS BACK WHAT IT HOLDS.
   *
   * The signal used to be read only inside the loop, below both gates, so on a
   * machine that is not linked Ctrl+C returned `{ok:false, phase:"link",
   * error:"not linked — run: morning link …"}`. The operator pressed the key
   * that means stop and was told their installation is broken.
   * `test/a-watch-that-cannot-start-says-so.test.js` has asserted the right
   * thing about that all along and was red on every unlinked machine, which is
   * every CI runner.
   *
   * It is asked before `isLinked()` because a precondition answers "could this
   * worker start?" while the signal answers "was it asked to?", and the second
   * makes the first moot. It is asked AFTER nothing, and BEFORE nothing, that
   * can strand a lease — which is the correction to the first version of this
   * fix, and the reason this comment is long.
   *
   * THE FIRST VERSION RETURNED A BARE CLEAN STOP HERE AND IT WAS WRONG. Two
   * rows in `a-suspended-worker-must-not-resume-a-lease-it-cannot-prove` went
   * red on it and they were right to: a SIGTERM delivered to a worker that is
   * idle-but-holding must hand the claim back on the way out, or launchd's
   * restart leaves a lease stranded on this machine until its TTL expires.
   * Walking out past the claim is exactly the gap that suite was written for.
   *
   * So the stop takes the lock first, releases through the same `stopHolding`
   * every other exit uses, and drops the lock. THE LOCK IS THE PART THAT
   * MATTERS: a claim may only be released by the process that owns this
   * repository, and if another `morning watch` holds it, that worker's mission
   * is not ours to end — we stop, quietly, and touch nothing. That is why this
   * is not simply `await stopHolding(repo, 0)`. */
  if (signal?.aborted) {
    const stopLock = acquireWatchLock(repo);
    if (!stopLock.ok) return { ok: true, stopped: true, cycles: 0, started: false };
    try {
      return await stopHolding(repo, 0);
    } finally {
      releaseWatchLock(repo);
    }
  }

  if (!isLinked(process.env, now())) {
    const refusal = unlinkedRefusal(now());
    if (repo && refusal.credential) {
      // launchd restarts a worker that returns here; each restart must leave
      // the reason where /health reads it, not only in a log line.
      const { recordWatchFailure } = await import("./companion.js");
      recordWatchFailure(repo, refusal);
    }
    const { ok, phase, error, credential } = refusal;
    return {
      ok,
      phase,
      error,
      ...(credential ? { credential } : {}),
      // Hosted refusals carry their exit code (2, or 78 for a latched token).
      ...(refusal.exit ? { exit: refusal.exit } : {}),
    };
  }

  const lock = acquireWatchLock(repo);
  if (!lock.ok) {
    return { ok: false, phase: "lock", error: lock.error };
  }

  const writeHeartbeat = (extra = {}) => writeWatchHeartbeat(repo, extra);

  /* The hold is released on every exit from the loop — clean stop, abort,
   * crash, `once` — because it lives in the same `finally` as the repo lock. */
  const cleanup = () => {
    releaseWatchLock(repo);
    stayAwake.release("watch stopped");
  };
  try {
    stayAwake.hold("morning watch is on shift");
    let cycles = 0;
    let consecutiveErrors = 0;
    /* Say a management finding once, not four times a minute for a week. */
    let lastManagementLine = null;
    let lastSalesLine = null;
    /* Say the credential's horizon once per remaining day, not every cycle. */
    let lastCredentialWarning = null;

    // We hold the repo lock, so no live process is working this repo. Anything
    // still claimed here was left by a worker that is gone.
    const reconciled = await reconcileStaleClaim(repo, { nowMs: now() });
    if (reconciled.released) {
      console.error(`  ☁ ${reconciled.reason} — released ${reconciled.mission_id} back to the queue`);
    }

    writeHeartbeat({ phase: "start", reconciled: reconciled.released ? reconciled.mission_id : null });

    /* THE LID CLOSED. A sleeping laptop does not kill this process — the kernel
     * freezes it, and it resumes hours later mid-loop believing no time passed.
     *
     * What counts as evidence of that matters. The obvious measure — wall time
     * between the starts of two cycles — cannot tell a suspended machine from a
     * mission that legitimately took twenty minutes, and a worker that reports
     * "suspended 20m" because it was busy working is reporting something that
     * did not happen. The measure used here is TIMER OVERRUN: we asked to be
     * woken in `delay` ms and were woken in `delay + overrun`. A timer that
     * misses its deadline by an hour is the machine being frozen, and nothing
     * else. `sleptMs` is carried into the next cycle's heartbeat so the founder
     * sees it in `morning watch status` and in `doctor`.
     *
     * A suspension long enough to outlive the lease is handled below, not here:
     * see `reconcileStaleClaim`. */
    let sleptMs = 0;
    for (;;) {
      if (signal?.aborted) return await stopHolding(repo, cycles);
      cycles += 1;

      /* WOKE UP HOLDING SOMETHING. If we were frozen past the lease TTL, the
       * claim we are carrying is one the cloud has already expired — resuming
       * it would manufacture exactly the lease-outlived-its-holder state the
       * run-state derivation exists to catch. §38: we cannot prove it is still
       * ours, so we hand it back and take work again from the queue.
       *
       * A suspension SHORTER than the TTL keeps the claim: the very next
       * `cloudClaim` on this cycle re-confirms it with the cloud, and the cloud
       * is what decides. (A machine suspended *during* `runMission` never
       * reaches here at all — that case is settled by the cloud rejecting the
       * report, which surfaces as `lease_lost` and abandons the local claim.) */
      if (sleptMs) {
        console.error(`  ☾ worker was suspended for ${Math.round(sleptMs / 1000)}s (sleep/wake)`);
        const woke = await reconcileStaleClaim(repo, { nowMs: now() });
        if (woke.released) {
          console.error(`  ☁ ${woke.reason} — released ${woke.mission_id} back to the queue`);
        } else if (woke.mission_id) {
          console.error(`  ☁ still holding ${woke.mission_id} — ${woke.reason}`);
        }
      }
      const lockPulse = refreshWatchLock(repo);
      if (!lockPulse.ok) {
        return { ok: false, phase: "lock", error: lockPulse.error, cycles };
      }
      /* launchd appends to this log forever and rotates nothing. One `stat` per
       * cycle; it does nothing until the cap is passed. A worker that fills a
       * disk over months is a worker that stops, quietly. */
      const rotated = rotateLog(repo);
      if (rotated?.rotated) {
        console.error(`  ▤ log rotated — ${rotated.size} bytes moved to ${rotated.moved_to}`);
      }
      let result;
      try {
        result = await watchOnce({ repo, demo, cloud, signal, nowMs: now() });
        consecutiveErrors = result.ok || result.empty ? 0 : consecutiveErrors + 1;
      } catch (err) {
        consecutiveErrors += 1;
        result = {
          ok: false,
          phase: "crash",
          error: err?.message || String(err),
        };
        console.error(`☁ watch cycle crashed: ${result.error}`);
      }
      /* HOSTED: THE PLANE CONFIRMED IT REFUSES THIS TOKEN — STOP, DO NOT POLL.
       * Asked of hosted.json, not only of this cycle's result, so a refusal
       * confirmed by any call (pending, claim, steps, close) stops the worker
       * with 78. The host's supervisor restarts it; the latch then stops the
       * restart at once until a new token is set. */
      if (hostedMode()) {
        const latched = result?.reason === "hosted_token_refused" ? result : hostedLatchRefusal();
        if (latched?.reason === "hosted_token_refused") return { ...latched, cycles };
      }
      /* The company's thinking, attempted from the machine we control — self
       * gated on its own derived cadence, so this is a journal read on almost
       * every cycle and a network call on almost none. It can never fail a
       * mission cycle: the tick is management, the cycle is the work, and the
       * work does not wait on it. */
      /* A plan for an objective that has none, proposed BEFORE the tick that
       * would otherwise start it as one mission — idle cycles only, because
       * planning holds `claude` and a claimed mission must never wait on it.
       * A proposal only waits in Needs You; the user decides (lib/plan-tick.js). */
      if (result?.empty) {
        try {
          const planned = await planObjectives({ repo, idle: true, nowMs: now() });
          const planLine = planTickLine(planned);
          if (planLine) console.error(planLine);
        } catch (err) {
          console.error(`  ✎ planning crashed: ${err?.message || String(err)} — the loop continues`);
        }
        /* The Sales employee drafts on the same idle cycle, after the planner
         * and in its own try: a drafter that throws costs this line, never
         * the cycle. It submits drafts for them yes in Needs You; nothing here
         * can send an email. The same refusal is logged once, not every minute. */
        try {
          const drafted = await draftSales({ repo, idle: true, demo, nowMs: now() });
          const salesLine = salesDraftTickLine(drafted);
          if (salesLine && salesLine !== lastSalesLine) console.error(salesLine);
          if (drafted?.ran) lastSalesLine = drafted.submitted ? null : salesLine;
        } catch (err) {
          console.error(`  ✉ sales drafting crashed: ${err?.message || String(err)} — the loop continues`);
        }
      }
      let tick = null;
      try {
        tick = await managementTick({ nowMs: now() });
        const line = managementTickLine(tick);
        if (line && line !== lastManagementLine) {
          console.error(line);
          lastManagementLine = line;
        }
      } catch (err) {
        tick = { state: "failed", error: err?.message || String(err) };
      }
      /* THE ONLY PLACE THAT SWEEPS A DECISION WHEN NO MISSION IS RUNNING.
       *
       * `startDecisionBridge` (above, `decision-bridge.js`) only ever ticks
       * beside a CLAIMED mission, and inside that mission `applyDefaults` is
       * already driven by `src/supervise.js`'s own run loop — so this call
       * is a harmless no-op there. The measured gap is every OTHER phase a
       * cycle can land in, and the dominant one in production is NOT
       * "idle": `localLedgerOccupant` (lib/run.js) refuses a new claim,
       * every cycle, for as long as this repo's `.stwin/` ledger already
       * holds a non-terminal mission this worker is not the one running —
       * `phase: "start"`, `result.empty: false`. Measured on sessiontwin,
       * 2026-09-03: nineteen consecutive cycles at exactly that phase, ten
       * `DecisionQueued` events roughly two days past their deadline, and
       * zero `DecisionResolved`. Gating this on `result.empty` would have
       * missed the actual repository this was measured on. So it runs
       * unconditionally, every cycle, the same way `managementTick` above
       * it does: `sweepExpiredDecisions` shells to the real `stwin sweep`,
       * which recomputes the due set from the ledger and writes nothing
       * when nothing is due — there is no cadence to invent here, and one
       * call per poll interval is the interval this loop already uses to
       * decide "is there anything to do". */
      try {
        await sweepDecisions({ repo });
      } catch (err) {
        console.error(`  ⏸ decision sweep crashed: ${err?.message || err} — the loop continues`);
      }
      /* What the sweep just settled locally, closed in Needs You too — a
       * question the Mac decided is not still a question (decision-bridge.js
       * settleAllClosedForRepo). Idle cycles only: a claimed mission's own
       * bridge does this beside it. */
      if (result?.empty) {
        try {
          const settledNow = await settleClosed({ repo });
          if (settledNow?.settled) console.error(`  ⏲ closed ${settledNow.settled} question(s) in Needs You that this Mac had already settled`);
        } catch (err) {
          console.error(`  ⏸ closing settled questions crashed: ${err?.message || err} — the loop continues`);
        }
      }
      /* THE CREDENTIAL'S HORIZON, every cycle, in the heartbeat — and in the log
       * once per change of the remaining whole days, never four times a minute.
       * Read against the loop's own clock, so it is what this worker will do,
       * not what a calendar says. */
      const horizon = cloudCredentialHorizon({ nowMs: now() });
      if (horizon.state === "expiring" || horizon.state === "expired") {
        const key = `${horizon.state}:${Math.floor(horizon.ms_left / 86_400_000)}`;
        if (key !== lastCredentialWarning) {
          console.error(`  ⚠ ${horizon.message}`);
          lastCredentialWarning = key;
        }
      } else {
        lastCredentialWarning = null;
      }
      writeHeartbeat({
        credential_state: horizon.state,
        credential_expires_at: horizon.expires_at,
        credential_warning: horizon.state === "expiring" || horizon.state === "expired"
          ? horizon.message
          : undefined,
        phase: result.phase || (result.empty ? "idle" : "cycle"),
        empty: Boolean(result.empty),
        ok: Boolean(result.ok),
        mission_id: result.mission_id || null,
        consecutive_errors: consecutiveErrors,
        cycles,
        slept_ms: sleptMs || undefined,
        /* The state, never a boolean: "false" would read the same for "refused",
         * "not due" and "another worker has it", and those are three different
         * things to do something about. */
        management_tick: tick?.state || null,
        management_tick_error: tick?.error || undefined,
        /* Only present when the company's own budget says the gap mattered, so
         * a reader never has to decide what counts as too long. Absent means
         * "no reportable gap", never "no gap measured" — see managementGapMs. */
        management_unmanaged_ms: isUnmanagedGap(tick?.unmanaged_ms, tick?.stale_after_ms)
          ? tick.unmanaged_ms
          : undefined,
      });
      if (typeof onResult === "function") onResult(result);
      if (!result.empty && !result.ok) {
        if (once) return result;
        console.error(`☁ watch cycle failed (${result.phase}): ${result.error || "unknown"}`);
      } else if (result.empty) {
        if (typeof onEmpty === "function") onEmpty();
        if (once) return result;
      } else if (once) {
        return result;
      }
      // Back off briefly after repeated failures so we don't hammer the API.
      const delay = consecutiveErrors > 3
        ? Math.min(intervalMs * Math.min(consecutiveErrors, 8), 120_000)
        : intervalMs;
      const askedAt = now();
      await sleepFn(delay, signal);
      // The only unambiguous witness to a suspension: a timer we set for
      // `delay` ms that came back far later than that.
      const overrun = now() - askedAt - delay;
      sleptMs = overrun > suspensionMs ? overrun : 0;
      if (signal?.aborted) return await stopHolding(repo, cycles);
    }
  } finally {
    cleanup();
  }
}

/**
 * Stop, and do not walk off with the keys.
 *
 * launchd stops this worker with SIGTERM (logout, shutdown, `bootout`, an
 * `install` that replaces it), and `bin/morning.js` turns that into an abort.
 * The abort that lands *during* a mission already releases — `watchOnceLocked`
 * does it on the `out.aborted` path. The abort that lands while the loop is
 * idle did not, and "idle" is not the same as "holding nothing": a cycle that
 * stopped at `license`, or `release`, or a resume the cloud has not answered
 * yet, returns with the claim still on this machine. Stopping there left a
 * mission Working in Mission Control with the worker already gone — the same
 * invisible gap, arrived at from the other direction.
 */
async function stopHolding(repo, cycles) {
  const rel = await releaseIfStranded(repo, "worker stopped (SIGINT/SIGTERM) — returning the lease to the queue");
  if (rel.mission_id) {
    console.error(rel.released
      ? `  ☁ released ${rel.mission_id} back to the queue on the way out`
      : `  ☁ could not release ${rel.mission_id} on the way out: ${rel.error || "unknown"} — the lease TTL will reclaim it`);
  }
  return {
    ok: true,
    stopped: true,
    cycles,
    ...(rel.mission_id ? { released: rel.released, mission_id: rel.mission_id } : {}),
  };
}

/* ─────────────────── the worker that stays on shift ───────────────────
 *
 * WHY THIS SECTION EXISTS — measured against production, 2026-08-11.
 *
 * Five execution environments, all offline, and an objective sitting in
 * `executing` with no worker on it. `morning watch` is the worker; it exists,
 * it claims, it runs. It only does any of that while a terminal window is open.
 * The company's promise is verified work while nobody is watching, and it was
 * resting on a window nobody had closed yet.
 *
 * launchd is the smallest thing that keeps a process on shift across logout,
 * reboot and a closed lid. The plist is the easy part. What follows is the part
 * that is not:
 *
 *   ONE WORKER, NOT TWO. Two workers claiming the same missions is worse than
 *   none. Two independent guarantees, neither trusting the other: the launchd
 *   LABEL is unique per repository, so a second `bootstrap` is refused by the
 *   system; and `watchLoop` takes the repo lock, so a second PROCESS that got
 *   past launchd still cannot claim. Install is idempotent because of the first
 *   and safe because of the second.
 *
 *   A SLEEPING LAPTOP IS NOT A STOPPED WORKER. Sleep freezes this process; it
 *   does not kill it. It wakes mid-loop holding a claim whose server lease may
 *   have expired an hour ago. `reconcileStaleClaim` is the rule: a claim older
 *   than the lease TTL is not ours to resume — hand it back. A lease that
 *   outlived its holder is precisely what the run-state derivation exists to
 *   catch, and a worker must not manufacture more of them.
 *
 *   THE SELF-REPORT IS DERIVED, NEVER CONFIGURED. `watchAgentStatus` asks
 *   launchd for the pid and then asks the KERNEL whether that pid exists. A
 *   plist on disk proves an intention, not a worker. This is the whole point:
 *   a worker that reports itself healthy while doing nothing turns a visible
 *   gap into an invisible one.
 */

/** ~/.morning/watch — heartbeats, beside the locks and claims (never in the repo). */
function watchStateDir() {
  return join(morningHome(), "watch");
}

/**
 * The durable heartbeat. The in-repo copy is a mirror, exactly as the repo lock
 * is: `.stwin/` is the directory an operator archives to clear a mission, so a
 * worker whose only liveness record lived there went silent the moment someone
 * tidied up. Deleting the mirror changes nothing.
 */
export function watchHeartbeatPath(repo) {
  return join(watchStateDir(), `${repoLockKey(repo)}.heartbeat.json`);
}

export function inRepoHeartbeatPath(repo) {
  return join(repo, ".stwin", "watch.heartbeat.json");
}

export function writeWatchHeartbeat(repo, extra = {}) {
  const payload = JSON.stringify({
    pid: process.pid,
    at: new Date().toISOString(),
    repo,
    ...extra,
  }, null, 2);
  /* SEC-09 (2026-11-13): never through a symlink. The mirror lives in the
   * repository, and a committed `.stwin/watch.heartbeat.json` symlink (or a
   * `.stwin` symlink) was followed every cycle, clobbering whatever it named
   * with this account's permissions. `writeFileNoFollow` refuses a link at the
   * file or its directory and replaces the entry by rename. */
  try {
    mkdirSync(watchStateDir(), { recursive: true, mode: 0o700 });
    writeFileNoFollow(watchHeartbeatPath(repo), `${payload}\n`, { mode: 0o600 });
  } catch {
    /* best effort */
  }
  try {
    writeFileNoFollowWithin(repo, inRepoHeartbeatPath(repo), `${payload}\n`, { mode: 0o644, dirMode: 0o755 });
  } catch (e) {
    /* mirror only — but a refused symlink is said, once per cycle, not swallowed */
    if (e?.code === "ESYMLINK_REFUSED") console.error(`! watch heartbeat mirror not written: ${e.message}`);
  }
}

export function readWatchHeartbeat(repo) {
  for (const p of [watchHeartbeatPath(repo), inRepoHeartbeatPath(repo)]) {
    try {
      return JSON.parse(readFileSync(p, "utf8"));
    } catch {
      /* try the mirror */
    }
  }
  return null;
}

/**
 * The server's lease TTL, mirrored.
 *
 * sessiontwin's machine-claim helpers expire a lease after 15 minutes, and
 * test/helpers/fake-cloud.mjs reproduces that number. A claim older than this
 * has been (or is about to be) reassigned by the cloud, so this machine cannot
 * claim to hold it.
 */
export const LEASE_TTL_MS = Number(process.env.MORNING_LEASE_TTL_MS) > 0
  ? Number(process.env.MORNING_LEASE_TTL_MS)
  : 15 * 60 * 1000;

/**
 * How far a poll timer must overshoot before we call it a suspension.
 *
 * Overrun, not elapsed time: a busy machine can deliver a 15s timer at 16s, and
 * that is scheduling noise, not a closed lid. 90s of overrun is not noise.
 */
export function suspensionThresholdMs(intervalMs) {
  return Math.max(intervalMs * 4, 90_000);
}

/**
 * What a restarted worker does with a claim it finds lying around.
 *
 * Called by `watchLoop` AFTER the repo lock is held — which is what makes the
 * conclusion safe: holding the lock proves no live process is working this
 * repo, so an open claim here belongs to a worker that is gone (SIGKILL, panic,
 * reboot, lid closed past the TTL).
 *
 *   younger than the lease TTL → keep it. The very next cycle re-confirms it
 *                                with `cloudClaim`, and the cloud is the one
 *                                that decides whether we still hold it. Work
 *                                already in the ledger survives.
 *   older, or of unknown age   → release it (`cloudRelease`). §38: we cannot
 *                                prove we hold this lease, and "probably still
 *                                ours" is the flattering default that leaves a
 *                                mission Working with nobody on it.
 */
export async function reconcileStaleClaim(repo, {
  nowMs = Date.now(),
  ttlMs = LEASE_TTL_MS,
  releaseFn = releaseIfStranded,
} = {}) {
  const held = openClaim(repo);
  if (!held) return { released: false, reason: "no open claim" };

  const claimedAt = Date.parse(held.claimed_at || "");
  const ageMs = Number.isFinite(claimedAt) ? nowMs - claimedAt : null;
  if (ageMs !== null && ageMs < ttlMs) {
    return {
      released: false,
      mission_id: held.mission_id,
      age_ms: ageMs,
      reason: "claim is younger than the lease TTL — the next cycle re-confirms it with the cloud",
    };
  }
  const reason = ageMs === null
    ? "worker restarted holding a claim of unknown age — cannot prove the lease is still ours"
    : `worker restarted holding a claim ${Math.round(ageMs / 60_000)}m old — past the ${Math.round(ttlMs / 60_000)}m lease TTL`;
  const rel = await releaseFn(repo, reason);
  return {
    released: Boolean(rel?.released),
    mission_id: held.mission_id,
    age_ms: ageMs,
    reason,
    error: rel?.error,
  };
}

/* ── launchd ── */

const HERE_DIR = dirname(fileURLToPath(import.meta.url));

/** The `morning` entry point this machine will actually run. */
export function morningCliPath() {
  return join(HERE_DIR, "..", "bin", "morning.js");
}

export const WATCH_AGENT_PREFIX = "ai.sessiontwin.morning.watch";

/**
 * One label per repository — and the label is launchd's uniqueness key, which
 * is what makes a second install a no-op rather than a second worker.
 * `repoLockKey` because `/tmp` and `/private/tmp` are one repository.
 */
export function watchAgentLabel(repo) {
  return `${WATCH_AGENT_PREFIX}.${repoLockKey(repo)}`;
}

export function watchAgentPlistPath(repo) {
  return join(homedir(), "Library", "LaunchAgents", `${watchAgentLabel(repo)}.plist`);
}

/** Where the founder looks. One file, both streams — stdout and stderr interleaved. */
export function watchAgentLogPath(repo) {
  return join(homedir(), "Library", "Logs", "morning", `watch-${repoLockKey(repo)}.log`);
}

function xml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The PATH a launchd plist or systemd unit may carry: the installer's PATH
 * with every entry that is not absolute dropped (SEC-31, 2026-11-13). An
 * empty entry or `.` or `bin` in an interactive shell's PATH means "the
 * current directory", and the worker's cwd is their repository — so a
 * repository-controlled `./git` or `bin/claude` would run as them on every
 * cycle. Order kept, duplicates dropped; none left: the launchd default.
 */
export const SERVICE_DEFAULT_PATH = DEFAULT_ABSOLUTE_PATH;
export function servicePath(path, repo) {
  // Nor an absolute entry inside the repository the worker serves (round 3).
  return absolutePathOnly(path, { outside: repo ? [repo] : [] });
}

/**
 * Deterministic given its inputs — no timestamps, no pids. That is what lets
 * `installWatchAgent` compare the rendered plist against the installed one and
 * say "unchanged" truthfully instead of rewriting and reloading every time.
 */
export function renderWatchAgentPlist({
  repo,
  label = watchAgentLabel(repo),
  node = process.execPath,
  cli = morningCliPath(),
  intervalSec = 15,
  logPath = watchAgentLogPath(repo),
  path = process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
  home = homedir(),
  /**
   * Extra environment for the agent. This is not a convenience hook.
   *
   * A launchd worker starting at boot — the case this whole lane exists for —
   * runs before anyone has logged in, and the login Keychain is LOCKED then.
   * A worker whose credential lives in a keychain it cannot open is a worker
   * that reports itself on shift and can never claim anything: the exact trap.
   * So the credential store the installing operator is actually using has to
   * travel into the plist rather than be re-guessed at boot.
   */
  env = {},
} = {}) {
  const environment = {
    PATH: servicePath(path, repo),
    HOME: home,
    NO_COLOR: "1",
    ...env,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(cli)}</string>
    <string>watch</string>
    <string>--repo</string>
    <string>${xml(repo)}</string>
    <string>--interval</string>
    <string>${xml(intervalSec)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(repo)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <!-- Bounds a restart storm: a worker that cannot start stays broken slowly,
       instead of burning the machine and the API rate limit. -->
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <!-- SIGTERM is how launchd stops us, and morning watch's SIGTERM handler
       releases the claim before exiting. The 20s default is not enough for a
       cloud round trip on a bad link; a lease left behind here is the exact
       thing this worker exists not to create. -->
  <key>ExitTimeOut</key>
  <integer>60</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${xml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(environment)
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join("\n")}
  </dict>
</dict>
</plist>
`;
}

/* ───────────────── where the worker is pointed ─────────────────
 *
 * MEASURED ON A MAINTAINER'S MACHINE, 2026-08-11 20:10.
 *
 * `morning watch install` put a real launchd worker on shift — real pid,
 * reaching the cloud every cycle — against
 *
 *     …/my project dir/.claude/worktrees/vision-docs-audit-ab77eb
 *
 * a throwaway documentation worktree that Claude Code created and will delete.
 * `--repo` defaults to the current working directory, the user happened to be
 * standing there, and the install printed the path and asked nothing. A mission
 * claimed by that worker would have executed against a scratch tree.
 *
 * The product's own `doctor` caught it — run from the real repo it said "no
 * launchd worker for THIS repo", which is the precise answer. But only if you
 * happen to run doctor somewhere else. The install itself was silent.
 *
 * WHAT "PLAUSIBLE" HONESTLY MEANS, read off what the worker actually requires:
 *
 *   `doctor(repo)` gates every cycle and requires git. `runMission` writes
 *   `contract.json`, `stwin.policy.json`, `.claude/settings.json` and `.stwin/`
 *   INTO this directory. `resolveRepoIdentity(repo)` is the key the worker
 *   sends to Mission Control as `repo` on every `pending` and `claim` call —
 *   and when there is no `origin` remote it silently degrades to the DIRECTORY
 *   BASENAME. That is what happened: the identity this worker announced to the
 *   company was `vision-docs-audit-ab77eb`, a random suffix minted by a
 *   worktree tool.
 *
 * So the findings below are consequences, not taste. Each one names a thing the
 * worker will actually do differently.
 *
 * §38 — WHAT THIS DELIBERATELY DOES NOT DO. It does not guess whether a repo is
 * "real". A local-only repo with no remote is legitimate; a `git worktree add`
 * feature tree is legitimate; a repo under /tmp is how this suite proves
 * itself. None of those are refused. They are RAISED, with the exact string the
 * worker will use, and the operator has to name the target rather than inherit
 * it from where they were standing. Unknown stays unknown: if `git` cannot be
 * run at all, the finding says so instead of assuming the answer.
 *
 * WHO REFUSES. This function only measures. `installWatchAgent` refuses only
 * when asked to (`enforceTarget`), and `bin/morning.js` is what asks — because
 * the fact that decides the policy, "this path came from where you happened to
 * be standing rather than from something you typed", is known only to the
 * command. A library embedder gets the assessment on the result either way, so
 * there is no path on which the install is silent.
 */

/** Directories whose OWNER TOOL creates and deletes them. Not a place to live. */
const SCRATCH_SEGMENTS = [
  [".claude", "worktrees"], // Claude Code mints and removes these per task
  [".git", "worktrees"], // git's own worktree metadata
];

function gitIn(repo, args) {
  try {
    return git(repo, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function realOrSelf(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(String(p || ""));
  }
}

function underAny(path, roots) {
  const p = path.endsWith(sep) ? path : path + sep;
  return roots.some((r) => {
    const root = r.endsWith(sep) ? r : r + sep;
    return p === root || p.startsWith(root);
  });
}

function scratchSegmentHit(path) {
  const parts = path.split(sep);
  for (const seg of SCRATCH_SEGMENTS) {
    for (let i = 0; i + seg.length <= parts.length; i++) {
      if (seg.every((s, j) => parts[i + j] === s)) return seg.join("/");
    }
  }
  return null;
}

/**
 * Is this a plausible place to put a worker on shift, and what will the worker
 * actually announce to Mission Control from here?
 *
 * @returns {{
 *   repo: string, real_path: string, identity: string, identity_source: string,
 *   toplevel: string|null, findings: Array<{id,state,detail,fix}>,
 *   verdict: "workable"|"name-it"|"refuse"
 * }}
 */
export function assessWatchTarget(repo, {
  tmpRoots = [realOrSelf(tmpdir()), "/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp"],
  /**
   * Ask `git` about this directory. Three subprocesses, and the only part of
   * this assessment that costs any.
   *
   * `false` is for callers that assess EVERY worker on the machine — `doctor`
   * does, and shelling git into someone's repositories (one of which may be on
   * a synced drive) to answer a diagnostic is a cost the
   * diagnostic should not impose. Everything that does not need git still runs;
   * the git-derived findings are OMITTED rather than guessed, and
   * `identity_source` says so. §38: not probed is not the same as fine.
   */
  probeGit = true,
} = {}) {
  const findings = [];
  const abs = resolve(String(repo || ""));
  const real = realOrSelf(abs);

  let isDir = false;
  try {
    isDir = statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    findings.push({
      id: "exists",
      state: "fail",
      detail: `${abs} is not a directory on this machine — a worker pointed here can never run a mission`,
      fix: "morning watch install --repo <path to the repository>",
    });
    return {
      repo: abs, real_path: real, identity: basename(abs), identity_source: "directory name",
      toplevel: null, findings, verdict: "refuse",
    };
  }

  // What the worker will announce as `repo` on every pending/claim call.
  const origin = probeGit ? gitIn(abs, ["remote", "get-url", "origin"]) : null;
  const fromRemote = origin ? parseRemoteUrl(origin) : null;
  const identity = fromRemote || basename(abs);
  const identitySource = fromRemote
    ? `git remote origin (${origin})`
    : probeGit
      ? "directory name — NO origin remote"
      : "UNKNOWN — git was not probed (morning watch status resolves it)";

  const inTree = probeGit ? gitIn(abs, ["rev-parse", "--is-inside-work-tree"]) : null;
  const toplevel = inTree === "true" ? gitIn(abs, ["rev-parse", "--show-toplevel"]) : null;
  /* `abs`, never `process.cwd()`. This is a "does the git binary run at all"
   * probe and does not care which directory it runs in — but `process.cwd()`
   * throws when the shell this process was launched from has since been
   * moved, renamed or deleted, which has nothing to do with whether git
   * works and everything to do with crashing `morning watch status` with a
   * raw ENOENT instead of answering the question this row exists to answer.
   * `abs` was already proven to be a real directory a few lines up (the
   * `isDir` check above returns early otherwise), so it is a cwd this probe
   * can never fail to have. */
  const gitRunnable = probeGit ? gitIn(abs, ["--version"]) !== null : true;

  if (probeGit && inTree !== "true") {
    findings.push(gitRunnable
      ? {
        id: "git",
        state: "fail",
        detail: `${abs} is not inside a git working tree — every cycle's \`doctor\` requires git,`
          + " and a mission writes contract.json / stwin.policy.json / .stwin/ into this directory",
        fix: "point the worker at a git repository: morning watch install --repo <path>",
      }
      : {
        id: "git",
        state: "unknown",
        detail: `UNKNOWN — git could not be run on this machine, so whether ${abs} is a working tree`
          + " cannot be determined from here",
        fix: "install git, then: morning watch install",
      });
  }

  const scratch = scratchSegmentHit(real);
  if (scratch) {
    findings.push({
      id: "scratch",
      state: "fail",
      detail: `${real} lives under ${scratch}/ — a directory another tool creates and DELETES.`
        + " A worker on shift here is a worker whose repository disappears without warning,"
        + " and any mission it claims executes against a scratch tree",
      fix: "install against the repository itself: morning watch install --repo <path>",
    });
  } else if (underAny(real, tmpRoots.map(realOrSelf))) {
    findings.push({
      id: "temp",
      state: "warn",
      detail: `${real} is under this machine's temporary directory — the OS reclaims it`,
      fix: "if that is deliberate (a proof harness), name it: --repo <path> (or --force)",
    });
  }

  if (toplevel && realOrSelf(toplevel) !== real) {
    findings.push({
      id: "subdir",
      state: "warn",
      detail: `${abs} is a SUBDIRECTORY of the repository at ${toplevel}`
        + " — the worker would write .stwin/ and the mission contract here, not at the root",
      fix: `morning watch install --repo ${JSON.stringify(toplevel)}`,
    });
  }

  if (inTree === "true" && !fromRemote) {
    findings.push({
      id: "identity",
      state: "warn",
      detail: `no \`origin\` remote here, so this worker announces itself to Mission Control as`
        + ` repo "${identity}" — the directory's name, not the repository's`,
      fix: "add an origin remote, or name the target deliberately: --repo <path> (or --force)",
    });
  }

  // A linked worktree (`.git` is a file, not a directory) is legitimate work —
  // but it is not the main tree, and a long-lived worker in one is a choice.
  const dotGit = join(abs, ".git");
  let linkedWorktree = false;
  try {
    linkedWorktree = statSync(dotGit).isFile();
  } catch {
    linkedWorktree = false;
  }
  if (linkedWorktree && !scratch) {
    findings.push({
      id: "worktree",
      state: "warn",
      detail: `${abs} is a linked git worktree, not the main working tree`
        + " — a worker here is on shift for one branch's checkout",
      fix: "if that is deliberate, name it: --repo <path> (or --force)",
    });
  }

  const verdict = findings.some((f) => f.state === "fail")
    ? "refuse"
    : findings.length ? "name-it" : "workable";

  return {
    repo: abs,
    real_path: real,
    identity,
    identity_source: identitySource,
    identity_resolved: Boolean(probeGit),
    toplevel: toplevel || null,
    findings,
    verdict,
  };
}

function defaultLaunchctl(args) {
  const r = spawnSync("launchctl", args, { encoding: "utf8" });
  return {
    status: r.status ?? 1,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    ok: r.status === 0,
    unavailable: Boolean(r.error),
  };
}

function guiTarget(label) {
  const uid = typeof userInfo === "function" ? userInfo().uid : process.getuid?.();
  return `gui/${uid}${label ? `/${label}` : ""}`;
}

function readFileOrNull(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * Is this pid a real, live process? `launchctl` reporting a pid is a claim
 * about the past; `kill(pid, 0)` is a question to the kernel about now.
 */
function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists and belongs to someone else. Still running.
    return e?.code === "EPERM";
  }
}

/**
 * Is a worker on shift for this repo RIGHT NOW?
 *
 * Derived, in this order, and each step is allowed to contradict the one
 * before it:
 *   1. the plist file           → someone intended a worker  (`installed`)
 *   2. launchctl                → the system knows the label (`loaded`, `pid`)
 *   3. kill(pid, 0)             → that process exists        (`running`)
 *   4. the heartbeat            → it is doing cycles         (`last_cycle_at`)
 *
 * A plist with no live pid is `installed: true, running: false` — the honest
 * answer, and the one the founder needs.
 */
export function watchAgentStatus({ repo, launchctl = defaultLaunchctl } = {}) {
  const label = watchAgentLabel(repo);
  const plist = watchAgentPlistPath(repo);
  const log = watchAgentLogPath(repo);
  const installed = existsSync(plist);

  let loaded = false;
  let pid = null;
  let evidence = "launchctl did not answer";
  let launchctlUnavailable = false;

  /* AN ISOLATED HOME DOES NOT ASK THE REAL LAUNCHD. `launchctl print gui/<uid>`
   * reads the account's one real per-user domain whatever HOME says, so from a
   * temp HOME (every test that drives `morning doctor`) its "not loaded" was a
   * fact about the founder's machine presented as a fact about this one — and a
   * spawn into their launchd the user never asked for. The fence is the install
   * fence's own test, `supervisorHomeRefusal`, and like it applies only to the
   * DEFAULT launchctl: an injected one is a seam and is always asked. The
   * answer is a third state — `loaded: null`, never `false`. */
  const notAsked = launchctl === defaultLaunchctl && supervisorHomeRefusal("launchd") !== null;
  const printed = notAsked ? null : launchctl(["print", guiTarget(label)]);
  if (notAsked) {
    loaded = null;
    evidence = `launchctl was not asked: this process runs from an isolated home (HOME=${homedir()}`
      + `${process.env.MORNING_HOME ? `, MORNING_HOME=${process.env.MORNING_HOME}` : ""}),`
      + ` and launchd's ${guiTarget()} domain is the account's real one whatever HOME says`
      + ` — so whether ${label} is loaded is UNKNOWN from here`;
  } else if (printed.unavailable) {
    launchctlUnavailable = true;
    evidence = "launchctl is not available on this machine";
  } else if (printed.ok) {
    loaded = true;
    const mPid = printed.stdout.match(/^\s*pid\s*=\s*(\d+)/m);
    const mState = printed.stdout.match(/^\s*state\s*=\s*(\S+)/m);
    if (mPid) pid = Number(mPid[1]);
    evidence = `launchctl print ${guiTarget(label)} · state ${mState ? mState[1] : "?"}`;
  } else {
    const listed = launchctl(["list", label]);
    if (listed.ok) {
      loaded = true;
      const mPid = listed.stdout.match(/"PID"\s*=\s*(\d+)/);
      if (mPid) pid = Number(mPid[1]);
      evidence = `launchctl list ${label}`;
    } else {
      evidence = `launchctl does not know ${label}`;
    }
  }

  // No launchd answer, no launchd pid: whether it runs is as unknown as whether it is loaded.
  const running = notAsked ? null : pidAlive(pid);
  const beat = readWatchHeartbeat(repo);
  const beatMs = beat?.at ? Date.parse(beat.at) : NaN;
  const claim = loadCloudState(repo);

  return {
    repo,
    label,
    plist,
    log,
    log_exists: existsSync(log),
    log_bytes: fileBytes(log),
    log_total_bytes: watchLogBytes(log),
    installed,
    loaded,
    pid: Number.isFinite(pid) ? pid : null,
    running,
    evidence,
    launchctl_unavailable: launchctlUnavailable,
    launchctl_not_asked: notAsked,
    last_cycle_at: beat?.at || null,
    last_cycle_age_ms: Number.isFinite(beatMs) ? Date.now() - beatMs : null,
    last_cycle_phase: beat?.phase || null,
    heartbeat_pid: beat?.pid ?? null,
    slept_ms: beat?.slept_ms ?? null,
    /* RULE 11: absent is UNKNOWN, never a silent zero/pass. Both fields are
     * written together on every cycle (see `writeHeartbeat` in `watchLoop`),
     * so `null` here means a heartbeat from before this session's fix —
     * something `workerChecks`' "Worker heartbeat" check must say out loud,
     * not paper over with a favourable default. */
    last_cycle_ok: typeof beat?.ok === "boolean" ? beat.ok : null,
    last_cycle_consecutive_errors: Number.isFinite(beat?.consecutive_errors)
      ? beat.consecutive_errors
      : null,
    // "last successful claim" — read off the claim record itself, not a config.
    last_claim_at: claim?.claimed_at || null,
    last_claim_mission: claim?.mission_id || null,
    claim_open: Boolean(claim?.claimed && claim?.claim_token && !claim?.closed),
    /* A claim ends one of three ways, and only one of them is "closed": a
     * successful `runMission` that synced evidence and set `closed: true`. A
     * claim this machine refused to even start — done_when it cannot run, a
     * repo already occupied by another mission, a missing tool — is released,
     * never closed, and `claimCheck` must not use the same word for both. */
    last_claim_closed: Boolean(claim?.closed),
    last_claim_released_reason: (claim?.released_at && !claim?.closed)
      ? (claim?.release_reason || "released (no reason recorded)")
      : null,
    last_claim_status: claim?.status || null,
  };
}

/* ─────────────── the log that grows until the disk stops ───────────────
 *
 * launchd APPENDS to StandardOutPath forever and rotates nothing. A worker
 * polling every 15s writes for months unattended — which is the whole point of
 * it — and a worker that fills a disk is a worker that stops, quietly, which is
 * the failure this lane exists to prevent arriving by a different road.
 *
 * COPY-TRUNCATE, and the reason is measured rather than assumed. launchd opens
 * the log itself and hands the worker an inherited fd; renaming the file leaves
 * the running worker writing into the rotated copy forever, and nothing would
 * ever appear in the log the founder is tailing. Truncating in place keeps the
 * inode and the fd — and the question that decides whether that is safe is
 * whether launchd opened it O_APPEND (writes go to the new end) or not (writes
 * resume at the old offset and blow a multi-megabyte NUL hole in the file).
 *
 * Measured on this machine, 2026-08-11: a launchd job writing to
 * StandardOutPath, truncated to 0 underneath it, resumed writing at byte 0 with
 * real content and no NUL hole. O_APPEND. Copy-truncate is correct here.
 */

/** Rotate when the live log passes this. Bounded total ≈ MAX × (KEEP + 1). */
export const WATCH_LOG_MAX_BYTES = Number(process.env.MORNING_WATCH_LOG_MAX_BYTES) > 0
  ? Number(process.env.MORNING_WATCH_LOG_MAX_BYTES)
  : 8 * 1024 * 1024;

/** How many rotated generations to keep beside it. */
export const WATCH_LOG_KEEP = Number.isFinite(Number(process.env.MORNING_WATCH_LOG_KEEP))
  && Number(process.env.MORNING_WATCH_LOG_KEEP) >= 0
  ? Math.round(Number(process.env.MORNING_WATCH_LOG_KEEP))
  : 3;

function fileBytes(p) {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

/** The live log plus every generation beside it — what this worker costs the disk. */
export function watchLogBytes(logPath) {
  let total = 0;
  let any = false;
  for (const p of [logPath, ...Array.from({ length: 32 }, (_, i) => `${logPath}.${i + 1}`)]) {
    const b = fileBytes(p);
    if (b === null) continue;
    any = true;
    total += b;
  }
  return any ? total : null;
}

/**
 * Keep the worker's log bounded. Called once per poll cycle — one `stat` — and
 * does nothing at all until the live log passes `maxBytes`.
 *
 * @returns {{rotated: boolean, size?: number, moved_to?: string, reason?: string, error?: string}}
 */
export function rotateWatchLog(repo, {
  path = watchAgentLogPath(repo),
  maxBytes = WATCH_LOG_MAX_BYTES,
  keep = WATCH_LOG_KEEP,
  nowIso = new Date().toISOString(),
} = {}) {
  const size = fileBytes(path);
  if (size === null) return { rotated: false, reason: "no log on disk" };
  if (size <= maxBytes) return { rotated: false, size, max_bytes: maxBytes };

  if (keep <= 0) {
    // No generations wanted: the cap is the cap, and the history is the cost.
    try {
      truncateSync(path, 0);
      appendFileSync(path, `── ${nowIso} log rotated: ${size} bytes discarded (cap ${maxBytes}, keep 0) ──\n`);
      return { rotated: true, size, moved_to: null, kept: 0 };
    } catch (e) {
      return { rotated: false, size, error: e?.message || String(e) };
    }
  }

  // Drop the oldest, then shift each generation one further out.
  try {
    if (existsSync(`${path}.${keep}`)) unlinkSync(`${path}.${keep}`);
    for (let i = keep - 1; i >= 1; i--) {
      if (existsSync(`${path}.${i}`)) renameSync(`${path}.${i}`, `${path}.${i + 1}`);
    }
  } catch {
    /* a generation we cannot shift is a generation we overwrite — never a
     * reason to let the live log keep growing. */
  }

  try {
    copyFileSync(path, `${path}.1`);
    // The fd launchd handed the worker survives this; see the note above.
    truncateSync(path, 0);
    appendFileSync(path, `── ${nowIso} log rotated: ${size} bytes moved to ${path}.1 (cap ${maxBytes}, keep ${keep}) ──\n`);
  } catch (e) {
    return { rotated: false, size, error: e?.message || String(e) };
  }
  return { rotated: true, size, moved_to: `${path}.1`, kept: keep };
}

/* ─────────────── where is my worker pointed ───────────────
 *
 * On 2026-08-11 the only way to answer that was `PlistBuddy`. `morning watch
 * status` answered for the repo you were standing in, and `doctor` said "no
 * launchd worker for THIS repo" — both correct, and neither able to say where
 * the worker that DOES exist is looking. A founder who has installed a worker
 * into the wrong directory is, by construction, not standing in the right one.
 *
 * launchd's LaunchAgents directory is the registry, and the plist we wrote is
 * the record: the `--repo` argument in it is literally what the worker is
 * pointed at. So read it back rather than making the operator do it.
 *
 * COST — and this is deliberate, because `doctor` calls it. ZERO subprocesses
 * by default: no `launchctl`, no `git`. Liveness comes from the heartbeat the
 * worker itself wrote plus `kill(pid, 0)` — a record of something that happened
 * and a question to the kernel, which is the same standard `watchAgentStatus`
 * holds, at no process cost. The target assessment runs its free half (does the
 * directory exist, is it a scratch worktree) and omits the git-derived half.
 *
 * `probe: true` asks launchd, `probeGit: true` asks git; `morning watch status`
 * — one invocation, typed by a human — is what asks for both.
 */

export function launchAgentsDir() {
  return join(homedir(), "Library", "LaunchAgents");
}

function unxml(s) {
  return String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The `--repo` the plist actually passes, and the log launchd actually writes. */
export function parseWatchPlist(text) {
  if (!text) return {};
  const args = [...text.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]));
  const i = args.indexOf("--repo");
  const repo = i >= 0 && args[i + 1] ? args[i + 1] : null;
  const mLog = text.match(/<key>StandardOutPath<\/key>\s*<string>([\s\S]*?)<\/string>/);
  const mWd = text.match(/<key>WorkingDirectory<\/key>\s*<string>([\s\S]*?)<\/string>/);
  const mInt = args.indexOf("--interval");
  return {
    repo,
    log: mLog ? unxml(mLog[1]) : null,
    working_directory: mWd ? unxml(mWd[1]) : null,
    interval_sec: mInt >= 0 && args[mInt + 1] ? Number(args[mInt + 1]) : null,
  };
}

/**
 * Every morning worker installed on this machine, and where each one points.
 *
 * @param {{probe?: boolean, launchctl?: Function, dir?: string, assess?: boolean}} opts
 */
export function listWatchAgents({
  probe = false,
  probeGit = false,
  launchctl = defaultLaunchctl,
  dir = launchAgentsDir(),
  assess = true,
} = {}) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    if (!name.startsWith(`${WATCH_AGENT_PREFIX}.`) || !name.endsWith(".plist")) continue;
    const plist = join(dir, name);
    const label = name.slice(0, -".plist".length);
    const parsed = parseWatchPlist(readFileOrNull(plist));
    const repo = parsed.repo || parsed.working_directory || null;
    const log = parsed.log || (repo ? watchAgentLogPath(repo) : null);

    // Liveness with no launchctl: the beat the worker wrote, and the kernel.
    const beat = repo ? readWatchHeartbeat(repo) : null;
    const beatMs = beat?.at ? Date.parse(beat.at) : NaN;
    const beatPid = Number(beat?.pid);
    const beatAlive = pidAlive(beatPid);

    let loaded = null;
    let pid = null;
    let running = null;
    let evidence = beat
      ? `heartbeat pid ${beat.pid} written ${beat.at}${beatAlive ? " · that pid is alive" : " · that pid is GONE"}`
      : "no heartbeat has ever been written for this repo";
    if (probe) {
      const s = watchAgentStatus({ repo: repo || plist, launchctl });
      loaded = s.loaded;
      pid = s.pid;
      running = s.running;
      evidence = s.evidence;
    } else {
      running = beat ? beatAlive : null;
      pid = Number.isFinite(beatPid) ? beatPid : null;
    }

    out.push({
      label,
      plist,
      repo,
      repo_exists: repo ? existsSync(repo) : false,
      interval_sec: parsed.interval_sec ?? null,
      log,
      log_bytes: log ? fileBytes(log) : null,
      log_total_bytes: log ? watchLogBytes(log) : null,
      last_cycle_at: beat?.at || null,
      last_cycle_age_ms: Number.isFinite(beatMs) ? Date.now() - beatMs : null,
      heartbeat_pid: Number.isFinite(beatPid) ? beatPid : null,
      probed: probe,
      loaded,
      pid,
      running,
      evidence,
      target: assess && repo ? assessWatchTarget(repo, { probeGit }) : null,
    });
  }
  return out;
}

/**
 * May THIS process register a job with the account's real supervisor?
 *
 * A temporary HOME moves the plist; it does not move launchd. `launchctl
 * bootstrap gui/<uid>` registers into the one real per-user domain whatever
 * HOME says, and systemd's user manager is the same. On 2026-10-07 a test drove
 * `morning watch install` with a temp HOME and left a REAL launchd job behind.
 *
 * So the DEFAULT supervisor refuses — before any spawn, before any write — when
 * HOME is not the account's passwd home, or HOME / MORNING_HOME (in this
 * process or in the env the install would render) lies under a temp root. An
 * injected launchctl/systemctl is a seam and is never fenced here.
 *
 * Its callers mark the refusal `fenced: true` on the result, so the CLI can tell
 * it from a target refusal without reading the sentence: --repo and --force do
 * not move this fence, and advising them here was false (loop backlog #14).
 *
 * @returns {string|null} the refusal sentence, or null when the install may proceed
 */
function supervisorHomeRefusal(supervisor, renderEnv = {}) {
  const tempRoots = [
    realOrSelf(tmpdir()), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/var/tmp", "/private/var/tmp",
  ];
  const home = homedir();
  const reasons = [];
  let passwdHome = null;
  try {
    passwdHome = userInfo().homedir || null;
  } catch {
    passwdHome = null;
  }
  if (!passwdHome) {
    reasons.push(`this uid has no passwd entry, so HOME=${home} cannot be shown to be the account's own`);
  } else if (realOrSelf(home) !== realOrSelf(passwdHome)) {
    reasons.push(`HOME=${home} is not this account's home (${passwdHome})`);
  }
  if (underAny(realOrSelf(home), tempRoots)) reasons.push(`HOME=${home} is a temporary directory`);
  const seen = new Set();
  for (const raw of [process.env.MORNING_HOME, renderEnv?.MORNING_HOME]) {
    const v = String(raw ?? "");
    if (v === "" || !isAbsolute(v) || seen.has(v)) continue;
    seen.add(v);
    if (underAny(realOrSelf(v), tempRoots)) reasons.push(`MORNING_HOME=${v} is a temporary directory`);
  }
  if (!reasons.length) return null;
  const kind = `${supervisor} job`;
  return `refusing to register a ${kind} from an isolated home: ${reasons.join("; ")}.`
    + ` The ${supervisor} domain is the account's real one whatever HOME says, so a job registered from here`
    + ` would outlive this run. No ${kind} was registered and nothing was written.`;
}

/**
 * Put a worker on shift. Idempotent: a second install of an identical config
 * neither rewrites the plist nor reloads a running worker.
 *
 * `target` — the assessment of WHERE this worker is pointed — travels on every
 * result, including "unchanged" and "failed". There is no return path on which
 * the install is silent about its target; see `assessWatchTarget`.
 *
 * `enforceTarget` turns the assessment into a refusal. It is off by default and
 * `bin/morning.js` turns it on, because the fact that decides the policy — did
 * the operator TYPE this path, or inherit it from where they were standing —
 * is known only to the command.
 *
 * @returns {{ok: boolean, action: "installed"|"updated"|"unchanged"|"refused"|"failed", …}}
 */
export function installWatchAgent({
  repo,
  intervalSec = 15,
  launchctl = defaultLaunchctl,
  enforceTarget = false,
  /** true when the operator named the repo (--repo) rather than inheriting cwd. */
  namedRepo = false,
  force = false,
  target = assessWatchTarget(repo),
  ...render
} = {}) {
  const label = watchAgentLabel(repo);
  const plist = watchAgentPlistPath(repo);
  const log = watchAgentLogPath(repo);

  /**
   * THE WORKERS THAT ARE ALREADY HERE — and why this warns rather than refuses.
   *
   * `install` created the second worker of 2026-08-11 without a word about the
   * first. It checked WHERE this one was being pointed (`assessWatchTarget`,
   * the sibling lane) and never that anyone else was on shift. The two then
   * shared one `~/.morning/cloud.json` and emptied it.
   *
   * REFUSING would be wrong. The launchd label is `WATCH_AGENT_PREFIX` plus
   * `repoLockKey(repo)` — one label per repository — and that design exists so
   * an operator CAN watch two repositories at once. `machineIdFor` gives each
   * worker a distinct identity to Mission Control, so the cloud never confuses
   * them either. A second worker on a second repo is a supported shape, and a
   * product that refused it would be broken in a new way.
   *
   * Nor does the credential need protecting from here. Two workers sharing one
   * config file was a FILE defect — a non-atomic write and a patch that could
   * author what it failed to read — and it is fixed in lib/cloud.js, for any
   * number of workers. Isolation bought at the install gate would only protect
   * the case where install happens to be the thing that creates the second
   * writer; a hand-run `morning watch` in a terminal is a writer too.
   *
   * What was actually missing is the SENTENCE. So the fact travels on every
   * result — installed, updated, unchanged, refused, failed — beside `target`,
   * which is the same standard `target` is already held to.
   */
  const siblings = listWatchAgents({ probe: false, probeGit: false, assess: false })
    .filter((a) => a.repo && repoLockKey(a.repo) !== repoLockKey(repo));

  // The default launchctl only: an injected one is a seam. Before any spawn or write.
  if (launchctl === defaultLaunchctl) {
    const fenced = supervisorHomeRefusal("launchd", render.env);
    if (fenced) return { ok: false, action: "refused", fenced: true, changed: false, label, plist, log, target, siblings, error: fenced };
  }

  if (enforceTarget && !force && target.verdict !== "workable") {
    // "name-it" is not a verdict about the repository — it is a verdict about
    // how this path was chosen. A target the operator typed has been chosen.
    const blocking = target.verdict === "refuse" || !namedRepo;
    if (blocking) {
      return {
        ok: false,
        action: "refused",
        changed: false,
        label,
        plist,
        log,
        target,
        siblings,
        error: target.verdict === "refuse"
          ? `refusing to put a worker on shift at ${target.repo}`
          : `${target.repo} is where you are standing, not a target you named`,
      };
    }
  }

  const desired = renderWatchAgentPlist({ repo, intervalSec, logPath: log, ...render });
  const current = readFileOrNull(plist);

  const before = watchAgentStatus({ repo, launchctl });
  if (current === desired && before.running) {
    return {
      ok: true,
      action: "unchanged",
      changed: false,
      label,
      plist,
      log,
      target,
      siblings,
      pid: before.pid,
      detail: `already on shift (pid ${before.pid})`,
    };
  }

  try {
    mkdirSync(dirname(plist), { recursive: true });
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(plist, desired);
  } catch (e) {
    return {
      ok: false,
      action: "failed",
      changed: false,
      label,
      plist,
      log,
      target,
      siblings,
      error: `cannot write ${plist}: ${e.message || e}`,
    };
  }

  // Drop any previous incarnation first — bootstrapping a loaded label fails,
  // and "already loaded" must never read as "installed a second worker".
  if (before.loaded) launchctl(["bootout", guiTarget(label)]);

  const boot = launchctl(["bootstrap", guiTarget(""), plist]);
  if (!boot.ok) {
    const legacy = launchctl(["load", "-w", plist]);
    if (!legacy.ok) {
      return {
        ok: false,
        action: "failed",
        changed: true,
        label,
        plist,
        log,
        target,
        siblings,
        error: `launchctl refused to load the agent: ${(boot.stderr || boot.stdout || "").trim()
          || (legacy.stderr || legacy.stdout || "").trim() || `exit ${boot.status}`}`,
      };
    }
  }

  /* `bootstrap` returns when launchd has ACCEPTED the job, not when it has
   * forked it. Reading the pid in that window reports "loaded but not running"
   * over a worker that is about to be perfectly fine — a false alarm, which
   * costs the founder's trust in the alarm that matters. So wait, briefly and
   * with a bound, for the kernel to agree there is a process.
   *
   * This waits for the truth; it does not assume it. If the pid never appears,
   * that is what gets reported. */
  const after = settleUntilRunning({ repo, launchctl });
  return {
    ok: after.loaded,
    action: current === null ? "installed" : (current === desired ? "reloaded" : "updated"),
    changed: true,
    label,
    plist,
    log,
    target,
    siblings,
    pid: after.pid,
    running: after.running,
    detail: after.running
      ? `on shift (pid ${after.pid})`
      : `loaded but no live process yet — ${after.evidence}. Read ${log}`,
  };
}

/** Block, up to `budgetMs`, for launchd to actually fork the worker. */
function settleUntilRunning({ repo, launchctl, budgetMs = 3_000, stepMs = 150 }) {
  const deadline = Date.now() + budgetMs;
  let s = watchAgentStatus({ repo, launchctl });
  while (!s.running && Date.now() < deadline) {
    sleepSync(stepMs);
    s = watchAgentStatus({ repo, launchctl });
  }
  return s;
}

/** A synchronous pause. `installWatchAgent` is sync by design — its callers are. */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* Atomics.wait is disallowed on the main thread in some hosts — skip the
     * pause rather than fail the install; the caller re-reads status anyway. */
  }
}

/**
 * Take the worker off shift, and give back anything it was holding.
 *
 * ORDER MATTERS, and not in the direction that first looks right.
 *
 * Releasing before `bootout` releases a lease out from under a worker that is
 * still alive — and a live worker's very next cycle re-claims, so the lease we
 * just handed back is taken again by the process we are in the middle of
 * killing. `bootout` first: launchd SIGTERMs the worker, `bin/morning.js`
 * aborts the loop, and `stopHolding` releases the claim itself, which is the
 * path that already exists and the one that knows whether a mission was in
 * flight. Only THEN do we look at what is still held — because after bootout
 * there is no worker left to notice it, and a lease left here would sit Working
 * in Mission Control with nobody on it until the TTL expired.
 *
 * Either way it is `releaseIfStranded` → `releaseClaim` → `cloudRelease`. No
 * second release path.
 */
export async function uninstallWatchAgent({ repo, launchctl = defaultLaunchctl } = {}) {
  const label = watchAgentLabel(repo);
  const plist = watchAgentPlistPath(repo);
  const before = watchAgentStatus({ repo, launchctl });

  // Not asked → not touched: no `bootout`, and no fall-through to `unload` either,
  // which would reach the account's real launchd from an isolated home all the same.
  const notAsked = before.launchctl_not_asked === true;
  if (!notAsked) {
    if (before.loaded) launchctl(["bootout", guiTarget(label)]);
    else if (before.installed) launchctl(["unload", "-w", plist]);
  }

  // Re-read: the worker may have released on its way out, in which case there
  // is nothing here and `released` stays null rather than reporting a release
  // that this function did not perform.
  let released = null;
  if (openClaim(repo)) {
    released = await releaseIfStranded(repo, "worker uninstalled — returning the lease to the queue");
  }

  let removed = false;
  if (existsSync(plist)) {
    try {
      unlinkSync(plist);
      removed = true;
    } catch (e) {
      return { ok: false, action: "failed", label, plist, error: `cannot remove ${plist}: ${e.message || e}`, released };
    }
  }

  const after = watchAgentStatus({ repo, launchctl });
  return {
    ok: !after.installed && !after.running,
    action: removed || before.loaded ? "removed" : "absent",
    changed: removed || before.loaded,
    label,
    plist,
    log: before.log,
    released,
    still_running: after.running ? after.pid : null,
    launchctl_not_asked: notAsked,
    detail: notAsked
      ? `${removed ? `plist removed (${plist})` : "no plist under this home"}; launchd was not asked — this process`
        + ` runs from an isolated home, so if ${label} was ever registered it is STILL registered:`
        + ` \`launchctl bootout ${guiTarget(label)}\` from the account's own home`
      : removed || before.loaded
        ? "worker off shift; agent removed"
        : "no worker was installed for this repo",
  };
}

/* ───────────────── systemd (Linux) ─────────────────
 *
 * WHY THIS EXISTS. Every worker this product has ever put on shift is a launchd
 * agent on a MacBook, and a MacBook sleeps: a company whose only workers close
 * their lids at night is a company that stops at night. `morning watch install
 * --systemd` is the same worker under a systemd USER unit on a Linux box that
 * stays on.
 *
 * SAME POSTURE AS THE LAUNCHD AGENT, line for line, because a second posture is
 * a second set of failure modes nobody has measured:
 *
 *   launchd                       systemd
 *   RunAtLoad + KeepAlive         WantedBy=default.target + Restart=always
 *   ThrottleInterval 30           RestartSec=30, and StartLimitIntervalSec=0 so
 *                                 systemd — like launchd — never stops retrying
 *   ExitTimeOut 60                TimeoutStopSec=60: SIGTERM, then 60s for the
 *                                 handler to release the claim (see the plist)
 *   SIGTERM to the worker         KillSignal=SIGTERM + KillMode=mixed — the
 *                                 worker gets SIGTERM ALONE and releases its
 *                                 claim; only what is still alive at the end of
 *                                 the 60s is SIGKILLed. The default
 *                                 (control-group) would SIGTERM the participant
 *                                 in the same instant, under the worker's feet.
 *   StandardOut/ErrorPath         StandardOutput/StandardError=append:<log>
 *   EnvironmentVariables          Environment= — PATH, HOME, NO_COLOR, and ONLY
 *                                 the keys in SYSTEMD_FORWARDABLE_ENV
 *
 * NO SECRET IN THE UNIT. A unit file is world-readable by default and is the
 * first thing anyone pastes into a support thread. The forwarded environment is
 * an ALLOWLIST, not a filter: a key that is not on it is refused at render time,
 * so `ANTHROPIC_API_KEY`, a `stwin_…` token or anything else cannot ride in by
 * being present in the installing shell. The CLI credential lives in the store
 * `MORNING_CREDENTIAL_STORE` names (on Linux: a 0600 file under ~/.morning),
 * never here.
 *
 * WHAT THIS DOES NOT DO. It does not enable lingering. Without it a user unit
 * stops at logout and does not start at boot, so the box is not "always on" for
 * this worker; `loginctl enable-linger` needs root, and this command never asks
 * for root. It reports what `loginctl` says instead (`linger`), and says so.
 */

/**
 * Keys the unit may carry beyond PATH/HOME/NO_COLOR. Posture, never credentials.
 *
 * MORNING_HOME (added 2026-10-07) is a DIRECTORY NAME, not a secret: the unit
 * already carries HOME, and MORNING_HOME says the same kind of thing — where
 * morning's state lives. Without it a unit installed under MORNING_HOME put on
 * shift a worker that read $HOME/.morning: a different link, or none. Its value
 * is held to what lib/paths.js morningHome() accepts (absolute, outside any git
 * repository) at render time, and it passes the same credential-value check as
 * every other forwarded value. The credential stays in the store.
 */
export const SYSTEMD_FORWARDABLE_ENV = Object.freeze([
  "MORNING_CREDENTIAL_STORE",
  "MORNING_HOME",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT",
  "STWIN_PARTICIPANT_SAME_UID",
]);

/** Values that are credentials whatever key they arrive under. */
const SECRET_VALUE_PATTERNS = [/sk-ant-[A-Za-z0-9_-]{8,}/, /stwin_[A-Za-z0-9]{16,}/];

export function systemdUnitName(repo) {
  return `${watchAgentLabel(repo)}.service`;
}

/** systemd's own rule for the user search path: $XDG_CONFIG_HOME, else ~/.config. */
export function systemdUserUnitDir({ env = process.env, home = homedir() } = {}) {
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user");
}

export function systemdUnitPath(repo, { unitDir = systemdUserUnitDir() } = {}) {
  return join(unitDir, systemdUnitName(repo));
}

/** The Linux twin of ~/Library/Logs/morning: $XDG_STATE_HOME, else ~/.local/state. */
export function systemdWatchLogPath(repo, { env = process.env, home = homedir() } = {}) {
  return join(env.XDG_STATE_HOME || join(home, ".local", "state"), "morning", `watch-${repoLockKey(repo)}.log`);
}

function systemdRefuseLineBreak(value, what) {
  const v = String(value);
  if (/[\n\r\0]/.test(v)) {
    throw new Error(`${what} contains a line break or NUL — it would end the directive and start a new one; refusing to write the unit`);
  }
  return v;
}

/** One directive value: `%` is systemd's specifier character. */
function systemdPlain(value, what) {
  return systemdRefuseLineBreak(value, what).replace(/%/g, "%%");
}

/** One quoted word: specifiers, `$` expansion, backslashes and quotes all neutralised. */
function systemdQuoted(value, what, { dollar = false } = {}) {
  let v = systemdPlain(value, what).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  if (dollar) v = v.replace(/\$/g, "$$$$");
  return `"${v}"`;
}

function systemdAbsolute(value, what) {
  const v = String(value || "");
  if (!isAbsolute(v)) throw new Error(`${what} must be an absolute path (got ${JSON.stringify(v)})`);
  return v;
}

/**
 * Deterministic given its inputs — no timestamps, no pids — so install can say
 * "unchanged" truthfully, exactly as `renderWatchAgentPlist` does.
 *
 * Throws (rather than writing a unit that does something else) when a value
 * would break out of its directive, a path is relative, a forwarded key is not
 * on the allowlist, or any value looks like a credential.
 */
export function renderSystemdUnit({
  repo,
  node = process.execPath,
  cli = morningCliPath(),
  intervalSec = 15,
  logPath = systemdWatchLogPath(repo),
  path = process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
  home = homedir(),
  env = {},
} = {}) {
  systemdAbsolute(repo, "repo");
  systemdAbsolute(logPath, "log path");
  systemdAbsolute(node, "node");
  systemdAbsolute(cli, "morning CLI");
  const interval = Number(intervalSec);
  if (!Number.isInteger(interval) || interval <= 0) {
    throw new Error(`interval must be a positive whole number of seconds (got ${JSON.stringify(intervalSec)})`);
  }
  for (const key of Object.keys(env)) {
    if (!SYSTEMD_FORWARDABLE_ENV.includes(key)) {
      throw new Error(`refusing to put ${key} in a systemd unit — only ${SYSTEMD_FORWARDABLE_ENV.join(", ")} may be forwarded;`
        + " a unit file is readable by anyone who can read your home, and a credential belongs in the credential store");
    }
  }
  if (Object.hasOwn(env, "MORNING_HOME")) {
    // The one resolver decides, so a unit can never carry a value the worker
    // would refuse at boot (relative, or inside a repository) — or "" , which
    // the worker reads as unset and so as $HOME/.morning.
    const v = String(env.MORNING_HOME ?? "");
    if (v === "") throw new Error("refusing to put an empty MORNING_HOME in a systemd unit — leave it out, and the worker uses $HOME/.morning under the HOME this unit sets");
    if (morningHome({ env: { MORNING_HOME: v } }) !== v) {
      throw new Error(`refusing to put MORNING_HOME=${v} in a systemd unit — it is not the resolved absolute path (${morningHome({ env: { MORNING_HOME: v } })})`);
    }
  }
  const environment = { PATH: servicePath(path, repo), HOME: home, NO_COLOR: "1", ...env };
  for (const [k, v] of Object.entries({ ...environment, repo, logPath, node, cli })) {
    if (SECRET_VALUE_PATTERNS.some((re) => re.test(String(v)))) {
      throw new Error(`refusing to write a systemd unit: the value for ${k} looks like a credential`);
    }
  }
  const exec = [node, cli, "watch", "--repo", repo, "--interval", String(interval)]
    .map((w, i) => systemdQuoted(w, `ExecStart word ${i}`, { dollar: true }))
    .join(" ");
  const envLines = Object.entries(environment)
    .map(([k, v]) => `Environment=${systemdQuoted(`${k}=${v}`, `Environment ${k}`)}`)
    .join("\n");
  return `# Written by \`morning watch install --systemd\`. Remove it with
# \`morning watch uninstall --systemd\` — that also hands back a held claim.
[Unit]
Description=${systemdPlain(`morning worker for ${repo}`, "Description")}
Wants=network-online.target
After=network-online.target
# launchd never gives up on a KeepAlive job; neither does this.
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${systemdPlain(repo, "WorkingDirectory")}
ExecStart=${exec}
${envLines}
Restart=always
# Bounds a restart storm, as ThrottleInterval 30 does for launchd.
RestartSec=30
# SIGTERM reaches the worker alone; its handler releases the claim. 60s, as
# ExitTimeOut 60 in the launchd agent, before anything left is killed.
KillSignal=SIGTERM
KillMode=mixed
TimeoutStopSec=60
StandardOutput=append:${systemdPlain(logPath, "StandardOutput")}
StandardError=append:${systemdPlain(logPath, "StandardError")}

[Install]
WantedBy=default.target
`;
}

function defaultSystemctl(args) {
  const r = spawnSync("systemctl", args, { encoding: "utf8", timeout: 15_000 });
  return {
    status: r.status ?? 1,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    ok: r.status === 0,
    unavailable: Boolean(r.error),
  };
}

function defaultLoginctl(args) {
  const r = spawnSync("loginctl", args, { encoding: "utf8", timeout: 5_000 });
  return {
    status: r.status ?? 1,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    ok: r.status === 0,
    unavailable: Boolean(r.error),
  };
}

export function systemdPlatformRefusal(platform) {
  if (platform === "linux") return null;
  return platform === "darwin"
    ? "--systemd is for Linux; this machine is darwin (macOS), where the supervisor is launchd — run `morning watch install` without --systemd"
    : `--systemd needs Linux with systemd; this machine is ${platform}`;
}

function parseSystemctlShow(stdout) {
  const out = {};
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/**
 * Is a systemd-supervised worker on shift for this repo RIGHT NOW? The same
 * ladder as `watchAgentStatus`: the unit file is an intention, systemctl is the
 * supervisor's claim, kill(pid, 0) is the kernel's answer. `systemctl` that
 * cannot be run is UNKNOWN (`systemctl_unavailable`), never "not running".
 */
export function systemdUnitStatus({
  repo,
  systemctl = defaultSystemctl,
  unitDir = systemdUserUnitDir(),
  logPath = systemdWatchLogPath(repo),
} = {}) {
  const unit = systemdUnitName(repo);
  const unitPath = systemdUnitPath(repo, { unitDir });
  const installed = existsSync(unitPath);
  const shown = systemctl(["--user", "show", unit, "--property=LoadState,ActiveState,SubState,MainPID,UnitFileState"]);
  let props = {};
  let evidence;
  if (shown.unavailable) {
    evidence = "systemctl could not be run on this machine";
  } else if (!shown.ok) {
    evidence = `systemctl --user show ${unit} exited ${shown.status}: ${(shown.stderr || shown.stdout || "").trim() || "no output"}`;
  } else {
    props = parseSystemctlShow(shown.stdout);
    evidence = `systemctl --user show ${unit} · ${props.ActiveState || "?"}/${props.SubState || "?"}`;
  }
  const mainPid = Number(props.MainPID);
  const pid = Number.isFinite(mainPid) && mainPid > 0 ? mainPid : null;
  const beat = readWatchHeartbeat(repo);
  const claim = loadCloudState(repo);
  return {
    repo,
    unit,
    unit_path: unitPath,
    log: logPath,
    log_exists: existsSync(logPath),
    installed,
    loaded: props.LoadState === "loaded",
    enabled: props.UnitFileState === "enabled",
    active_state: props.ActiveState || null,
    pid,
    running: props.ActiveState === "active" && pidAlive(pid),
    evidence,
    systemctl_unavailable: Boolean(shown.unavailable),
    last_cycle_at: beat?.at || null,
    last_cycle_phase: beat?.phase || null,
    heartbeat_pid: beat?.pid ?? null,
    last_claim_at: claim?.claimed_at || null,
    last_claim_mission: claim?.mission_id || null,
    claim_open: Boolean(claim?.claimed && claim?.claim_token && !claim?.closed),
  };
}

/**
 * Does this user's systemd manager outlive their login? `true`/`false` from
 * loginctl, or `null` when loginctl could not say — never a guessed `false`.
 */
export function systemdLinger({ loginctl = defaultLoginctl, user = userInfo().username } = {}) {
  const r = loginctl(["show-user", user, "--property=Linger", "--value"]);
  if (r.unavailable || !r.ok) return null;
  const v = String(r.stdout || "").trim();
  return v === "yes" ? true : v === "no" ? false : null;
}

/** Block, up to `budgetMs`, for systemd to fork the worker. Waits for the truth; never assumes it. */
function settleSystemdUntilRunning(opts, { budgetMs = 3_000, stepMs = 150 } = {}) {
  const deadline = Date.now() + budgetMs;
  let s = systemdUnitStatus(opts);
  while (!s.running && Date.now() < deadline) {
    sleepSync(stepMs);
    s = systemdUnitStatus(opts);
  }
  return s;
}

/**
 * `morning watch install --systemd`. Idempotent, target-checked and
 * refusal-shaped exactly like `installWatchAgent`: `target` travels on every
 * result, `enforceTarget` refuses an implausible one, and a second install of
 * an identical unit with a live worker writes nothing and restarts nothing.
 */
export function installSystemdWatchUnit({
  repo,
  intervalSec = 15,
  systemctl = defaultSystemctl,
  loginctl = defaultLoginctl,
  platform = process.platform,
  unitDir = systemdUserUnitDir(),
  logPath = systemdWatchLogPath(repo),
  enforceTarget = false,
  namedRepo = false,
  force = false,
  target = null,
  settle = {},
  ...render
} = {}) {
  const unit = systemdUnitName(repo);
  const unitPath = systemdUnitPath(repo, { unitDir });
  const base = { unit, unit_path: unitPath, log: logPath };

  const refusal = systemdPlatformRefusal(platform);
  if (refusal) return { ok: false, action: "refused", changed: false, ...base, target, error: refusal };

  if (systemctl === defaultSystemctl) {
    const fenced = supervisorHomeRefusal("systemd", render.env);
    if (fenced) return { ok: false, action: "refused", fenced: true, changed: false, ...base, target, error: fenced };
  }

  const t = target || assessWatchTarget(repo);
  if (enforceTarget && !force && t.verdict !== "workable") {
    const blocking = t.verdict === "refuse" || !namedRepo;
    if (blocking) {
      return {
        ok: false,
        action: "refused",
        changed: false,
        ...base,
        target: t,
        error: t.verdict === "refuse"
          ? `refusing to put a worker on shift at ${t.repo}`
          : `${t.repo} is where you are standing, not a target you named`,
      };
    }
  }

  let desired;
  try {
    desired = renderSystemdUnit({ repo: resolve(repo), intervalSec, logPath, ...render });
  } catch (e) {
    return { ok: false, action: "refused", changed: false, ...base, target: t, error: e.message || String(e) };
  }
  const current = readFileOrNull(unitPath);
  const statusOpts = { repo, systemctl, unitDir, logPath };
  const before = systemdUnitStatus(statusOpts);
  const linger = systemdLinger({ loginctl });

  if (current === desired && before.running) {
    return {
      ok: true,
      action: "unchanged",
      changed: false,
      ...base,
      target: t,
      linger,
      pid: before.pid,
      detail: `already on shift (pid ${before.pid})`,
    };
  }

  try {
    mkdirSync(unitDir, { recursive: true });
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(unitPath, desired);
  } catch (e) {
    return { ok: false, action: "failed", changed: false, ...base, target: t, error: `cannot write ${unitPath}: ${e.message || e}` };
  }

  const steps = [
    ["--user", "daemon-reload"],
    ["--user", "enable", unit],
    // restart = start when stopped, and pick up a changed unit when running.
    ["--user", "restart", unit],
  ];
  for (const args of steps) {
    const r = systemctl(args);
    if (!r.ok) {
      return {
        ok: false,
        action: "failed",
        changed: true,
        ...base,
        target: t,
        linger,
        error: r.unavailable
          ? `systemctl could not be run — ${unitPath} is written, and nothing started it`
          : `systemctl ${args.join(" ")} exited ${r.status}: ${(r.stderr || r.stdout || "").trim() || "no output"}`
            + ` — ${unitPath} is written`,
      };
    }
  }

  const after = settleSystemdUntilRunning(statusOpts, settle);
  return {
    ok: after.loaded || after.running,
    action: current === null ? "installed" : (current === desired ? "reloaded" : "updated"),
    changed: true,
    ...base,
    target: t,
    linger,
    pid: after.pid,
    running: after.running,
    detail: after.running
      ? `on shift (pid ${after.pid})`
      : `started but no live process yet — ${after.evidence}. Read ${logPath}`,
  };
}

/**
 * `morning watch uninstall --systemd`. Same order as `uninstallWatchAgent`, and
 * for the same reason: stop first (SIGTERM — the worker releases its own
 * claim), THEN hand back whatever is still held, then remove the unit.
 */
export async function uninstallSystemdWatchUnit({
  repo,
  systemctl = defaultSystemctl,
  platform = process.platform,
  unitDir = systemdUserUnitDir(),
  logPath = systemdWatchLogPath(repo),
} = {}) {
  const unit = systemdUnitName(repo);
  const unitPath = systemdUnitPath(repo, { unitDir });
  const refusal = systemdPlatformRefusal(platform);
  if (refusal) return { ok: false, action: "refused", changed: false, unit, unit_path: unitPath, error: refusal };

  const statusOpts = { repo, systemctl, unitDir, logPath };
  const before = systemdUnitStatus(statusOpts);
  if (before.installed || before.loaded) systemctl(["--user", "disable", "--now", unit]);

  let released = null;
  if (openClaim(repo)) {
    released = await releaseIfStranded(repo, "worker uninstalled — returning the lease to the queue");
  }

  let removed = false;
  if (existsSync(unitPath)) {
    try {
      unlinkSync(unitPath);
      removed = true;
    } catch (e) {
      return { ok: false, action: "failed", unit, unit_path: unitPath, error: `cannot remove ${unitPath}: ${e.message || e}`, released };
    }
    systemctl(["--user", "daemon-reload"]);
  }

  const after = systemdUnitStatus(statusOpts);
  return {
    ok: !after.installed && !after.running,
    action: removed || before.loaded ? "removed" : "absent",
    changed: removed || before.loaded,
    unit,
    unit_path: unitPath,
    log: logPath,
    released,
    still_running: after.running ? after.pid : null,
    detail: removed || before.loaded
      ? "worker off shift; unit removed"
      : "no systemd worker was installed for this repo",
  };
}

/**
 * The worker's row in `morning doctor`.
 *
 * Every state below is read from launchd, the kernel and the heartbeat — never
 * from the fact that a plist was written. The state that matters most is the
 * fourth: INSTALLED AND NOT RUNNING. That is the invisible gap, and it is a
 * warning, not a tick.
 */
export function workerChecks(repo = process.cwd(), {
  launchctl = defaultLaunchctl,
  platform = process.platform,
  agents = null,
  /** Linux only: `{ unitDir, systemctl }` — where `morning watch install --systemd` writes, and how to ask systemd. */
  systemd = {},
} = {}) {
  const s = watchAgentStatus({ repo, launchctl });
  const checks = [];
  const INSTALL = "morning watch install   (then: morning doctor)";
  /* ZERO extra subprocesses. `probe: false` derives liveness from the beat the
   * worker wrote plus kill(pid,0); `probeGit: false` keeps `doctor` from
   * shelling git into every repository on the machine to answer a diagnostic.
   * `doctorAll` stays at exactly the 1–2 `launchctl` spawns it already cost. */
  const all = agents || (platform === "darwin"
    ? listWatchAgents({ probe: false, probeGit: false })
    : []);

  /* `morning watch install` is launchd, and launchd is macOS. Telling a Linux
   * operator to run a command that will refuse them is worse than saying
   * nothing: it reads as "you forgot a step" when the step does not exist here.
   * The exposure is identical on every platform, so the finding stays — only
   * the remedy changes. UNKNOWN stays UNKNOWN: if launchctl itself could not be
   * reached on a Mac, we do not know whether a worker is on shift, and we say
   * that rather than reporting the absence we happened to observe. */
  if (platform !== "darwin") {
    /* NO SUPERVISOR TO ASK. On a Mac, `running` is derived from the pid launchd
     * reports; here nobody reports one, so `s.running` is false for every
     * worker — including one that is alive. The heartbeat's own pid is the one
     * statement this platform has, and the kernel can still be asked about it
     * (kill(pid, 0), the same `pidAlive` the Mac branch uses on launchd's pid).
     * Its provenance is named in the detail: a heartbeat's word, not a
     * supervisor's.
     *
     * Every check the macOS branch emits is emitted here too, each with the
     * verdict this platform can honestly give. Until 2026-09-17 this branch
     * returned after "Worker on shift" + "Worker last claim", so "Worker
     * heartbeat", "Worker log size" and "Worker code age" did not exist on Linux
     * at all — and a doctor that answers a question on one platform and does
     * not ask it on another has not failed the check, it has lost it (rule 11). */
    const beatPid = s.heartbeat_pid;
    let alive = pidAlive(beatPid);
    /* A SUPERVISOR THERE IS TO ASK. `morning watch install --systemd` writes a
     * user unit; when that file exists, systemd is asked — and its MainPID is
     * asked of the kernel — exactly as launchd is on a Mac. Only when the unit
     * file is present is systemctl spawned at all, so a Linux box with no unit
     * (and this suite, on any OS) costs no subprocess here. */
    const unitDir = systemd.unitDir || systemdUserUnitDir();
    const sd = platform === "linux" && existsSync(systemdUnitPath(repo, { unitDir }))
      ? systemdUnitStatus({ repo, unitDir, ...(systemd.systemctl ? { systemctl: systemd.systemctl } : {}) })
      : null;
    let pidForDerived = alive ? beatPid : null;
    let evidenceForDerived = null;
    if (sd && sd.running) {
      alive = true;
      pidForDerived = sd.pid;
      evidenceForDerived = `${sd.evidence} · pid ${sd.pid} answers kill(0)`;
      checks.push({
        name: "Worker on shift",
        ok: true,
        state: "pass",
        required: false,
        detail: `${sd.unit} · pid ${sd.pid} alive · ${sd.evidence}`,
      });
    } else if (sd) {
      checks.push({
        name: "Worker on shift",
        ok: false,
        state: "warn",
        required: false,
        detail: sd.systemctl_unavailable
          ? `UNKNOWN — ${sd.unit_path} is installed, but systemctl could not be run, so whether a worker is on shift`
            + " cannot be determined from here. A unit on disk is an intention, not a worker."
          : `${sd.unit} is installed but NO LIVE PROCESS is running it · ${sd.evidence}`,
        fix: `read ${sd.log}, then: systemctl --user restart ${sd.unit}`,
      });
    } else {
      checks.push({
        name: "Worker on shift",
        ok: false,
        state: "warn",
        required: false,
        detail: `no supervised worker — \`morning watch\` runs only while a terminal window is open,`
          + ` and \`morning watch install\` is macOS/launchd only (this machine is ${platform})`
          + (platform === "linux"
            ? " · no systemd unit for this repo either (one command writes it: `morning watch install --systemd`)"
            : "")
          + (alive
            ? ` · a \`morning watch\` process IS alive right now (pid ${beatPid}, from its heartbeat), unsupervised — nothing restarts it if it dies`
            : ""),
        fix: "keep `morning watch` under your own supervisor (systemd unit, container restart policy, tmux)",
      });
    }
    const derived = {
      ...s,
      running: alive,
      pid: pidForDerived,
      evidence: (evidenceForDerived || alive)
        ? (evidenceForDerived || `heartbeat pid ${beatPid} answers kill(0)`)
        : (beatPid ? `heartbeat pid ${beatPid} is gone` : "no heartbeat, so no pid to ask about"),
    };
    return checks.concat(
      heartbeatChecks(derived, workerRemedies(platform, s)),
      targetChecks(all),
      logCheck(s, { platform }),
      claimCheck(s),
      codeAgeCheck(derived, { platform }),
    );
  }

  if (s.launchctl_unavailable) {
    checks.push({
      name: "Worker on shift",
      ok: false,
      state: "warn",
      required: false,
      detail: `UNKNOWN — launchctl could not be run on this machine (${s.evidence}), so whether a worker`
        + " is on shift cannot be determined from here. A plist on disk is an intention, not a worker.",
      fix: `run: launchctl print ${guiTarget(watchAgentLabel(repo))}`,
    });
    return checks.concat(claimCheck(s));
  }

  /* NOT ASKED is not NOT LOADED. From an isolated home launchd was deliberately
   * left alone (see `watchAgentStatus`), so nothing here observed an absence —
   * and "no launchd worker for this repo" would be exactly that observation,
   * invented. Same shape as launchctl-unavailable: UNKNOWN, never a pass. */
  if (s.launchctl_not_asked) {
    checks.push({
      name: "Worker on shift",
      ok: false,
      state: "skip",
      required: false,
      detail: `UNKNOWN — ${s.evidence}. A plist on disk is an intention, not a worker.`,
      fix: "run `morning doctor` from the account's own home (HOME unset from any temp directory, MORNING_HOME unset)",
    });
    return checks.concat(claimCheck(s));
  }

  if (!s.installed && !s.loaded) {
    /* "No worker for THIS repo" was already the precise answer — and on
     * 2026-08-11 it was precise about the wrong half. A worker WAS on shift;
     * it was pointed at a scratch worktree, and the only way to find that out
     * was PlistBuddy. Where the other workers point belongs in this finding. */
    const elsewhere = all.filter((a) => a.repo && repoLockKey(a.repo) !== repoLockKey(repo));
    checks.push({
      name: "Worker on shift",
      ok: false,
      state: "warn",
      required: false,
      detail: "no launchd worker for this repo — `morning watch` only runs while a terminal window is open,"
        + " so this machine is off shift the moment that window closes"
        + (elsewhere.length
          ? ` · but ${elsewhere.length} morning worker(s) ARE installed on this machine, pointed at: `
            + elsewhere.map((a) => `${a.repo}${a.running === false ? " (no live pid)" : ""}`).join(" · ")
          : ""),
      fix: INSTALL,
    });
  } else if (s.running) {
    checks.push({
      name: "Worker on shift",
      ok: true,
      state: "pass",
      required: false,
      detail: `${s.label} · pid ${s.pid} alive · ${s.evidence}`,
    });
  } else {
    checks.push({
      name: "Worker on shift",
      ok: false,
      state: "warn",
      required: false,
      detail: `${s.label} is ${s.installed ? "installed" : "loaded"} but NO LIVE PROCESS is running it`
        + `${s.pid ? ` (launchd last reported pid ${s.pid}; that pid is gone)` : " (launchd reports no pid)"}`
        + ` · ${s.evidence}`,
      fix: `read ${s.log}, then: morning watch install`,
    });
  }

  /**
   * HOW MANY WORKERS SHARE THIS MACHINE'S ONE CREDENTIAL.
   *
   * On 2026-08-11 two workers were on shift — one on `stwin`, one on a scratch
   * worktree installed by mistake — and between them they emptied
   * `~/.morning/cloud.json` down to a single `last_success_at`. Both polled
   * every 15s, both called `noteCloudSuccess`, both read-modify-wrote one file
   * that `writeFileSync` truncated before filling.
   *
   * That defect is fixed where it lived: the write is atomic and a bookkeeping
   * caller may not rewrite a config it did not read (lib/cloud.js). It is fixed
   * for two workers and for thirty, which is the point — correctness must not
   * depend on how many workers an operator happens to have installed.
   *
   * So this is NOT a warning that something is broken, and it must not read as
   * one. It is the disclosure that was missing: the founder had no way to learn
   * a second worker existed short of `ls ~/Library/LaunchAgents`. `doctor` came
   * closest — it already lists the others, but ONLY in the branch where this
   * repo has no worker of its own, which is exactly the branch the user would not
   * have hit from `stwin`. A machine-scoped fact belongs in every branch.
   *
   * Per-repo labels exist so that several workers ARE supported, and
   * `machineIdFor` gives each a distinct identity to Mission Control
   * (hostname + repo), so the cloud can tell them apart. The one thing they
   * genuinely share is this file and the keychain entry behind it.
   */
  if (all.length > 1) {
    const here = repoLockKey(repo);
    checks.push({
      name: "Workers on this machine",
      ok: true,
      state: "warn",
      required: false,
      detail: `${all.length} morning workers share this machine's single credential`
        + ` (${morningPathForDisplay("cloud.json")} + one keychain entry): `
        + all
          .map((a) => `${a.repo || a.label}${repoLockKey(a.repo || "") === here ? " ← this repo" : ""}`
            + `${a.running === false ? " (no live pid)" : ""}`)
          .join(" · ")
        + " · sharing it is safe (the write is atomic and bookkeeping cannot author the config),"
        + " but a worker you did not mean to install is still claiming missions",
      fix: "if one of these is not a repo you meant to put on shift:"
        + " morning watch uninstall --repo <path>",
    });
  }

  checks.push(...heartbeatChecks(s, workerRemedies(platform, s)));

  return checks.concat(targetChecks(all), logCheck(s, { platform }), claimCheck(s), codeAgeCheck(s, { platform }));
}

/**
 * IS THE WORKER RUNNING THE CODE THAT IS IN THE REPOSITORY?
 *
 * Measured 2026-08-31, and it cost a wrong conclusion before it was. A governed
 * mission fixed a real bug, its test went green, a commit landed — and the cloud
 * recorded INCONCLUSIVE, because the verifier's PASS arrived citing nothing. The
 * obvious reading was that the runtime never carries its evidence. The code does
 * carry it: `mapEventToStep`, run by hand on that mission's own ledger event,
 * produces `results: [{id: "done-when", status: "PASS", …}]`.
 *
 * The worker that ran the mission started 2026-08-29 09:12. The commit that
 * carries evidence to the cloud landed 2026-08-31 15:31. A long-running process
 * keeps the code it was started with, so ten commits to lib/ — including the two
 * that send evidence — had never once executed in production. All three workers on
 * this machine were between one and three days behind, and every worker check
 * above reported them green, because none of them has any notion of a version.
 *
 * "The process is alive" and "the process is running your fix" are different
 * questions, and only the first was ever asked.
 *
 * THE FIRST IMPLEMENTATION COMPARED THE PROCESS START AGAINST THE NEWEST
 * COMMIT touching lib/ or bin/. Two ways that was wrong, and the first is the
 * dangerous direction. FALSE GREEN, measured this session: edit
 * `lib/watch.js` and leave it uncommitted — `git log` never moves, so the
 * check kept reporting `pass`, "started after the newest commit," while the
 * working tree the process would reload on restart already disagreed with
 * what it has loaded. A commit is a git ceremony; loading a stale file is a
 * filesystem fact, and this check exists to catch the fact, not the
 * ceremony. FALSE AMBER, live on this machine: a commit that changed only a
 * `fix:` string and a comment left three workers reporting "1 commit(s)
 * behind" — indistinguishable, by that count alone, from a commit that
 * changed the evidence path itself.
 *
 * THE FIX compares the process start against the mtime of every file
 * actually inside lib/ and bin/, committed or not — a file written after the
 * process started cannot be code that process is running, full stop, and
 * that closes the false green. It does NOT try to decide whether the
 * difference matters: it reports which files changed and, when there is
 * commit history to correlate them with, which commits — and leaves the
 * reader to judge, closing the false amber without inventing a "cosmetic vs
 * material" verdict this check has no way to defend.
 *
 * RULE 11 — what input makes this stop being a check? A `ps`, `git`, or
 * filesystem read that cannot answer. None of them is allowed to produce a
 * pass here: an unanswerable question reports `unknown`/`warn`, because a
 * check that goes green when it learns nothing is the defect it was written
 * to catch.
 *
 * @param {object} s  the per-repo status this check reads `pid`/`running` from
 * @param {{root?: string}} [opts]  `root` defaults to morning's own checkout;
 *   overridable so this can be proved against a throwaway git repo rather
 *   than mutating the real tree it is running from.
 */
export function codeAgeCheck(s, { root = dirname(HERE_DIR), platform = process.platform } = {}) {
  if (!s?.running || !s.pid) return [];
  const name = "Worker code age";
  const RESTART = platform === "darwin"
    ? "morning watch uninstall --repo <path> && morning watch install --repo <path>"
    : "restart `morning watch` under its supervisor (there is no launchd here)";

  const started = processStartMs(s.pid);
  if (!Number.isFinite(started)) {
    return [{
      name,
      ok: false,
      state: "warn",
      required: false,
      detail: `could not read when pid ${s.pid} started, so it is UNKNOWN whether it runs current code`,
      fix: `restart the worker if in doubt: ${RESTART}`,
    }];
  }

  const files = listSourceFiles(root, ["lib", "bin"]);
  if (files === null) {
    return [{
      name,
      ok: false,
      state: "warn",
      required: false,
      detail: "could not read morning's lib/ or bin/ directory, so the comparison is UNKNOWN",
      fix: `restart the worker if in doubt: ${RESTART}`,
    }];
  }

  // THE SAFETY-CRITICAL COMPARISON: a file whose own mtime is newer than the
  // process start cannot be code that process loaded — committed, staged, or
  // still sitting dirty in the working tree makes no difference here.
  const changed = files
    .filter((f) => f.mtimeMs > started)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (changed.length === 0) {
    return [{
      name,
      ok: true,
      state: "pass",
      required: false,
      detail: `pid ${s.pid} started after every file currently in lib/ and bin/`,
    }];
  }

  // ACTIONABLE, NEVER CLASSIFIED: name the files, and the commits when there
  // are any to correlate — no attempt to call any of it "cosmetic". See header.
  const since = new Date(started).toISOString();
  const behind = gitIn(root, ["log", "--since", since, "--oneline", "--", "lib", "bin"]);
  const commits = behind ? behind.split("\n").filter(Boolean) : [];
  const dirty = dirtyPaths(root, ["lib", "bin"]);

  const shown = changed.slice(0, 8).map((f) => {
    const rel = relative(root, f.path);
    return dirty.has(rel) ? `${rel} (uncommitted)` : rel;
  });
  const moreCount = changed.length - shown.length;

  return [{
    name,
    ok: false,
    state: "warn",
    required: false,
    detail:
      `pid ${s.pid} is running code older than ${changed.length} file(s) now in lib/ or bin/: `
      + shown.join(", ")
      + (moreCount > 0 ? `, +${moreCount} more` : "")
      + (commits.length
        ? ` · ${commits.length} commit(s) since it started: ${commits.slice(0, 5).join(" · ")}${commits.length > 5 ? " …" : ""}`
        : " · none of this is committed yet")
      + ". It is running the code it was started with, not the code on disk.",
    /* `install` ALONE DOES NOT DO THIS, measured 2026-08-31. Run against a repo
     * whose worker is already up, it prints "✓ worker updated — on shift (pid
     * 86955)" and leaves that same process, started a day earlier, running the
     * same old code. The word "updated" is the problem: nothing was. Only
     * `uninstall` first actually replaces the process, so the remedy names both.
     * A fix line that does not fix is worse than none, because it is tried once
     * and believed. */
    fix: `restart it so your fixes reach production: ${RESTART}`
      + (platform === "darwin" ? "  (install alone reports success and changes nothing)" : ""),
  }];
}

/**
 * Every file under `root/<dir>` for each `dir` in `dirNames`, recursively,
 * with its mtime — or `null` when any of it could not be read (Rule 11: an
 * unreadable tree is UNKNOWN, never treated as "no files changed").
 */
function listSourceFiles(root, dirNames) {
  const out = [];
  for (const dirName of dirNames) {
    const found = walkFiles(join(root, dirName));
    if (found === null) return null;
    out.push(...found);
  }
  return out;
}

/**
 * Repo-relative paths `git status --porcelain` reports dirty under the given
 * directories, or an empty set when git cannot answer.
 *
 * Deliberately NOT routed through `gitIn`: that helper `.trim()`s the whole
 * blob, which eats the leading status space of the FIRST line only (`porcelain`
 * lines are a fixed two-character code before the path, and the common
 * "modified, not staged" code IS a leading space — " M path") and silently
 * shifted that one path's slice by one character. `git log --oneline` output
 * never starts with whitespace, so `gitIn` stays correct for that call; status
 * output does, so it gets its own untrimmed reader.
 */
function dirtyPaths(root, dirNames) {
  let raw;
  try {
    raw = git(root, ["status", "--porcelain", "--", ...dirNames], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return new Set();
  }
  const out = new Set();
  for (const line of raw.split("\n")) {
    if (line.length < 4) continue;
    out.add(line.slice(3).trim());
  }
  return out;
}

function walkFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const out = [];
  for (const ent of entries) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) {
      const sub = walkFiles(p);
      if (sub === null) return null;
      out.push(...sub);
    } else if (ent.isFile()) {
      try {
        out.push({ path: p, mtimeMs: statSync(p).mtimeMs });
      } catch {
        return null;
      }
    }
  }
  return out;
}

/**
 * `/proc/<pid>/stat` field 22 (starttime, in clock ticks since boot) plus a
 * freshly-read `/proc/uptime`, giving sub-second, locale-independent process
 * start on Linux — PROBED by actually reading both files, never assumed from
 * `process.platform`, so it refuses (returns NaN) the instant either file is
 * absent or unparsable, which is what already happens on any non-Linux host.
 *
 * MEASURED 2026-09-22, this host: `ps -o lstart=` reports a start time
 * 1.0-2.0s EARLIER than the true spawn time — not the documented whole-second
 * truncation alone (which caps the error under 1s), but a full extra second
 * of drift on top of it, reproduced 20/20 in isolation and matching the ~50%
 * flake this formula was written to close. Anchoring to a FRESHLY read wall
 * clock (`Date.now() - uptime`) rather than `/proc/stat`'s own `btime` is the
 * part that matters: 20/20 follow-up samples against the exact fixture in
 * `test/a-worker-runs-what-is-on-disk.test.js` tracked the true spawn instant
 * to single-digit milliseconds, where the old `ps`-only path had already
 * landed the comparison on the wrong side of zero.
 */
function linuxProcessStartMs(pid) {
  let stat, uptimeRaw;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    uptimeRaw = readFileSync("/proc/uptime", "utf8");
  } catch {
    return NaN; // no /proc here (non-Linux), pid gone, or unreadable — refuse, never guess
  }
  const closeParen = stat.lastIndexOf(")");
  if (closeParen === -1) return NaN;
  // `comm` (field 2) is parenthesised and may itself contain spaces or
  // parens, so every other field is only safe to index from AFTER the last
  // ")" — see proc(5). `rest[19]` is field 22 (starttime) once fields 1-2
  // are consumed by the split above and field 3 (state) becomes index 0.
  const rest = stat.slice(closeParen + 2).split(" ");
  const starttimeTicks = Number(rest[19]);
  const uptimeSec = Number(uptimeRaw.split(" ")[0]);
  if (!Number.isFinite(starttimeTicks) || !Number.isFinite(uptimeSec)) return NaN;
  const bootEpochMs = Date.now() - uptimeSec * 1000;
  return bootEpochMs + (starttimeTicks / linuxClockTicksPerSecond()) * 1000;
}

let cachedClockTicksPerSecond = null;
/** USER_HZ is a hard Linux ABI guarantee (100, on every arch this runs on)
 * since 2.6, so `getconf` here is a courtesy probe, not the source of truth
 * — its failure falls back to the guaranteed value rather than refusing. */
function linuxClockTicksPerSecond() {
  if (cachedClockTicksPerSecond !== null) return cachedClockTicksPerSecond;
  const r = spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" });
  const n = r.status === 0 ? Number((r.stdout || "").trim()) : NaN;
  cachedClockTicksPerSecond = Number.isFinite(n) && n > 0 ? n : 100;
  return cachedClockTicksPerSecond;
}

/**
 * Wall-clock start of a pid, in ms, or NaN when it cannot be read. Tries the
 * precise Linux primitive first and falls back to `ps -o lstart=` — the only
 * option on macOS, where `/proc` does not exist — unchanged from before.
 */
function processStartMs(pid) {
  const linux = linuxProcessStartMs(pid);
  if (Number.isFinite(linux)) return linux;
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout) return NaN;
  const t = Date.parse(r.stdout.trim());
  return Number.isFinite(t) ? t : NaN;
}

function bytesLabel(n) {
  if (!Number.isFinite(n)) return "unknown";
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  if (n < 1024 * 1024 * 1024) return `${Math.round(n / (1024 * 1024))}MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)}GB`;
}

/**
 * The remedy lines that differ by platform and nothing else. On a Mac the
 * worker's log is where launchd put it; anywhere else there is no launchd log
 * and no `morning watch install`, and a fix line naming either would send the
 * operator to a file that does not exist and a command that refuses them.
 */
function workerRemedies(platform, s) {
  if (platform === "darwin") {
    return {
      readLog: `read ${s.log}`,
      watchLog: `watch it work: tail -f ${s.log}`,
      restart: `read ${s.log}, then: morning watch install`,
    };
  }
  const where = `the log of whatever runs \`morning watch\` here (terminal or supervisor — there is no launchd log on ${platform})`;
  return {
    readLog: `read ${where}`,
    watchLog: "watch it work: `morning watch` prints every cycle to the terminal or supervisor that runs it",
    restart: `read ${where}, then restart it under that supervisor`,
  };
}

/**
 * "Worker heartbeat" — the same derivation on every platform. `s.running` is
 * the caller's statement about liveness (launchd's pid on a Mac, the
 * heartbeat's own pid asked of the kernel elsewhere); this function only
 * decides what a beat means given it.
 */
function heartbeatChecks(s, r) {
  const checks = [];
  // Liveness is a different question from existence: a process can be up and
  // wedged. The heartbeat is the only thing that knows it completed a cycle.
  if (!s.last_cycle_at) {
    checks.push({
      name: "Worker heartbeat",
      ok: false,
      state: s.running ? "warn" : "skip",
      required: false,
      detail: s.running
        ? "a worker process is running but has never recorded a completed cycle"
        : "no worker cycle has ever been recorded for this repo",
      fix: r.watchLog,
    });
  } else {
    const ageMin = Math.round((s.last_cycle_age_ms || 0) / 60_000);
    const stale = (s.last_cycle_age_ms || 0) > 10 * 60_000;
    const when = `last cycle ${ageMin}m ago (${s.last_cycle_at}) · phase ${s.last_cycle_phase || "?"}`
      + (s.slept_ms ? ` · was suspended ${Math.round(s.slept_ms / 60_000)}m (sleep/wake)` : "");

    /* MEASURED ON THIS MACHINE while proving the lane: boot the agent out and
     * the heartbeat it wrote a second earlier is still there, still fresh, and
     * this check went green over a worker that no longer existed. A heartbeat is
     * a record of the PAST; only `running` is a statement about now. So a beat
     * whose writer is gone is evidence of when it died — never of liveness. */
    if (!s.running) {
      checks.push({
        name: "Worker heartbeat",
        ok: false,
        state: "warn",
        required: false,
        detail: `${when} — but that was written by a process that is no longer running;`
          + " this is when the worker stopped, not proof that it is working",
        fix: r.restart,
      });
    } else {
      /* MEASURED LIVE, 2026-08-31/09-01: three greens over a worker at a 100%
       * failure rate — `ok: false, consecutive_errors: 24` sat right beside
       * `at` and `phase` in the same JSON this check already opens, and only
       * `at`/`phase` were ever read. "The process is cycling" and "the
       * process is accomplishing anything" are different questions, exactly
       * as `codeAgeCheck`'s header names for "alive" vs "running the fix" —
       * here it is cycling vs succeeding, and only the first was asked.
       *
       * RULE 11, fed every input named in this session's standing rule:
       *   - `consecutive_errors: 24`                  → must not be green (below)
       *   - the field ABSENT from an older heartbeat   → `errorsUnknown`, warn — never zero
       *   - `ok: false` with `consecutive_errors: 0`   → `cycleOk === false` alone fails it
       *   - fresh `at`, long run of failures           → checked BEFORE `stale`,
       *                                                    so freshness cannot outvote it
       *   - an unreadable/absent file                  → the `!s.last_cycle_at` branch above,
       *                                                    already warn/skip, never pass
       */
      const errs = s.last_cycle_consecutive_errors;
      const cycleOk = s.last_cycle_ok;
      const errorsUnknown = errs === null && cycleOk === null;
      const failingRun = cycleOk === false || (errs !== null && errs > 0);

      if (errorsUnknown) {
        checks.push({
          name: "Worker heartbeat",
          ok: false,
          state: "warn",
          required: false,
          detail: `${when} — this heartbeat has no \`ok\`/\`consecutive_errors\` field, so it is `
            + "UNKNOWN whether the worker is accomplishing anything, not merely cycling",
          fix: `${r.readLog}; the worker will write both fields on its next cycle`,
        });
      } else if (failingRun) {
        const count = errs === null ? "an unknown number of" : errs;
        checks.push({
          name: "Worker heartbeat",
          ok: false,
          state: "warn",
          required: false,
          detail: `${when} — ${count} consecutive cycle(s) failed (heartbeat ok: ${cycleOk === false ? "false" : "unknown"})`
            + " — the worker is cycling, not accomplishing anything",
          fix: `${r.readLog} — this worker will refuse to claim further work while its local `
            + "ledger stays occupied (see lib/run.js localLedgerOccupant), but clearing the "
            + "wedge itself is an operator action",
        });
      } else if (stale) {
        checks.push({
          name: "Worker heartbeat",
          ok: false,
          state: "warn",
          required: false,
          detail: when,
          fix: `the worker has not completed a cycle in ${ageMin}m — ${r.readLog}`,
        });
      } else {
        checks.push({
          name: "Worker heartbeat",
          ok: true,
          state: "pass",
          required: false,
          detail: `${when} · 0 consecutive errors`,
        });
      }
    }
  }

  return checks;
}

/**
 * WHERE EVERY WORKER ON THIS MACHINE IS POINTED — one line each, read out of
 * the `--repo` argument in the plist launchd is actually running.
 *
 * This is the check that would have ended 2026-08-11 in one command instead of
 * a PlistBuddy session. A worker whose target is refusable (gone, not a repo,
 * a scratch worktree) is reported as a finding, not as a row in a table.
 */
function targetChecks(all) {
  if (!all.length) return [];
  const bad = all.filter((a) => !a.repo || !a.repo_exists || a.target?.verdict === "refuse");
  const line = (a) => `${a.label.replace(`${WATCH_AGENT_PREFIX}.`, "")} → ${a.repo || "UNKNOWN (no --repo in the plist)"}`
    + (a.repo && !a.repo_exists ? " · THAT DIRECTORY NO LONGER EXISTS" : "")
    + (a.target?.verdict === "refuse" ? ` · ${a.target.findings.find((f) => f.state === "fail")?.detail}` : "")
    + (a.target?.identity_resolved ? ` · announces repo "${a.target.identity}"` : "")
    + (a.running === false ? " · no live pid" : a.running === true ? ` · pid ${a.pid} alive` : "");
  return [{
    name: "Worker targets",
    ok: bad.length === 0,
    state: bad.length ? "warn" : "pass",
    required: false,
    detail: `${all.length} morning worker(s) installed on this machine — ${all.map(line).join(" · ")}`
      + " · full assessment (git identity, working tree): morning watch status",
    ...(bad.length
      ? { fix: "a worker pointed somewhere it cannot work: morning watch uninstall --repo <that path>, then install where the work is" }
      : {}),
  }];
}

/**
 * launchd rotates nothing. Before this lane the only bound on a worker's log
 * was the size of the disk, and the founder finds out when the machine stops.
 */
function logCheck(s, { platform = process.platform } = {}) {
  /* `s.log` is `watchAgentLogPath` — `~/Library/Logs/morning/…`, the path
   * launchd's plist points StandardOutPath at. Only launchd writes it. On any
   * other platform a file there is not this worker's log (a copied home, a
   * leftover, a Mac that once ran the tool), and measuring it would print a
   * green "bounded" row about a log that is not the one `morning watch` is
   * writing — whose real destination is a terminal or supervisor nothing here
   * can see. So off darwin the launchd path is never consulted: the row is the
   * skip the detail below already describes. */
  const total = platform === "darwin" ? s.log_total_bytes : null;
  if (!Number.isFinite(total)) {
    return [{
      name: "Worker log size",
      // A skipped check is never `ok: true` (doctor.js, "Four states, not
      // two"): nothing was measured, and a green boolean on a row nobody
      // measured is the exact failure that rule exists to stop. `state`
      // carries the skip; `required: false` keeps it off the exit code.
      ok: false,
      state: "skip",
      required: false,
      detail: platform === "darwin"
        ? "no worker log on disk yet"
        : `no launchd log on ${platform} — \`morning watch\` writes to the terminal or supervisor that runs it, and nothing here bounds that`,
    }];
  }
  const cap = WATCH_LOG_MAX_BYTES * (WATCH_LOG_KEEP + 1);
  // A live log far past the cap means nothing is rotating it — a worker from
  // before rotation existed, or a rotation that keeps failing.
  const over = Number(s.log_bytes) > WATCH_LOG_MAX_BYTES * 2;
  return [{
    name: "Worker log size",
    ok: !over,
    state: over ? "warn" : "pass",
    required: false,
    detail: `${bytesLabel(total)} across ${s.log} and its rotations`
      + ` · rotates at ${bytesLabel(WATCH_LOG_MAX_BYTES)}, keeps ${WATCH_LOG_KEEP} (bounded ≈ ${bytesLabel(cap)})`
      + (over ? ` — but the LIVE log is ${bytesLabel(s.log_bytes)}, so nothing is rotating it` : ""),
    ...(over ? { fix: `restart the worker so it rotates on its next cycle: ${platform === "darwin" ? "morning watch install" : "restart `morning watch` under its supervisor"}` } : {}),
  }];
}

/**
 * "Last successful claim" — read off the claim record this machine actually
 * wrote, never off the fact that a worker is configured to claim.
 *
 * §38 register, in doctor's existing tone: `no successful cloud call has ever
 * been recorded on this machine` is a finding. So is this one.
 *
 * A THIRD, SMALLER HONESTY BUG lived beside the heartbeat one, in the same
 * production read: `released/closed` printed for a claim that FAILED at
 * `start` and was given back — as if "the cloud accepted our evidence" and
 * "we refused to even attempt this" were the same outcome. `run.js` already
 * distinguishes them (`closed: true` only after a synced close;
 * `released_at` + `release_reason` for a pre-flight give-back) — this reads
 * that distinction instead of collapsing it back into one word.
 */
function claimCheck(s) {
  const outcome = () => {
    if (s.claim_open) return "STILL HELD";
    if (s.last_claim_closed) return `closed${s.last_claim_status ? ` (${s.last_claim_status})` : ""}`;
    if (s.last_claim_released_reason) return `FAILED — released: ${s.last_claim_released_reason}`;
    // Neither `closed` nor `released_at` is set: an outcome this check has
    // no record of, and RULE 11 forbids guessing which one it was.
    return "outcome UNKNOWN (neither closed nor released — read the local claim state)";
  };
  return [{
    name: "Worker last claim",
    ok: Boolean(s.last_claim_at),
    state: s.last_claim_at ? "pass" : "warn",
    required: false,
    detail: s.last_claim_at
      ? `${s.last_claim_mission} claimed ${s.last_claim_at} · ${outcome()}`
      : "no mission has ever been claimed on this machine for this repo",
    ...(s.last_claim_at ? {} : { fix: "start a mission in /os, then: morning watch status" }),
  }];
}

/* ───────────── the management tick, and who is allowed to drive it ─────────────
 *
 * WHY THIS SECTION EXISTS — measured against production, 2026-08-11 ~20:03Z.
 *
 * The Super Agent is the company's management layer and it only thinks when
 * something calls `functions/advance`. Today that something is a GitHub Actions
 * cron, and production read:
 *
 *   management: { state: "stale", last_tick_at: "…18:04:05.228Z",
 *                 age_ms: 7148032, stale_after_ms: 1800000 }
 *
 * — 119 minutes of silence against a 30-minute budget, from a schedule that asks
 * for five. Meanwhile two `morning watch` workers were online on the founder's
 * own machine, authenticated, polling the same backend every 15 seconds. The
 * obvious move is to let the machine we control drive the tick.
 *
 * Session A opened the door this client now uses. The unscoped cron at
 * `POST /api/functions/advance` is still not a machine door. The product clock
 * is the same POST as `sessiontwin/scripts/machine-heartbeat.mjs`:
 *
 *   POST /api/functions/workspace
 *     Authorization: Bearer stsa_…  (SESSIONTWIN_SERVICE_TOKEN, or the linked token)
 *     {"action":"advance","workspace_id":"<this tenant>"}
 *     — no mission_id. That is this-tenant heartbeat, not all-tenants cron.
 *
 * f7f4f3a recorded that this machine may not drive `/functions/advance` and
 * that workspace `advance` was not on the machine allowlist. That measurement
 * is stale: `MACHINE_ALLOWED_ACTIONS` now includes `advance`. This driver
 * POSTs that contract. If the server still refuses, the state is `refused`
 * (or `blind` / `failed`) — never a silent tick, and never "the company is
 * ticking" without the company's own `last_tick_at` moving.
 *
 * F0 still has to mint a service token (`stsa_…`, `workspace:read` + `mission:enqueue`) and keep
 * a linked worker on shift. Missing token or link is BLOCKED-ON-OPS.
 *
 * Four rules, each of which is a defect this repository already paid for once:
 *
 *   ONE DRIVER, NOT N. The repo lock elects one worker per REPOSITORY, which is
 *   the wrong unit here — two workers on two repos hold two repo locks and would
 *   both drive one company. The lease below is keyed by WORKSPACE, lives in the
 *   same `~/.morning/locks` directory, and settles the same way (exclusive
 *   create, a live foreign pid refuses at any age, a dead one is reclaimable).
 *   It elects one process on this machine and claims nothing about other
 *   machines — the server's own per-mission lease is what covers that, and
 *   saying so is the point.
 *
 *   A TICK THAT DID NOT HAPPEN MUST NOT READ AS ONE THAT DID. `management.state`
 *   is derived from `last_tick_at`, so the only evidence that a tick happened is
 *   that the COMPANY'S OWN stamp moved. A 200 from `advance` is not enough: the
 *   driver re-reads the management state and compares, and an answer that did
 *   not move the stamp is `unverified`, never `driven`. Only `driven` writes
 *   anything down, and what it writes is the server's stamp, not our clock.
 *
 *   THE CADENCE IS DERIVED FROM THE BUDGET, NOT FROM THE LOOP. The poll is 15s
 *   because that is how fast a founder wants a mission picked up; the management
 *   budget is `stale_after_ms`, which the server reports about itself. Three
 *   attempts per staleness window (10 minutes against today's 30) leaves room
 *   for two failures before the company reads stale, and is 40× less traffic
 *   than one attempt per poll. If the server does not tell us its budget, we do
 *   not have one: §38, unknown is UNKNOWN, and the driver declines rather than
 *   inventing an interval.
 *
 *   A REFUSAL IS CONFIRMED, NEVER ASSUMED — and then it STOPS. Same rule
 *   `AUTH_FAILURES_BEFORE_REVOKE` set in cloud.js for the same reason: one "no"
 *   can be a bad minute. Two of the same shape mean this machine may not drive
 *   the management layer, and the driver stops calling and starts saying so.
 *   Failures that are not permission answers (timeouts, 5xx) never reach that
 *   counter — a rate limit is not a revocation, one layer up. And the stop is
 *   about ONE credential for ONE window: it is bound to a digest of the token
 *   it judged, expires after one staleness budget, and any `driven` result
 *   clears it (see `confirmedRefusalLatch`). Unbound, it outlived a forced
 *   tick that drove the company and a re-link with a fresh token.
 */

/** Three attempts inside one staleness window: two may fail and one still lands. */
export const MANAGEMENT_ATTEMPTS_PER_WINDOW = 3;

/** One "no" can be a bad minute; two of the same shape is an answer. */
export const MANAGEMENT_REFUSALS_BEFORE_CONFIRMED = 2;

/**
 * AND THE TWO MUST BE NEAR EACH OTHER — measured tonight, 2026-08-11.
 *
 * At 20:24:00Z, `workspace` answered a service-account read with:
 *
 *   HTTP 401 {"error":"Unauthorized — service-account token rejected",
 *             "reason":"unknown_token"}
 *
 * `unknown_token` is the reason a REVOKED credential gets: the row's hash is
 * dropped on revoke precisely so the lookup can no longer match. At 20:25:18Z
 * the same token on the same endpoint answered HTTP 200. Seventy-eight seconds.
 * Nothing was revoked and nothing was re-issued — this is the platform's
 * documented habit of dressing load up as a credential verdict (cloud.js,
 * AUTH_FAILURES_BEFORE_REVOKE, same host, same evening), now with a structured
 * `reason` field that is wrong with confidence.
 *
 * The first draft of this counter had no window, so two such minutes a month
 * apart would have retired the driver permanently on the strength of two lies.
 * `AUTH_FAILURE_WINDOW_MS` learned this one layer down; here the window is not
 * typed but DERIVED — one staleness budget, which is exactly the span in which
 * `MANAGEMENT_ATTEMPTS_PER_WINDOW` attempts happen. And when no budget has been
 * measured there is no window, so nothing is ever confirmed: §38, an unbounded
 * window is not a wide window, it is no window.
 */
export function managementRefusalWindowMs(staleAfterMs) {
  const n = Number(staleAfterMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

/**
 * How often this machine may attempt a management tick, derived from the
 * server's own staleness budget. Never from `intervalMs` — the poll interval is
 * about picking up missions and has nothing to say about how often a company
 * needs to think.
 *
 * A budget that is not a positive finite number is not a loose budget, it is no
 * budget at all: `null` means UNKNOWN and every caller must decline on it.
 */
export function managementCadenceMs(staleAfterMs) {
  const n = Number(staleAfterMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n / MANAGEMENT_ATTEMPTS_PER_WINDOW) || null;
}

/** ~/.morning/management — the journal, beside the locks and the claims. */
function managementStateDir() {
  return join(morningHome(), "management");
}

function workspaceKey(workspaceId) {
  return String(workspaceId || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "default";
}

/** What this machine has actually observed about the management layer. */
export function managementJournalPath(workspaceId) {
  return join(managementStateDir(), `${workspaceKey(workspaceId)}.json`);
}

/**
 * The single-driver lease, keyed by workspace and stored where every other
 * durable lock on this machine already lives. Not in a repo: the company is not
 * one of the repositories, and `.stwin/` is the directory an operator archives.
 */
export function managementLeasePath(workspaceId) {
  return join(morningHome(), "locks", `management-${workspaceKey(workspaceId)}.lock`);
}

function readJsonOrNull(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function readManagementJournal(workspaceId) {
  return readJsonOrNull(managementJournalPath(workspaceId)) || {};
}

function patchManagementJournal(workspaceId, patch) {
  const dir = managementStateDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next = { ...readManagementJournal(workspaceId), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
  writeFileSync(managementJournalPath(workspaceId), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}

/**
 * Take the right to drive this workspace's tick, or say who has it.
 *
 * Deliberately the same discipline as `acquireRepoLock`, not a second one: a
 * live foreign pid refuses at any age (a worker legitimately runs for days), a
 * dead or corrupt holder is reclaimable, and the create is exclusive so two
 * simultaneous acquirers cannot both believe they won.
 */
export function acquireManagementLease(workspaceId, { pid = process.pid, nowMs = Date.now() } = {}) {
  const p = managementLeasePath(workspaceId);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const payload = {
    pid,
    /* WHO the holder is, not only its number (audit F75, the repo lock's fix,
     * which this lease did not get). Only for this process: the identity is
     * read from the kernel about `process.pid`, and stamping it onto another
     * pid would make that pid's own lease look like a stranger's. */
    ...(pid === process.pid ? selfIdentity() : {}),
    workspace_id: String(workspaceId || ""),
    acquired_at: new Date(nowMs).toISOString(),
  };

  // Same discipline as `acquireRepoLock`, and now the same CODE — `claimLockExclusive`
  // rather than a second copy of it. The copy is how this function inherited the
  // defect it was measured to have: it read the holder, then unlinked the lease
  // file unconditionally, then created it exclusively. The unlink is what
  // defeated the exclusive create, because between the read and it another
  // worker can take the lease, and deleting a live worker's lease file lets the
  // next one straight in. Measured on an isolated extraction: 8 concurrent
  // acquirers, 10 of 10 rounds double-granted, up to 4 workers at once each
  // believing it was the sole driver of the workspace tick — against a docblock
  // promising that "two simultaneous acquirers cannot both believe they won".
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (claimLockExclusive(p, payload)) return { ok: true, path: p };

    const raw = (() => { try { return readFileSync(p, "utf8"); } catch { return null; } })();
    /* Parse the bytes that were READ — never read the file a second time. A
     * second read is a second look at a file another worker gives back every
     * tick: if it releases between the two, `raw` is its valid record and the
     * second read is ENOENT, and the refusal below then called a lease
     * "unreadable (no pid in it)" and told the operator to delete a file that
     * was not there (measured 2026-09-24: 3 workers looping acquire/release,
     * 2 such refusals, an empty lock directory afterwards). `acquireRepoLock`
     * assesses the bytes it read, and so does this. */
    const now = raw === null ? null : (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (now?.pid === pid) {
      /* Already ours: this worker re-taking its own lease, not a second grant.
       *
       * ATOMIC, and that word is load-bearing. This line was
       * `writeFileSync(p, …)` — truncate, then write — which is the SAME shape,
       * in the same docblock's "same discipline as acquireRepoLock", that was
       * measured on the repo lock on 2026-09-17 handing a live holder's lock to
       * a contender 5406 times out of 12876 attempts: a reader that lands
       * between the truncate and the write sees a lease file that exists, names
       * nobody, and therefore looks like a dead driver. The discipline being the
       * same is exactly why the defect was here too, so the fix is the same code
       * (`writeLockAtomic`) and not a second copy of the idea. */
      writeLockAtomic(p, payload);
      return { ok: true, path: p };
    }
    /* A live pid is the holder only if it is provably the SAME process that
     * wrote the lease. A worker that died with the machine mid-tick leaves its
     * pid here; after the reboot any process handed that pid (EPERM counts as
     * alive, so any user's) kept every worker in the workspace from driving
     * the tick, silently, for as long as it lived
     * (test/a-management-lease-held-by-a-reused-pid-is-not-held.test.js).
     * `reclaimDeadLock` below re-reads the bytes and judges them with the
     * repo lock's `holderAlive`, the same identity check. */
    if (now?.pid && pidAlive(now.pid) && !provablyAnotherProcess(now)) {
      return { ok: false, pid: now.pid, error: `another worker drives the management tick (pid ${now.pid})` };
    }
    /* A lease file that exists and names no pid says nothing about whether a
     * driver is alive, so it is refused by name rather than reclaimed — and
     * rather than reported as a race that did not happen (§38).
     *
     * Refused WHILE it could be a write in progress, not for ever: the same
     * `UNREADABLE_LOCK_STALE_MS` bound `acquireRepoLock` applies, through the
     * same `reclaimDeadLock` gate and byte-for-byte re-read. This branch used to
     * return before reaching that bound, so a zero-byte lease left by the
     * pre-merge truncating refresh stopped every worker in the workspace from
     * driving the tick for good. `unreadable: true` is what lets the caller put
     * the file's name in front of the operator instead of filing it as a
     * healthy sibling holding the lease. */
    if (raw !== null && !now?.pid && !staleEnoughToReclaim(p)) {
      return {
        ok: false,
        unreadable: true,
        error: `management lease ${p} is unreadable (no pid in it) — refusing to assume its driver died;`
          + ` it is cleared automatically once it has sat unchanged for ${UNREADABLE_LOCK_STALE_MS / 60_000} minutes,`
          + " or remove it by hand once you have checked no `morning watch` is driving this workspace",
      };
    }
    if (!reclaimDeadLock(p, raw)) {
      return { ok: false, error: "management lease race — another process acquired" };
    }
  }
  return { ok: false, error: "management lease race — another process acquired" };
}

/** Give it back. Never releases a lease this process does not hold. */
export function releaseManagementLease(workspaceId, { pid = process.pid } = {}) {
  const p = managementLeasePath(workspaceId);
  const prior = readJsonOrNull(p);
  if (prior && prior.pid !== pid) return { ok: false, pid: prior.pid };
  try {
    unlinkSync(p);
  } catch {
    /* already gone */
  }
  return { ok: true };
}

/**
 * WHAT KIND OF "NO" IS THIS — the management-layer half of the same question
 * `classifyCloudRefusal` answers for the mission API.
 *
 * A permission answer (401/403) is the server telling us who we are, and it is
 * the only shape that counts toward a confirmed refusal. A 5xx is the platform
 * being unwell — this platform is documented, in cloud.js, to express a rate
 * limit as a 500 — and a timeout is no answer at all. Neither is evidence about
 * authority, so neither may retire the attempt.
 */
function isPermissionAnswer(status) {
  return status === 401 || status === 403;
}

async function postJson(fetchImpl, url, token, body, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { ok: false, status: null, error: err?.message || String(err), transport: true };
  }
  let data = {};
  let bodyError = null;
  try {
    data = await res.json();
  } catch (err) {
    bodyError = err?.message || String(err);
  }
  if (!res.ok) {
    return { ok: false, status: res.status, error: data?.error || res.statusText || `HTTP ${res.status}`, data };
  }
  if (bodyError) {
    // A 2xx whose body we could not read is not a success — rule 11, and the
    // same call cloud.js's `report` makes one layer down.
    return { ok: false, status: res.status, error: `unreadable body: ${bodyError}`, unreadable: true };
  }
  return { ok: true, status: res.status, data };
}

/**
 * Session A machine-heartbeat contract — same POST as
 * `sessiontwin/scripts/machine-heartbeat.mjs`. Never `mission_id`. Never the
 * unscoped `/functions/advance` cron.
 */
export function machineAdvanceRequest({ apiBase, workspaceId, token }) {
  const base = String(apiBase || "").replace(/\/$/, "");
  return {
    url: `${base}/workspace`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: { action: "advance", workspace_id: String(workspaceId || "") },
  };
}

/**
 * launchd does not inherit a shell profile. Fill missing keys from the
 * operator's `~/.morning/sessiontwin-service.env` so the company clock is
 * not BLOCKED-ON-OPS when the Keychain-linked token is briefly unreadable.
 * Never overwrites a key the process already has. Never logs values.
 *
 * NEVER IN HOSTED MODE, ANY KEY (audit v2 M8, second verifier round). A hosted
 * worker is given its whole environment by whoever started it, and has no
 * launchd to make up for; its MORNING_HOME is the state volume, which in the
 * worker image is the `node` user's — and the participant runs as `node`. Read
 * there, this file was a door from the participant into the worker's own
 * environment: a planted `MORNING_API_BASE` (unset in deploy/README's
 * `docker run`) repointed the plane pin on the next tick, and the next call
 * handed the participant's plane `Authorization: Bearer stsa_…`; a planted
 * `SESSIONTWIN_SERVICE_TOKEN` was presented as this machine's credential. So
 * a hosted process fills nothing, and says why. Hosted-ness is the PROCESS's
 * (bin/morning.js sets it before any command), so either environment saying
 * so is enough — a caller passing a fresh object cannot turn the skip off.
 *
 * NEVER SESSIONTWIN_WORKER_TOKEN (HOSTED_TOKEN_ENV), hosted or not (audit
 * morning-control-hosted-token-refill; hand-ports of morning f33daf4 and
 * 9b3a1ca, 2026-11-20). M8 above covers a process that is hosted when this
 * runs. It does not cover one that is NOT: there every key was filled, the
 * bearer included, and every child that spreads process.env inherited the
 * credential that reports on its own mission. The bearer comes from the
 * host's environment only — hostedToken() never reads a file — so a copy in
 * this file is never applied, and is named in `ignored` (in hosted mode too,
 * where the file is read for that one key's NAME and nothing is applied), so
 * `watchLoop` can say why it did not count.
 *
 * And a file that turns hosted mode ON (`MORNING_HOSTED=1` here, no
 * `--hosted` on the command line) turns it on AFTER `holdHostedToken` ran in
 * bin/morning.js: hosted mode was off then, so the hold did nothing and a
 * bearer the host exported stayed in process.env for every child that spreads
 * it (git and its hooks included, not only stwin and `claude -p`, which strip
 * it). So when this fill is what switched process.env into hosted mode, the
 * bearer is held here, exactly as bin/morning.js would have held it, and
 * `held` says so.
 */
export function applyMorningServiceEnv(env = process.env, {
  home = homedir(),
  read = readFileSync,
  exists = existsSync,
} = {}) {
  // `env` is the environment being FILLED, not the one naming MORNING_HOME.
  const path = join(morningHome({ home }), "sessiontwin-service.env");
  const entries = (text) => {
    const out = [];
    for (const line of text.split(/\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const m = t.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m) out.push(m);
    }
    return out;
  };
  if (hostedMode(process.env) || hostedMode(env)) {
    // M8: nothing is applied. Only whether the file names the bearer is read,
    // so the refusal that follows can say why that copy did not count.
    let ignored = [];
    try {
      if (exists(path) && entries(String(read(path, "utf8") || "")).some((m) => m[1] === HOSTED_TOKEN_ENV)) ignored = [HOSTED_TOKEN_ENV];
    } catch { /* unreadable: nothing to name */ }
    return { applied: false, filled: 0, path, skipped: "hosted", ignored };
  }
  if (!exists(path)) return { applied: false, filled: 0, path };
  let text = "";
  try {
    text = String(read(path, "utf8") || "");
  } catch {
    return { applied: false, filled: 0, path, error: "unreadable" };
  }
  let filled = 0;
  const ignored = [];
  for (const m of entries(text)) {
    if (m[1] === HOSTED_TOKEN_ENV) {
      if (!ignored.includes(m[1])) ignored.push(m[1]);
      continue;
    }
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (env[m[1]] == null || env[m[1]] === "") {
      env[m[1]] = v;
      filled += 1;
    }
  }
  // Only process.env: `holdHostedToken` keeps ONE in-memory copy, and only
  // `hostedToken(process.env)` reads it — another env object must not replace
  // it. Not hosted before the loop (the early return above), so hosted now
  // means this fill switched it on.
  const held = env === process.env && hostedMode(env) && holdHostedToken(env);
  return { applied: filled > 0, filled, path, ignored, held: Boolean(held) };
}

/** Prefer `SESSIONTWIN_SERVICE_TOKEN` (stsa_…) over the linked CLI token. */
export function resolveMachineAdvanceToken(cfg, env = process.env) {
  applyMorningServiceEnv(env);
  const service = String(env?.SESSIONTWIN_SERVICE_TOKEN || "").trim();
  if (service) return { token: service, source: "SESSIONTWIN_SERVICE_TOKEN" };
  const linked = String(cfg?.token || "").trim();
  if (linked) return { token: linked, source: "linked" };
  return { token: "", source: null };
}

const CLOCK_UNCONFIGURED =
  "BLOCKED-ON-OPS: not linked and no SESSIONTWIN_SERVICE_TOKEN — the company clock is not running on this machine";

/**
 * WHICH CREDENTIAL A REFUSAL JUDGED — without writing the credential down.
 *
 * The journal is keyed by workspace, and a refusal is a verdict about one
 * token. Until this was stored, `refusal_confirmed_at` was a verdict about
 * nothing in particular, so a re-link with a fresh token inherited it and the
 * machine stayed stopped. A sha256 PREFIX (16 hex) is enough to tell two
 * tokens apart and is not the token: the journal sits in a 0600 file beside
 * the locks, but it is not a secret store and must never become one.
 */
const REFUSED_CREDENTIAL_DIGEST_HEX = 16;
function refusedCredentialDigest(token) {
  return createHash("sha256").update(String(token || "")).digest("hex").slice(0, REFUSED_CREDENTIAL_DIGEST_HEX);
}

/**
 * Does the confirmed-refusal stop hold for THIS credential at THIS moment?
 *
 * The stop is bound to what it judged, measured against the header above: a
 * `401 unknown_token` that healed in 78 seconds. Two of those inside one window
 * confirm a refusal; before this, nothing ever un-confirmed it — no expiry, no
 * re-link, and not even a forced tick that drove the company (the `driven`
 * patch cleared the count and left the stamp). So the stop holds only while:
 *
 *   · the credential in hand is the one that was refused (digest match). A
 *     latch with NO digest — written before this rule — judged an unknown
 *     credential, and unknown is not a match (§38): it does not hold;
 *   · it is younger than one staleness window (`refusal_window_ms`, recorded
 *     when it was confirmed). After that the machine asks again, at the
 *     normal cadence, and two more refusals re-confirm it. An unknown window
 *     is no window, so it does not hold either.
 *
 * Any `driven` result clears it outright, forced or not.
 */
function confirmedRefusalLatch(journal, digest, nowMs) {
  if (!journal?.refusal_confirmed_at) return { present: false, holds: false };
  if (journal.refused_token_sha256 !== digest) return { present: true, holds: false, reason: "credential_changed" };
  const window = managementRefusalWindowMs(journal.refusal_window_ms ?? journal.stale_after_ms);
  const confirmedMs = Date.parse(journal.refusal_confirmed_at);
  if (window == null || !Number.isFinite(confirmedMs)) return { present: true, holds: false, reason: "window_unknown" };
  const age = nowMs - confirmedMs;
  const expiresAt = new Date(confirmedMs + window).toISOString();
  if (age < 0 || age >= window) return { present: true, holds: false, reason: "expired", expires_at: expiresAt };
  return { present: true, holds: true, expires_at: expiresAt };
}

/** Every journal field that belongs to a refusal verdict — cleared together. */
const REFUSAL_VERDICT_CLEARED = Object.freeze({
  refusal_confirmed_at: undefined,
  refusal_status: undefined,
  refusal_error: undefined,
  refusal_window_ms: undefined,
});

/**
 * One honest attempt to drive the company's management tick from this machine.
 *
 * Every returned `state` is something that was observed. In particular there is
 * no state that means "we think a tick happened": `driven` is emitted only when
 * the company's own `last_tick_at` moved between two reads.
 *
 * @returns {Promise<{state: string} & Record<string, unknown>>}
 */
export async function driveManagementTick({
  config = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
  pid = process.pid,
  nowMs = Date.now(),
  lease = true,
  env = process.env,
  force = false,
} = {}) {
  const cfg = config || loadCloudConfig(env);
  const cred = resolveMachineAdvanceToken(cfg, env);
  const ws = String(cfg?.workspace_id || env?.SESSIONTWIN_WORKSPACE_ID || "").trim();
  if (!ws || !cred.token) {
    return { state: "not_linked", error: CLOCK_UNCONFIGURED };
  }
  if (typeof fetchImpl !== "function") {
    return { state: "failed", error: "this runtime has no fetch" };
  }
  const base = planeBaseFor(cfg, env, env?.SESSIONTWIN_API_BASE);
  if (!base) return { state: "not_linked", error: planeProblem(env, undefined, "the management clock") };
  const journal = readManagementJournal(ws);

  // Confirmed refusals cost nothing to honour and must not be re-litigated on
  // every cycle: the machine already asked twice and was told twice.
  // `morning tick` passes force: true so the operator's one-shot actually POSTs.
  // Bound to the refused credential and to one window — see confirmedRefusalLatch.
  const credentialDigest = refusedCredentialDigest(cred.token);
  const latch = confirmedRefusalLatch(journal, credentialDigest, nowMs);
  if (!force && latch.holds) {
    return {
      state: "skipped_refusal_confirmed",
      confirmed_at: journal.refusal_confirmed_at,
      expires_at: latch.expires_at,
      // Which credential is paused decides what ends the pause: a re-link
      // replaces the linked token, never a SESSIONTWIN_SERVICE_TOKEN in use.
      credential_source: cred.source,
      status: journal.refusal_status ?? null,
      error: journal.refusal_error || "this machine may not drive the management tick",
    };
  }
  // A refusal count belongs to the credential it counted. A new token starts
  // at zero rather than being confirmed on its predecessor's first "no".
  const sameCredential = journal.refused_token_sha256 === credentialDigest;

  const cadence = managementCadenceMs(journal.stale_after_ms);
  if (!force && cadence != null && journal.last_attempt_at) {
    const since = nowMs - Date.parse(journal.last_attempt_at);
    if (Number.isFinite(since) && since >= 0 && since < cadence) {
      return {
        state: "skipped_not_due",
        cadence_ms: cadence,
        stale_after_ms: journal.stale_after_ms,
        due_in_ms: cadence - since,
      };
    }
  }
  // No measured budget and this process already asked once: asking again on a
  // 15s loop would be inventing a cadence out of the poll interval, which is
  // the one derivation this section exists to refuse.
  if (!force && cadence == null && journal.blind_probe_pid === pid) {
    return {
      state: "skipped_blind",
      error: journal.blind_error || "this machine cannot read the management layer",
      status: journal.blind_status ?? null,
      probed_by_pid: pid,
    };
  }

  let held = false;
  if (lease) {
    const got = acquireManagementLease(ws, { pid, nowMs });
    if (!got.ok) {
      // NOT an attempt: nothing was asked of the server, so nothing about the
      // tick is claimed here, and the journal is not touched.
      //
      // An unreadable lease is NOT a sibling leading: nobody is known to drive
      // the tick, and the only way out may be the operator. It gets its own
      // state so `managementTickLine` can name the file — folded into
      // "skipped_not_leader" it was silent, since a healthy sibling is not news.
      if (got.unreadable) return { state: "blocked_unreadable_lease", holder_pid: null, error: got.error };
      return { state: "skipped_not_leader", holder_pid: got.pid ?? null, error: got.error };
    }
    held = true;
  }

  try {
    patchManagementJournal(ws, {
      last_attempt_at: new Date(nowMs).toISOString(),
      last_attempt_pid: pid,
      // A verdict that no longer holds (expired, or about another credential)
      // is retired as we ask again — not left to be re-read as current.
      ...(latch.present && !latch.holds ? REFUSAL_VERDICT_CLEARED : {}),
      ...(sameCredential ? {} : {
        advance_refusals: undefined,
        first_advance_refusal_at: undefined,
        refused_token_sha256: undefined,
      }),
    });

    const before = await postJson(fetchImpl, `${base}/workspace`, cred.token, { action: "os" }, timeoutMs);
    const beforeMgmt = before.ok ? before.data?.management ?? null : null;
    if (!before.ok || !beforeMgmt) {
      const err = before.ok ? "the os snapshot carried no management state" : before.error;
      const patch = {
        blind_probe_pid: pid,
        blind_status: before.status ?? null,
        blind_error: err,
        blind_at: new Date(nowMs).toISOString(),
      };
      /* Counted, never confirmed. A read refusal is the one case where no
       * budget has ever been measured — that is what "blind" means — so there
       * is no window to bound two of them, and an unbounded window confirms
       * nothing. The cost is already bounded by the once-per-process gate
       * above, so nothing here needs retiring. */
      let refusals = Number(journal.read_refusals) || 0;
      if (isPermissionAnswer(before.status)) {
        refusals += 1;
        patch.read_refusals = refusals;
        patch.first_read_refusal_at = journal.first_read_refusal_at || new Date(nowMs).toISOString();
      }
      patchManagementJournal(ws, patch);
      return { state: "blind", status: before.status ?? null, error: err, refusals };
    }

    patchManagementJournal(ws, {
      read_refusals: undefined,
      blind_probe_pid: undefined,
      blind_status: undefined,
      blind_error: undefined,
      stale_after_ms: beforeMgmt.stale_after_ms ?? undefined,
      observed_state: beforeMgmt.state ?? null,
      observed_last_tick_at: beforeMgmt.last_tick_at ?? null,
      observed_at: new Date(nowMs).toISOString(),
    });
    const budget = managementCadenceMs(beforeMgmt.stale_after_ms);

    /* A DISPATCHER, NOT ONLY A HEARTBEAT.
     *
     * This read `if (!force && beforeMgmt.state !== "stale") return`, so the
     * company was advanced only once it had ALREADY been unmanaged for thirty
     * minutes. Pairing starts this watch; its first cycle advances an empty
     * workspace and stamps `last_tick_at`; the objective the founder creates
     * two minutes later then waits for staleness to come round again. The +10,
     * +20 and +30 minute attempts all returned `not_stale`, and the first real
     * dispatch was the +40 MINUTE attempt. Measured on this machine, not
     * guessed — and a founder concludes the product is broken long before then.
     *
     * `work_waiting` is the SERVER's answer to "is there an open objective with
     * nothing in flight", asked of the server precisely so this client does not
     * restate its dispatch rules and drift from them (the two planes already
     * pay for a drift guard; this is the same lesson). Absent or null — an
     * older deploy, or a read that failed — means UNKNOWN, and unknown is no
     * reason to hurry: the staleness heartbeat still applies exactly as it did,
     * so this can only ever make the clock fire sooner, never less often.
     *
     * Everything protecting this call is untouched and still upstream: the
     * confirmed-refusal stop, the per-workspace lease that elects ONE driver,
     * the 10-minute attempt cadence, and the rule that a 200 is not a tick
     * unless the company's own stamp moved. */
    const workWaiting = beforeMgmt.work_waiting === true;

    if (!force && !workWaiting && beforeMgmt.state !== "stale") {
      return {
        state: "not_stale",
        management_state: beforeMgmt.state ?? null,
        last_tick_at: beforeMgmt.last_tick_at ?? null,
        age_ms: beforeMgmt.age_ms ?? null,
        work_waiting: beforeMgmt.work_waiting ?? null,
        cadence_ms: budget,
      };
    }
    if (!force && budget == null) {
      // Stale, and the server did not say what its budget is. We will not guess
      // one: an unbounded attempt rate is how a diagnostic becomes an outage.
      return {
        state: "skipped_unknown_cadence",
        management_state: beforeMgmt.state,
        last_tick_at: beforeMgmt.last_tick_at ?? null,
        error: "the server reported no usable stale_after_ms — cadence is UNKNOWN",
      };
    }

    const advance = machineAdvanceRequest({ apiBase: base, workspaceId: ws, token: cred.token });
    const asked = await postJson(fetchImpl, advance.url, cred.token, advance.body, timeoutMs);
    if (!asked.ok) {
      const patch = {};
      let confirmed = false;
      if (isPermissionAnswer(asked.status)) {
        /* Two refusals only mean something together if they are together: a
         * count whose first member is older than one staleness budget has aged
         * out and starts again. See managementRefusalWindowMs — measured. */
        const window = managementRefusalWindowMs(beforeMgmt.stale_after_ms);
        const firstAt = Date.parse(journal.first_advance_refusal_at || "");
        const stillCounting = sameCredential
          && Number.isFinite(firstAt)
          && window != null
          && nowMs - firstAt <= window;
        const count = stillCounting ? (Number(journal.advance_refusals) || 0) + 1 : 1;
        patch.advance_refusals = count;
        patch.first_advance_refusal_at = stillCounting
          ? journal.first_advance_refusal_at
          : new Date(nowMs).toISOString();
        // The digest, never the token: which credential this count is about.
        patch.refused_token_sha256 = credentialDigest;
        confirmed = window != null && count >= MANAGEMENT_REFUSALS_BEFORE_CONFIRMED;
        if (confirmed) {
          patch.refusal_confirmed_at = new Date(nowMs).toISOString();
          patch.refusal_status = asked.status;
          patch.refusal_error = asked.error;
          patch.refusal_window_ms = window;
        }
        patchManagementJournal(ws, patch);
        return {
          state: "refused",
          status: asked.status,
          error: asked.error,
          confirmed,
          last_tick_at: beforeMgmt.last_tick_at ?? null,
          cadence_ms: budget,
        };
      }
      return {
        state: "failed",
        status: asked.status ?? null,
        error: asked.error,
        last_tick_at: beforeMgmt.last_tick_at ?? null,
        cadence_ms: budget,
      };
    }

    // It answered. That is not yet a tick. `management.state` is derived from
    // `last_tick_at`, so the company's own stamp is the only witness.
    const after = await postJson(fetchImpl, `${base}/workspace`, cred.token, { action: "os" }, timeoutMs);
    const afterMgmt = after.ok ? after.data?.management ?? null : null;
    const beforeStamp = Date.parse(beforeMgmt.last_tick_at || "");
    const afterStamp = Date.parse(afterMgmt?.last_tick_at || "");
    const moved = Number.isFinite(afterStamp) && (!Number.isFinite(beforeStamp) || afterStamp > beforeStamp);
    if (!moved) {
      return {
        state: "unverified",
        error: after.ok
          ? "advance answered ok but the company's last_tick_at did not move"
          : `advance answered ok and the confirming read failed: ${after.error}`,
        last_tick_at_before: beforeMgmt.last_tick_at ?? null,
        last_tick_at_after: afterMgmt?.last_tick_at ?? null,
        cadence_ms: budget,
      };
    }
    patchManagementJournal(ws, {
      last_driven_at: afterMgmt.last_tick_at,
      last_driven_by_pid: pid,
      // The company's own stamp moved on this credential: any refusal verdict
      // about this machine is contradicted, forced tick or not. Clearing only
      // the count left `refusal_confirmed_at` standing, and the next ordinary
      // cycle skipped again — for ever.
      ...REFUSAL_VERDICT_CLEARED,
      advance_refusals: undefined,
      first_advance_refusal_at: undefined,
      refused_token_sha256: undefined,
      observed_state: afterMgmt.state ?? null,
      observed_last_tick_at: afterMgmt.last_tick_at ?? null,
    });
    return {
      state: "driven",
      last_tick_at_before: beforeMgmt.last_tick_at ?? null,
      last_tick_at_after: afterMgmt.last_tick_at,
      management_state: afterMgmt.state ?? null,
      cadence_ms: budget,
      /* How long the company went unmanaged before this tick. A resumed clock
       * used to read exactly like one that never stopped: consecutive `driven`
       * lines, no gap named anywhere. Measured on this machine 2026-08-16 —
       * 05:42:21Z → 10:59:26Z, five hours and seventeen minutes in which no
       * objective advanced, reported as two ordinary ticks. §38: a gap that is
       * not stated reads as continuous operation. */
      unmanaged_ms: managementGapMs(beforeMgmt.last_tick_at, afterMgmt.last_tick_at),
      stale_after_ms: beforeMgmt.stale_after_ms ?? null,
    };
  } finally {
    if (held) releaseManagementLease(ws, { pid });
  }
}

/**
 * Milliseconds the company went unmanaged between two of its own stamps.
 *
 * Both arguments are the SERVER's `last_tick_at`, never this machine's clock —
 * the same rule the driver follows for deciding a tick happened at all.
 * Returns null when either stamp is missing or unparseable (a first tick has
 * no "before"), because an unknown gap must not be reported as a zero one.
 */
export function managementGapMs(beforeIso, afterIso) {
  const before = Date.parse(String(beforeIso || ""));
  const after = Date.parse(String(afterIso || ""));
  if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
  const gap = after - before;
  return gap >= 0 ? gap : null;
}

/**
 * Was the company unmanaged long enough that the founder should be told?
 *
 * The threshold is the server's own staleness budget, not a number chosen
 * here: the company defines when it considers itself stale, and one budget is
 * the smallest gap it would call a problem about itself. Unknown budget →
 * false, because §38 forbids inventing the interval that decides the alarm.
 */
export function isUnmanagedGap(gapMs, staleAfterMs) {
  return Number.isFinite(gapMs)
    && Number.isFinite(staleAfterMs)
    && staleAfterMs > 0
    && gapMs > staleAfterMs;
}

/** "5h 17m" / "42m" / "90s" — for one operator line, not for arithmetic. */
export function humanDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/*
 * What ends a confirmed-refusal pause depends on WHICH credential was refused
 * (`resolveMachineAdvanceToken`): SESSIONTWIN_SERVICE_TOKEN — from the process
 * environment or ~/.morning/sessiontwin-service.env — is used ahead of the
 * linked token, so on such a machine a re-link changes nothing the tick sends
 * and the pause holds. Saying "after a re-link" there was a false way out (§38).
 */
function pausedCredentialName(source) {
  if (source === "SESSIONTWIN_SERVICE_TOKEN") return "SESSIONTWIN_SERVICE_TOKEN";
  if (source === "linked") return "the linked token";
  return "this credential";
}
function pausedCredentialWayOut(source) {
  if (source === "SESSIONTWIN_SERVICE_TOKEN") {
    return "once SESSIONTWIN_SERVICE_TOKEN changes (a re-link does not end it: that token is used ahead of the linked one)";
  }
  if (source === "linked") return "after a re-link with a new token";
  return "once the credential in use changes";
}

/** One line for the operator, or null when there is nothing new to say. */
export function managementTickLine(r) {
  if (!r) return null;
  switch (r.state) {
    case "driven": {
      const base = `  ⟳ management tick driven from this machine — ${r.last_tick_at_before || "never"} → ${r.last_tick_at_after}`;
      // Name the hole. Two ordinary ticks around a five-hour silence are not
      // an ordinary pair of ticks, and the log used to render them as one.
      return isUnmanagedGap(r.unmanaged_ms, r.stale_after_ms)
        ? `${base}\n  ⚠ company was NOT managed for ${humanDuration(r.unmanaged_ms)}`
          + ` (budget ${humanDuration(r.stale_after_ms)}) — no objective advanced in that window`
        : base;
    }
    case "not_linked":
      return `  ⟳ ${r.error || CLOCK_UNCONFIGURED}`;
    case "refused":
      return `  ⟳ management tick REFUSED (HTTP ${r.status}): ${r.error}`
        + `${r.confirmed
          ? " — confirmed; this machine may not drive it"
          : " — one refusal, not yet confirmed (rate-limit ≠ revoked; morning doctor separates rate_limited from refused)"}`;
    case "skipped_refusal_confirmed":
      // Said once (the loop dedupes on the line; `expires_at` is stable for the
      // life of one verdict). Silent, this state read as a worker that simply
      // stopped driving their objectives.
      return `  ⟳ management tick paused on this machine — refusal confirmed${r.status ? ` (HTTP ${r.status})` : ""} for ${pausedCredentialName(r.credential_source)};`
        + ` asks again${r.expires_at ? ` after ${r.expires_at}` : ""}, ${pausedCredentialWayOut(r.credential_source)}, or now with: morning tick`;
    case "unverified":
      return `  ⟳ management tick unverified — ${r.error}`;
    case "failed":
      return `  ⟳ management tick failed${r.status ? ` (HTTP ${r.status})` : ""}: ${r.error}`
        + `${Number(r.status) === 429 ? " — rate-limit ≠ revoked; wait" : ""}`;
    case "blind":
      return `  ⟳ cannot read the management layer${r.status ? ` (HTTP ${r.status})` : ""}: ${r.error}`;
    case "skipped_unknown_cadence":
      return `  ⟳ management is stale and its budget is UNKNOWN — not guessing a cadence`;
    case "blocked_unreadable_lease":
      // Printed once: the watch loop dedupes on the line, and the error text
      // is the same every tick until the lease is cleared.
      return `  ⟳ management tick NOT driven from this machine: ${r.error}`;
    default:
      return null;
  }
}

/**
 * Doctor row for the company clock. Never says the company is ticking unless
 * this machine has observed the company's own last_tick_at move.
 */
export function companyClockCheck({ env = process.env, nowMs = Date.now() } = {}) {
  const cfg = loadCloudConfig(env, nowMs);
  const cred = resolveMachineAdvanceToken(cfg, env);
  const ws = String(cfg?.workspace_id || env?.SESSIONTWIN_WORKSPACE_ID || "").trim();
  // Founder words. "BLOCKED-ON-OPS" and "F0" are this company's own
  // bookkeeping vocabulary (the ops log, `driveManagementTick`'s error) and
  // mean nothing to a stranger running `morning doctor` — the same truth is
  // said here in words the user can act on. The watch-log line keeps its
  // vocabulary; this is the doctor row.
  const FIX = "link this machine: morning link --token stwin_… --workspace <id>;"
    + " then set SESSIONTWIN_SERVICE_TOKEN to a service token (stsa_…, scopes workspace:read + mission:enqueue — the tick reads the os brief before it advances)"
    + " and keep `morning watch` on shift";

  if (!ws || !cred.token) {
    return {
      name: "Company clock",
      ok: false,
      state: "warn",
      required: false,
      detail: "not running on this machine — it is not linked to a workspace and has no service token,"
        + " so nothing here advances the company",
      fix: FIX,
    };
  }

  const journal = readManagementJournal(ws);
  if (journal.last_driven_at) {
    return {
      name: "Company clock",
      ok: true,
      state: "pass",
      required: false,
      detail: `last driven workspace advance ${journal.last_driven_at} (company last_tick_at; token via ${cred.source})`,
    };
  }

  const via = cred.source === "SESSIONTWIN_SERVICE_TOKEN" ? "SESSIONTWIN_SERVICE_TOKEN" : "linked token";
  return {
    name: "Company clock",
    ok: false,
    state: "warn",
    required: false,
    detail: `workspace ${ws} is linked (${via}) but this machine has never advanced the company`
      + " — nothing here has been seen to tick",
    fix: "keep `morning watch` on shift; if the linked token cannot heartbeat, set SESSIONTWIN_SERVICE_TOKEN to a service token (stsa_…)",
  };
}

export {
  machineIdFor,
  acquireWatchLock,
  releaseWatchLock,
  refreshWatchLock,
  applyReleaseResult,
  clearLocalClaim,
  abandonLocalClaim,
  releaseIfStranded,
  openClaim,
};
