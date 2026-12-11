/**
 * WHAT A FOUNDER RUNS WHEN SOMETHING IS WRONG.
 *
 * Until 2026-08-11 this file asked only about the machine under the desk: node,
 * git, an agent CLI, the code graph, participant isolation. It never asked
 * whether the link to the company still worked. Two incidents on that day were
 * both invisible to it:
 *
 *   1. Every GitHub Actions tick for three days was killed at the 8-minute job
 *      timeout, because the CLI fell back to interactive device login and waited
 *      for a human who was asleep. `doctor` had nothing to say about the cloud
 *      side at all, and the only trace was a log nobody was reading.
 *   2. The platform answered ordinary polling with
 *      `401 {"error":"Unauthorized — service-account token rejected"}` — it
 *      blamed the credential for a rate limit that heals in seconds.
 *
 * So the cloud checks below exist to separate FOUR things that used to read the
 * same, and each one names a different action:
 *
 *   the cloud refused us        the credential is not welcome  → re-link
 *   the cloud is throttling us  the credential is fine         → wait
 *   we cannot reach the cloud   the network, not the account   → check the link
 *   the cloud never answered    it took the call and went quiet → retry later
 *
 * Two rules bind everything here:
 *   - A check never claims success it did not observe. A probe that was not run
 *     reports SKIPPED and why — never a green tick.
 *   - `doctor` diagnoses and does not mutate. It never revokes, refreshes or
 *     clears a credential, which is why the probe is `probeCloud()` and not
 *     `report()` — `report()` counts refusals and wipes the secret on the
 *     second one, and a diagnostic that can unlink the machine it is inspecting
 *     is incident (2) with a new trigger.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { which } from "./which.js";
import { withheldFromChild, PASS_ENV_VAR } from "./stwin.js";
import { morningPathForDisplay } from "./paths.js";
import {
  cloudMetaState,
  linkStatus,
  authFailureReport,
  probeCloud,
  doctorProbeTimeoutMs,
  CLOUD_CREDENTIAL_WARN_MS,
} from "./cloud.js";
import { planeBaseFor } from "./plane.js";
import { settingsPlace } from "./office-link.js";
import { graphifyAvailable, graphState, ensureGraph } from "stwin/graph";
import { checkExecutorReady, detectWorkerTools, probeExecutorStart } from "./executor-ready.js";
import {
  participantIsolationStatus,
  participantIsolationThreatModel,
  hardenRuntimeSecretDirs,
  assertParticipantIsolation,
} from "stwin/participant-isolate";

/**
 * PATH miss and "binary present, version check failed" are different
 * failures. launchd used to print the PATH sentence for both.
 */
export function executionToolsCheck(tools, readies) {
  if (!(tools || []).length) {
    return {
      ok: false,
      detail: "no production CLI tools on PATH (claude / codex / cursor / gemini)",
    };
  }
  const anyReady = (readies || []).some((r) => r.ok);
  if (anyReady) {
    return { ok: true, detail: `available: ${tools.join(", ")}` };
  }
  const why = (readies || []).map((r) => r.detail).filter(Boolean).join("; ");
  // Binary on PATH is the hard gate. `--version` under launchd can fail
  // (keychain / no TTY) while the same binary is the one stwin will spawn.
  // Version/login stays on the optional Claude Code CLI check.
  return {
    ok: true,
    detail: `on PATH: ${tools.join(", ")} · version unverified${why ? ` (${why})` : ""}`,
  };
}

/**
 * The optional Claude Code row, with a state of its own.
 *
 * It used to be `ok: false` whenever claude was absent, exempted from the exit
 * code by name — and `checkState` turned that into ✗, so a healthy codex-only
 * Mac printed a red failure. Absent is `skip`; installed but not answering
 * `--version` is `warn` with the reason; neither is `required`.
 *
 * @param {{ ok: boolean, detail?: string }} ready  checkExecutorReady's answer
 * @param {boolean} onPath  whether `claude` resolves at all
 */
export function claudeCliCheck(ready, onPath) {
  const name = "Claude Code CLI";
  if (ready.ok) return { name, ok: true, state: "pass", required: false, detail: ready.detail };
  if (!onPath) {
    return {
      name,
      ok: false,
      state: "skip",
      required: false,
      detail: "not installed — optional; install if missions use Claude Code",
    };
  }
  return {
    name,
    ok: false,
    state: "warn",
    required: false,
    detail: `installed, but did not answer: ${ready.detail || "version check failed"} — optional`,
  };
}

/**
 * What of this environment the agent will NOT get (lib/stwin.js, the
 * participant allowlist). A warning, never a failure: withholding is the
 * design, and the row exists so a name a repository's tests need is found
 * here rather than by a red suite with no reason. Names only, never a value.
 */
export function agentEnvCheck(env = process.env, { repo = null, gitConfigFiles = true } = {}) {
  const name = "Agent environment";
  // The operator's git config FILES are listed by running git (lib/stwin.js
  // operatorGitConfigFiles) — a subprocess the watch hot path must not spawn,
  // so there they are not read, and the row says so instead of reading as
  // "nothing withheld". Every launch line still names them.
  const withheld = withheldFromChild(env, {}, { repo, gitConfigFiles });
  const unread = gitConfigFiles ? "" : " · git config files not listed on this path (each launch names what it withheld)";
  if (!withheld.length) {
    return { name, ok: true, state: "pass", required: false, detail: `allowlisted · nothing in this environment is withheld${unread}` };
  }
  return {
    name,
    ok: true,
    state: "warn",
    required: false,
    detail: `allowlisted · not passed to the agent (${withheld.length}): ${withheld.join(", ")}`
      + ` — if it needs one, list it in ${PASS_ENV_VAR}${unread}`,
  };
}

/**
 * The isolation row, in the founder's words.
 *
 * `assertParticipantIsolation`'s refusal is a 370-character paragraph written
 * for the operator of THIS company: it cites "BACKLOG.md § needs-operator"
 * and "option C", which are this repository's bookkeeping and mean nothing to
 * somebody who installed the tarball. The same truth is said here in words
 * the user can act on, and the way out is a `fix`, not a paragraph. The threat
 * model itself is unchanged and still carried on the row (`threat_model`).
 *
 * Nothing is softened: same-uid is named as "runs as your own user, can read
 * anything you can" — which is the fact (`participant-isolate.js`, "same-uid
 * is not a boundary"), not "scrub+0700 only", which was true and unreadable.
 *
 * @param {ReturnType<typeof participantIsolationStatus>} isoStatus
 * @param {ReturnType<typeof assertParticipantIsolation>} isoAssert
 */
export function isolationCheck(isoStatus, isoAssert) {
  const name = "Participant isolation";
  const SAME_UID_FIX = "run the agent as your own user, knowingly: set STWIN_ALLOW_SAME_UID_PARTICIPANT=1"
    + " and STWIN_PARTICIPANT_SAME_UID=1 for `morning watch` — or provision an isolated user (STWIN_PARTICIPANT_USER)"
    + " once the runtime can share its ledger key with one, which it cannot yet";
  const user = isoStatus.participant_user || null;

  if (isoStatus.require || isoStatus.status === "user") {
    if (isoAssert.ok) {
      return {
        name,
        ok: true,
        detail: user
          ? `the agent runs as a separate OS user (${user}, from ${isoStatus.user_source || "auto-detect"})`
          : `${isoStatus.status}`,
      };
    }
    if (isoStatus.status === "incomplete") {
      // The 370-character refusal, in their words. Same facts: isolation is
      // required, no isolated user can do governed work yet, the one working
      // path today is same-user.
      return {
        name,
        ok: false,
        detail: "isolation is required on this machine, and no isolated user can do governed work here yet"
          + " — a separate user cannot reach the ledger key in your home. The one working path today runs the"
          + " agent as your own user, which lets it read anything you can",
        fix: SAME_UID_FIX,
      };
    }
    return {
      name,
      ok: false,
      detail: user
        ? `an isolated user is set (${user}) but cannot be used: ${founderWords(isoAssert.reason)}`
        : founderWords(isoAssert.reason),
      fix: "fix the user named above (it must exist, and `sudo -u` to it must work without a password), then re-run `morning doctor`",
    };
  }

  // Same-uid, chosen deliberately by the operator.
  return {
    name,
    ok: true,
    detail: "the agent runs as your own user (STWIN_ALLOW_SAME_UID_PARTICIPANT=1) — it can read anything you can,"
      + ` including ~/.stwin and ${morningPathForDisplay()}; secret directories`
      + " are locked to 0700 and scrubbed from its"
      + " environment, which limits accidents, not a hostile agent",
    // `state`, not only `warning`: the renderer reads `checkState`, and a
    // bare `warning: true` printed a plain green ✓. Still `ok: true` — the
    // operator chose this, and the watch preflight must not refuse it.
    ...(isoStatus.status === "incomplete" ? { state: "warn" } : {}),
    warning: isoStatus.status === "incomplete",
  };
}

/** Strip this repository's bookkeeping references from a runtime sentence. */
function founderWords(reason) {
  return String(reason || "").replace(/\s*See BACKLOG\.md[^.]*\.?\s*$/, "").trim() || "no reason recorded";
}

/* ────────────────────────── disk space ──────────────────────────
 *
 * A full disk is a worker that stops without a word: the mission is
 * writing to `.stwin/events.jsonl`, to the checkout itself, or to a `.git`
 * object it is about to commit, the write throws ENOSPC, and — before this
 * row existed — the only trace was `watchLoop`'s generic
 * `☁ watch cycle crashed: ENOSPC: no space left on device, write …`
 * (lib/watch.js's own per-cycle catch). Readable, once you already suspect
 * the disk; not a NAMED condition anywhere `doctor` looks, and not
 * anticipated — a founder only learns their disk is full after it already
 * cost them a mission.
 *
 * This is its own row, not folded into the worker log-rotation cap
 * (lib/watch.js, `logCheck`): that cap protects one file the worker itself
 * writes and rotates. This is about the VOLUME the ledger, the git objects
 * and the checkout all sit on — the thing a mission write actually fails
 * against — and it needed a name of its own.
 */

/**
 * THRESHOLDS ARE A JUDGEMENT CALL, NOT A MEASUREMENT.
 *
 * Ruled 2026-09-18: this row's author declined to pick a number alone and
 * asked; these are the numbers that came back. They are not derived from an
 * incident, a benchmark, or a distribution of real mission sizes — they are
 * a starting point, stated as one. Revisit them if a real overnight run is
 * ever lost on a disk that had between `DISK_FAIL_BELOW_BYTES` and
 * `DISK_WARN_BELOW_BYTES` free; until then, do not read them as more
 * considered than this paragraph says they are.
 */
export const DISK_WARN_BELOW_BYTES = 2 * 1024 * 1024 * 1024; // below this: warn
export const DISK_FAIL_BELOW_BYTES = 500 * 1024 * 1024; // below this: fail

function humanBytesLocal(n) {
  if (!Number.isFinite(n)) return "unknown";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)}GB`;
}

/**
 * Free bytes on the volume holding `path`, via `df -Pk` — no native binding
 * needed, and both platforms this product ships on carry it. `-P` is POSIX
 * output format: one line per filesystem, fixed columns, never wrapped —
 * the guarantee this parser leans on.
 *
 * @returns {{bytes: number, error: null} | {bytes: null, error: string}}
 *   `bytes: null` is the whole point of splitting the return this way: it is
 *   what lets the caller say UNKNOWN instead of inventing a number when the
 *   probe itself — not the disk — is what failed.
 */
export function volumeFreeBytes(path, { exec = execFileSync } = {}) {
  let out;
  try {
    out = exec("df", ["-Pk", path], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 });
  } catch (e) {
    return {
      bytes: null,
      error: e?.code === "ENOENT" ? "`df` is not on PATH" : `df failed: ${e?.message || String(e)}`,
    };
  }
  const lines = String(out || "").trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1] || "";
  const cols = last.trim().split(/\s+/);
  // Columns, right to left: Mounted-on, Capacity(NN%), Available, Used, ...
  // Anchoring on the `%` field (rather than a fixed index) survives a
  // Filesystem name long enough to misalign the leading columns, which a
  // fixed `cols[3]` would silently mis-read as a number that means nothing.
  const pctIdx = cols.findIndex((c) => /^\d+%$/.test(c));
  const availRaw = pctIdx > 0 ? cols[pctIdx - 1] : undefined;
  const kb = Number(availRaw);
  if (!Number.isFinite(kb)) {
    return { bytes: null, error: `could not parse \`df -Pk\` output for ${path}` };
  }
  return { bytes: kb * 1024, error: null };
}

function deviceOf(stat, p) {
  try {
    return stat(p).dev;
  } catch {
    return null;
  }
}

/**
 * THE VOLUME A MISSION WRITE ACTUALLY FAILS ON — never `~/.morning` (small,
 * and not necessarily the checkout's own filesystem — see
 * credential-store.js) and never `/tmp` (the demo's scratch tree, not where
 * a real mission writes).
 *
 * Reads the repo's own working tree and, separately, `.stwin/` — the
 * mission ledger — because a worktree or an unusual mount CAN leave them on
 * different devices, and it is the SMALLER of the two free-space numbers
 * that decides whether a mission can finish. The two are reported
 * separately only when they measurably differ; one number, named once,
 * covers the ordinary case where they are the same volume.
 *
 * `readVolume` and `stat` are injected — the same shape as
 * `stayAwakeSupport`'s injected `lookup`/`spawnFn` — so a test can prove
 * every state (`pass`/`warn`/`fail`/UNKNOWN, same-volume/different-volume)
 * without needing a filesystem it can actually fill.
 */
export function diskSpaceCheck(repo, {
  readVolume = volumeFreeBytes,
  stat = statSync,
  warnBelowBytes = DISK_WARN_BELOW_BYTES,
  failBelowBytes = DISK_FAIL_BELOW_BYTES,
} = {}) {
  const name = "Disk space";
  const repoAbs = resolve(String(repo || ""));
  const repoRead = readVolume(repoAbs);

  // §38 / rule 11: the probe itself failing is UNKNOWN, never a guess and
  // never a silent `ok: true`. `required: false` — a founder without `df`
  // on PATH has a stranger problem than this row can diagnose, and it must
  // not be the reason their local `morning doctor` exits non-zero.
  if (repoRead.bytes === null) {
    return {
      name,
      ok: false,
      state: "warn",
      required: false,
      detail: `UNKNOWN — could not read free space for ${repoAbs} (${repoRead.error})`,
      fix: `check manually: df -h ${JSON.stringify(repoAbs)}`,
    };
  }

  const ledgerDir = join(repoAbs, ".stwin");
  let ledgerRead = null;
  let ledgerUnread = null;
  if (existsSync(ledgerDir)) {
    const repoDev = deviceOf(stat, repoAbs);
    const ledgerDev = deviceOf(stat, ledgerDir);
    if (repoDev !== null && ledgerDev !== null && repoDev !== ledgerDev) {
      const read = readVolume(ledgerDir);
      if (read.bytes !== null) ledgerRead = read;
      // F167: the smaller volume decides, and this one was not measured —
      // UNKNOWN, never dropped in silence under a repo-volume pass.
      else ledgerUnread = read;
    }
  }

  const worstBytes = ledgerRead ? Math.min(repoRead.bytes, ledgerRead.bytes) : repoRead.bytes;
  const measured = worstBytes < failBelowBytes ? "fail" : worstBytes < warnBelowBytes ? "warn" : "pass";
  const state = ledgerUnread && measured === "pass" ? "warn" : measured;

  const parts = [`repo volume: ${humanBytesLocal(repoRead.bytes)} free (${repoAbs})`];
  if (ledgerRead) {
    parts.push(`ledger volume: ${humanBytesLocal(ledgerRead.bytes)} free (${ledgerDir}) — a DIFFERENT volume`);
  }
  if (ledgerUnread) {
    parts.push(`ledger volume: UNKNOWN — could not read free space for ${ledgerDir} (${ledgerUnread.error})`
      + " — a DIFFERENT volume");
  }

  return {
    name,
    ok: state === "pass",
    state,
    // `warn` is advisory (an overnight run COULD fill this); `fail` is a
    // named reason a mission write will not complete, and blocks local
    // `doctor()`'s own `ok` the same way a hard requirement does.
    required: state !== "warn",
    detail: parts.join(" · "),
    ...(state === "fail" ? {
      fix: "free space now — a mission write here will fail with ENOSPC: clear old worktrees/archives/logs,"
        + " or point this repo at a volume with room",
    } : {}),
    ...(state === "warn" && measured === "pass" ? {
      fix: `check manually: df -h ${JSON.stringify(ledgerDir)}`,
    } : state === "warn" ? {
      fix: "keep an eye on it — an overnight run left unattended could fill this before morning",
    } : {}),
  };
}

/**
 * The lowest Node major morning supports: package.json `engines.node`, read,
 * never restated. It was a hard-coded "Node 18+" here, which kept passing
 * Node 18–21 after engines moved to ">=22" (CTO decision 2026-10-21: 18 and 20
 * are end-of-life). An engines range this cannot read is refused at load,
 * because a floor read as NaN would make the check fail for everyone, or —
 * written the other way round — pass for everyone.
 */
export const NODE_FLOOR = (() => {
  const range = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines?.node;
  const m = /^>=\s*(\d+)$/.exec(String(range ?? "").trim());
  if (!m) throw new Error(`package.json engines.node is ${JSON.stringify(range)}, not a ">=<major>" floor doctor can hold a Node to`);
  return Number(m[1]);
})();

/** The name of doctor's Node check, as watch and the CLI print it. */
export const NODE_CHECK = `Node ${NODE_FLOOR}+`;

/** True when `version` (`process.version`'s shape, `vMAJOR.MINOR.PATCH`) is at or above the floor. */
export function nodeMeetsFloor(version) {
  const m = /^v(\d+)\.\d+\.\d+/.exec(String(version ?? ""));
  return !!m && Number(m[1]) >= NODE_FLOOR;
}

export function doctor(repo = process.cwd(), { buildGraph = true, probeVersions = true, checkDisk = true } = {}) {
  const checks = [];
  checks.push({
    name: NODE_CHECK,
    ok: nodeMeetsFloor(process.version),
    detail: process.version,
  });

  const git = which("git");
  checks.push({
    name: "git",
    ok: !!git,
    detail: git ? "on PATH" : "install git",
  });

  // Production worker tools only — cli://script must not green doctor alone.
  const tools = detectWorkerTools({ includeDemoScript: false });
  const readies = probeVersions
    ? tools.map((t) => checkExecutorReady(t))
    : tools.map((t) => ({ ok: true, detail: "on PATH" }));
  checks.push({
    name: "Execution tools",
    ...executionToolsCheck(tools, readies),
  });

  // Keep Claude visibility for operators who use it (BYOK) — not a hard exclusive gate.
  // Watch must not spawn `--version` (launchd can hang past spawnSync timeout).
  const claudeOnPath = Boolean(which("claude"));
  const claude = probeVersions
    ? checkExecutorReady("cli://claude-code")
    : { ok: claudeOnPath, detail: "on PATH" };
  checks.push(claudeCliCheck(claude, claudeOnPath));

  // Interactive `morning doctor` may build. The watch hot path must not —
  // ensureGraph prefers graphify with a 300s timeout, and iCloud mtimes keep
  // the graph "stale" so every cycle rebuilds. Never fails doctor either way.
  const g = buildGraph ? ensureGraph(repo) : { built: false, reason: "skipped on watch path" };
  const st = graphState(repo);
  const via = buildGraph && graphifyAvailable() ? "graphify+native" : "native";
  if (st.present) {
    checks.push({
      name: "Code graph",
      ok: true,
      detail: `${via} · ${st.stale ? "stale" : "fresh"} ${st.digest} · ${st.nodeCount ?? "?"} nodes`
        + (g.built ? " · just built" : ""),
    });
  } else {
    checks.push({
      name: "Code graph",
      ok: true,
      detail: `${via} · ${g.reason || st.reason} (CODE CONTEXT skips until source exists)`,
    });
  }

  // Participant isolation — harden secret dirs; never greenwash incomplete.
  // Production default: isolation REQUIRED unless STWIN_ALLOW_SAME_UID_PARTICIPANT=1.
  hardenRuntimeSecretDirs();
  const isoStatus = participantIsolationStatus();
  const isoAssert = assertParticipantIsolation(process.env, { preflightSudo: true });
  const tm = participantIsolationThreatModel();
  checks.push({ ...isolationCheck(isoStatus, isoAssert), threat_model: tm });
  checks.push(agentEnvCheck(process.env, { repo, gitConfigFiles: probeVersions }));

  // `checkDisk = false` on the watch hot path only — `workerChecks`'s own
  // comment names the invariant this respects: `doctor(repo)` gates every
  // watch cycle, and that call already spawns ZERO subprocesses
  // (buildGraph/probeVersions are false there for the same reason). `df` is
  // one quick syscall-bound spawn, not a real cost, but the discipline is
  // the point — the interactive path a founder actually reads keeps it on.
  if (checkDisk) checks.push(diskSpaceCheck(repo));

  // Doctor is green when Node+git+at least one tool exist. Claude optional —
  // its row declares `required: false` (claudeCliCheck), not a name list here.
  // Isolation only hard-fails doctor when required or misconfigured user.
  // A check's own `required: false` (disk space's `warn` state, and its
  // UNKNOWN-probe state) must not flip this any more than it flips
  // `doctorAll`'s aggregate below — a warning is not a reason `morning
  // doctor` exits non-zero.
  return { ok: checks.every((c) => c.required === false || c.ok), checks, tools, isolation: tm };
}

/* ────────────────────────────── cloud side ────────────────────────────── */

/**
 * Four states, not two.
 *
 * `ok: true / false` cannot express "we did not look", and a boolean forced to
 * carry that meaning always ends up green — which is exactly the failure this
 * file is guarding against. So a check may be pass / warn / skip / fail, a
 * skipped check is NEVER `ok: true`, and only `fail` on a `required` check
 * changes the exit code.
 */
export const CHECK_SYMBOL = { pass: "✓", fail: "✗", warn: "⚠", skip: "–" };

export function checkState(c) {
  return c.state || (c.ok ? "pass" : "fail");
}

const HOUR_MS = 60 * 60 * 1000;
/** Warn this far ahead of expiry — before it dies, not after. One number,
 * shared with the watch heartbeat and log (lib/cloud.js), so doctor and the
 * worker cannot disagree about when the warning starts. Was 72h here: a
 * founder who runs doctor weekly could miss the whole window. */
export const CREDENTIAL_EXPIRY_WARN_MS = CLOUD_CREDENTIAL_WARN_MS;
/** A linked machine that has not reached the company in this long is a symptom. */
export const LAST_CONTACT_WARN_MS = 24 * HOUR_MS;

function ago(ms) {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < HOUR_MS) return `${Math.round(ms / 60_000)}m`;
  if (ms < 48 * HOUR_MS) return `${Math.round(ms / HOUR_MS)}h`;
  return `${Math.round(ms / (24 * HOUR_MS))}d`;
}

const RELINK = "morning connect  (approve the code it prints; or: morning link --token stwin_… --workspace <id>)";

/* The login Keychain holds the credential and did not answer (locked, timed
 * out, an ACL prompt nobody can click). The link is intact, so a re-link would
 * mint a new credential to replace one that is still good. */
const UNLOCK_KEYCHAIN = "unlock the login keychain (log in to this Mac's desktop session, or open Keychain Access)"
  + " — the link needs nothing; the worker reads the credential again on its next cycle, then re-run `morning doctor`";

/**
 * The quarantine slot a revocation kept the refused token in, or null.
 *
 * `revoked-` is lib/cloud.js's QUARANTINE_PREFIX (not exported there); the
 * restore refuses any other account, so doctor must not offer a restore that
 * will be refused — a hand-edited `revoked_token_account` gets the re-link.
 */
function quarantineSlot(meta) {
  const a = meta?.revoked_token_account;
  return typeof a === "string" && a.startsWith("revoked-") ? a : null;
}

/**
 * The way out of a local revocation. With a quarantine slot, the restore comes
 * first — and only for a refusal the user believes was false: a token the cloud
 * really revoked is refused twice more and revoked again. Without one, there
 * is nothing on this machine to put back, so it is the re-link.
 */
function revokedFix(meta) {
  return quarantineSlot(meta)
    ? "morning link --restore-quarantined  (only if you believe the refusal was false —"
      + ` it puts back the token kept in ${quarantineSlot(meta)});`
      + ` if the token was really revoked: ${RELINK}`
    : RELINK;
}

/**
 * Where the refused token went, in one clause — from cloud.json, never a guess.
 */
function quarantineClause(meta) {
  if (meta.quarantine_failed) {
    return "quarantine_failed: the refused token could not be kept, so nothing on this machine can restore it";
  }
  const slot = quarantineSlot(meta);
  if (slot) return `the refused token is kept in quarantine slot ${slot}`;
  if (meta.revoked_token_account) {
    return `cloud.json names revoked_token_account ${JSON.stringify(meta.revoked_token_account)},`
      + " which is not a quarantine slot — nothing will be restored from it";
  }
  return "no refused token was kept on this machine";
}

/**
 * The cloud half of `doctor`. Async because one of the five checks asks the
 * network a bounded question; the other four are pure reads of ~/.morning.
 *
 * @param {object}   opts
 * @param {object}   [opts.env]        environment (for tests)
 * @param {number}   [opts.nowMs]      clock (for tests)
 * @param {Function} [opts.fetchImpl]  fetch to use (for tests)
 * @param {number}   [opts.timeoutMs]  probe bound
 */
export async function cloudChecks({ env = process.env, nowMs = Date.now(), fetchImpl, timeoutMs } = {}) {
  const checks = [];
  /**
   * "Never linked" and "linked, config unreadable" used to arrive here as the
   * same `null`, and every branch below turns `null` into "not linked". So a
   * machine whose cloud.json had been shredded was told, four times over, that
   * it had never been linked — and the fix printed beside it was `morning
   * link`, which REPLACES the damaged file and destroys whatever could still
   * have been recovered from it. A diagnostic that erases its own evidence.
   *
   * §38: unreadable is UNKNOWN, and it gets said out loud.
   */
  const metaState = cloudMetaState();
  const meta = metaState.meta;
  if (metaState.state === "unreadable") {
    return [{
      name: "Cloud link",
      ok: false,
      state: "fail",
      required: true,
      detail: `${metaState.path} exists but could not be read (${metaState.error})`
        + " — this machine may still be linked; nothing here can tell you either way,"
        + " and every check below would have to guess",
      fix: `copy ${metaState.path} somewhere safe FIRST — it is the only record of this link —`
        + ` then repair it, or if it is beyond repair: ${RELINK}`,
    }];
  }
  const linked = meta ? linkStatus(env, nowMs) : null;

  // 1 ─ Is this machine linked, and to which workspace?
  if (!meta) {
    checks.push({
      name: "Cloud link",
      ok: false,
      state: "skip",
      required: false,
      detail: "not linked — Mission Control missions will never reach this machine"
        + " (local `morning run` is unaffected)",
      fix: RELINK,
    });
  } else if (meta.revoked_at) {
    checks.push({
      name: "Cloud link",
      ok: false,
      state: "fail",
      required: true,
      detail: `credential revoked ${meta.revoked_at}`
        + `${meta.revoke_reason ? ` — ${meta.revoke_reason}` : ""} · workspace ${meta.workspace_id || "?"}`,
      fix: revokedFix(meta),
    });
  } else if (!linked.ok) {
    checks.push({
      name: "Cloud link",
      ok: false,
      state: "fail",
      required: true,
      // This machine BELIEVES it is linked and is not — the shape of incident 1,
      // where a run that could not authenticate fell through to a login prompt.
      detail: `workspace ${meta.workspace_id || "?"} recorded, but the credential is unusable`
        + ` (${linked.reason}): ${linked.error}`,
      fix: linked.reason === "keychain_unavailable" ? UNLOCK_KEYCHAIN : RELINK,
    });
  } else {
    checks.push({
      name: "Cloud link",
      ok: true,
      state: "pass",
      required: true,
      detail: `workspace ${meta.workspace_id} · ${planeBaseFor(meta, env) || "no plane in the link or the configuration"}`
        + ` · store ${meta.credential_store || "unknown"}`
        + (meta.linked_at ? ` · linked ${meta.linked_at}` : ""),
    });
  }

  // 2 ─ When does the credential expire? Warn BEFORE it dies.
  if (!meta) {
    checks.push({
      name: "Cloud credential",
      ok: false,
      state: "skip",
      required: false,
      detail: "not linked — nothing to expire",
      fix: RELINK,
    });
  } else if (meta.revoked_at) {
    /* A revocation writes the epoch as the expiry, and this row used to read
     * it as a fact: "expired 20734d ago (1970-01-01…)". The credential did not
     * expire in 1970; it was revoked, and the row says that. */
    checks.push({
      name: "Cloud credential",
      ok: false,
      state: "fail",
      required: false,
      detail: `revoked ${meta.revoked_at} — not an expiry; the recorded expiry was cleared by the revocation`,
      fix: revokedFix(meta),
    });
  } else {
    const expAt = meta.token_expires_at ? Date.parse(meta.token_expires_at) : NaN;
    if (!Number.isFinite(expAt)) {
      checks.push({
        name: "Cloud credential",
        ok: false,
        state: "skip",
        required: false,
        detail: "no local expiry recorded — this machine cannot say when the token dies"
          + " (server revocation is authoritative either way)",
        fix: "re-link to record a local TTL, or set MORNING_TOKEN_TTL_MS deliberately",
      });
    } else if (nowMs > expAt) {
      checks.push({
        name: "Cloud credential",
        ok: false,
        state: "fail",
        required: true,
        detail: `expired ${ago(nowMs - expAt)} ago (${meta.token_expires_at})`,
        fix: RELINK,
      });
    } else if (expAt - nowMs <= CREDENTIAL_EXPIRY_WARN_MS) {
      checks.push({
        name: "Cloud credential",
        ok: false,
        state: "warn",
        required: false,
        detail: `expires in ${ago(expAt - nowMs)} (${meta.token_expires_at}) — overnight runs after that will not reach Mission Control`,
        fix: RELINK,
      });
    } else {
      checks.push({
        name: "Cloud credential",
        ok: true,
        state: "pass",
        required: false,
        detail: `valid for ${ago(expAt - nowMs)} (until ${meta.token_expires_at})`,
      });
    }
  }

  // 3 ─ When did this machine last actually succeed against the cloud?
  if (!meta) {
    checks.push({
      name: "Cloud last contact",
      ok: false,
      state: "skip",
      required: false,
      detail: "not linked — no contact to have",
      fix: RELINK,
    });
  } else {
    const last = meta.last_success_at ? Date.parse(meta.last_success_at) : NaN;
    if (!Number.isFinite(last)) {
      checks.push({
        name: "Cloud last contact",
        ok: false,
        state: "warn",
        required: false,
        // Three days of GitHub Actions ticks died without one success and nothing
        // recorded it. "Never" is a finding, not an absence of one.
        detail: "no successful cloud call has ever been recorded on this machine",
        fix: "run `morning usage` (or `morning watch --once`) and watch it reach the cloud",
      });
    } else if (nowMs - last > LAST_CONTACT_WARN_MS) {
      checks.push({
        name: "Cloud last contact",
        ok: false,
        state: "warn",
        required: false,
        detail: `last success ${ago(nowMs - last)} ago (${meta.last_success_at}) — if this machine is meant to be running`
          + " missions, it has not reported in",
        fix: "check the scheduler/`morning watch` log, then re-run `morning doctor`",
      });
    } else {
      checks.push({
        name: "Cloud last contact",
        ok: true,
        state: "pass",
        required: false,
        detail: `last success ${ago(nowMs - last)} ago (${meta.last_success_at})`,
      });
    }
  }

  // 4 ─ Is there an UNCONFIRMED auth failure recorded right now?
  if (!meta) {
    checks.push({
      name: "Cloud auth failures",
      ok: false,
      state: "skip",
      required: false,
      detail: "not linked — no refusals to count",
      fix: RELINK,
    });
  } else if (meta.revoked_at) {
    /* The count is over. A revocation leaves its `auth_failures` behind, and
     * reading them as a live count printed "NOT a revocation yet; 0 more ...
     * would revoke locally" one row under "credential revoked" — two opposite
     * facts about one machine (§38). On a revoked machine this row says what
     * happened, when, and where the refused token went. */
    const noted = meta.auth_failures && typeof meta.auth_failures === "object" ? meta.auth_failures : null;
    const n = Number(noted?.count) || 0;
    checks.push({
      name: "Cloud auth failures",
      ok: false,
      state: "fail",
      required: false,
      detail: `the credential was revoked locally at ${meta.revoked_at}`
        + (n > 0 ? ` after ${n} credential-shaped refusal${n === 1 ? "" : "s"}` : "")
        + (noted?.last_reason ? ` (last: "${noted.last_reason}")` : "")
        + ` · ${quarantineClause(meta)}`,
      fix: revokedFix(meta),
    });
  } else {
    const af = authFailureReport(nowMs);
    if (af.count <= 0) {
      checks.push({
        name: "Cloud auth failures",
        ok: true,
        state: "pass",
        required: false,
        detail: af.expired
          ? `none counting — an earlier refusal aged out of the ${ago(af.window_ms)} window`
          : "none recorded",
      });
    } else {
      checks.push({
        name: "Cloud auth failures",
        ok: false,
        state: "warn",
        required: false,
        // The interval that matters: one refusal seen, not yet a revocation.
        detail: `${af.count} of ${af.revoke_at} credential-shaped refusals recorded since ${af.first_at}`
          + `${af.last_reason ? ` — last: "${af.last_reason}"` : ""}`
          + ` · this is NOT a revocation yet; ${af.remaining} more inside ${ago(af.window_ms)} would revoke locally`,
        fix: "if the platform is rate-limiting you, do nothing — the count clears on the next success;"
          + ` if the token was really revoked: ${RELINK}`,
      });
    }
  }

  // 5 ─ Ask the cloud, once, with a short bound. Reads nothing, writes nothing.
  const probe = await probeCloud({ env, nowMs, fetchImpl, timeoutMs });
  const bound = timeoutMs ?? doctorProbeTimeoutMs(env);
  const where = probe.host ? ` · ${probe.host}` : "";
  const REACH = {
    skipped: {
      state: "skip",
      required: false,
      detail: () => `not probed — ${probe.error || probe.reason}`,
      fix: () => (probe.reason === "no_network_requested" ? "unset MORNING_DOCTOR_NO_NETWORK to probe"
        : probe.reason === "keychain_unavailable" ? UNLOCK_KEYCHAIN
          : RELINK),
    },
    reachable: {
      state: "pass",
      required: true,
      detail: () => `HTTP ${probe.status} in ${probe.elapsed_ms}ms${where}`
        + (probe.plan ? ` · plan ${probe.plan}` : ""),
    },
    refused: {
      state: "fail",
      required: true,
      detail: () => `THE CLOUD REFUSED THIS CREDENTIAL — HTTP ${probe.status}${where}: ${probe.error}`
        + " · doctor did not count this refusal and did not revoke anything",
      // Their own office's Settings page — the hosted one only for the hosted plane (lib/office-link.js).
      fix: () => `confirm on ${settingsPlace(meta, env)} → CLI that the token is still live, then: ${RELINK}`,
    },
    rate_limited: {
      state: "warn",
      required: false,
      detail: () => `THE CLOUD IS RATE-LIMITING THIS MACHINE — HTTP ${probe.status}${where}: ${probe.error}`
        + " · the credential is fine; the platform sends this as 500 and sometimes as a 401 that blames the token",
      fix: () => "wait — this heals in seconds; raise --interval if `morning watch` is polling hard",
    },
    unreachable: {
      state: "warn",
      required: false,
      detail: () => `CANNOT REACH THE CLOUD AT ALL — ${probe.error} · nothing was said about the credential`,
      fix: () => "check network/DNS/proxy, then re-run `morning doctor` (offline is not a broken link)",
    },
    timeout: {
      state: "warn",
      required: false,
      detail: () => `NO ANSWER WITHIN ${bound}ms${where} — the call was accepted and never finished`,
      fix: () => "retry; raise MORNING_DOCTOR_TIMEOUT_MS if this link is genuinely slow",
    },
    server_error: {
      state: "warn",
      required: false,
      detail: () => `the platform answered ${probe.status}${where}: ${probe.error} — their side, not this credential`,
      fix: () => "retry later; if it persists, report the status and time",
    },
    unreadable: {
      state: "warn",
      required: false,
      detail: () => probe.error,
      fix: () => "retry; a 2xx we cannot read is not a success (rule 11)",
    },
    error: {
      state: "warn",
      required: false,
      detail: () => `HTTP ${probe.status}${where}: ${probe.error}`,
      fix: () => "retry; if it persists, report the status and time",
    },
  };
  const shape = REACH[probe.state] || REACH.error;
  checks.push({
    name: "Cloud reachability",
    ok: shape.state === "pass",
    state: shape.state,
    required: shape.required,
    detail: shape.detail(),
    ...(shape.fix ? { fix: shape.fix() } : {}),
    probe_state: probe.state,
  });

  return checks;
}

/**
 * CAN EACH ADVERTISED EXECUTOR ACTUALLY START — asked the way the gate asks.
 *
 * Until 2026-10-07 `doctor` and the pre-claim gate answered two different
 * questions. The gate (`executorStartRefusal` in lib/watch.js) runs
 * `probeExecutorStart`: `<bin> --version` and, for Claude Code,
 * `claude auth status`, each under a deadline. `doctor` ran
 * `checkExecutorReady` — a `--version` with no credential question — and
 * `executionToolsCheck` stays green on PATH presence alone. So a machine whose
 * `claude` was signed out printed ✓ in `doctor` while its worker refused every
 * Claude Code mission it saw.
 *
 * This row is the gate's own function, called with the gate's own arguments,
 * once per tool this machine advertises to Mission Control (`detectWorkerTools`
 * is what the wire carries). A tool the gate would refuse is NEVER a ✓:
 *
 *   - no advertised tool can start → every row is `fail` and `required`: the
 *     gate refuses every mission this machine sees, so the machine is broken;
 *   - another advertised tool CAN start → the refused one is `warn`, not
 *     required. The machine still does work, and an optional tool never
 *     changes the exit code (test/an-optional-tool-that-is-absent-is-not-a-
 *     failure.test.js pins exactly that for a codex Mac with a broken claude).
 *     It is still never green: the cloud keeps routing that tool's missions
 *     here, and the worker keeps refusing them unclaimed.
 *
 * No advertised tool → no rows: "Execution tools" already fails for that, and a
 * second red line for the same absence would be noise.
 *
 * `probe` and `tools` are injectable so a test can hand it an executor that
 * cannot start without depending on what is installed on the test machine.
 */
export async function executorStartChecks({
  tools = detectWorkerTools({ includeDemoScript: false }),
  probe = probeExecutorStart,
  env,
} = {}) {
  const results = await Promise.all((tools || []).map(async (uri) => {
    let r;
    try {
      r = await probe(uri, env ? { env } : {});
    } catch (e) {
      r = {
        ok: false,
        label: uri,
        stage: "unknown",
        credential: "unknown",
        detail: `the start probe itself threw (${e?.message || e}) — whether ${uri} can start is UNKNOWN, and unknown is not ready`,
        fix: null,
      };
    }
    return { uri, r };
  }));
  const anyStarts = results.some(({ r }) => r.ok);
  return results.map(({ uri, r }) => ({
    name: `Executor start · ${uri}`,
    ok: Boolean(r.ok),
    state: r.ok ? "pass" : (anyStarts ? "warn" : "fail"),
    required: !anyStarts,
    detail: r.ok
      ? r.detail
      : `${r.label} cannot start (${r.stage}): ${r.detail} — the worker refuses ${uri} missions before claiming them,`
        + ` and this machine still advertises ${uri} to Mission Control`,
    ...(r.ok ? {} : { fix: r.fix || `repair ${uri} on this machine, then: morning doctor` }),
    probe_stage: r.stage,
    credential: r.credential,
  }));
}

/**
 * THE START PROBE OUTRANKS PRESENCE.
 *
 * "Execution tools" is green on PATH presence and "Claude Code CLI" on a
 * `--version` answer; the executor-start rows ask the gate's own question
 * (`probeExecutorStart`: `--version`, then for Claude Code `claude auth
 * status`). With a signed-out claude doctor printed ✓ Execution tools and
 * ✓ Claude Code CLI beside ✗ Executor start · cli://claude-code — two ticks
 * for a tool the worker refuses before claiming. A row that only saw presence
 * now takes the start row's answer where the two disagree:
 *
 *   - Claude Code CLI: a ✓ becomes the claude start row's state (✗ when no
 *     advertised tool starts, ⚠ when another does), still `required: false`;
 *   - Execution tools: ✗ when no advertised tool starts (the start rows are
 *     already required then, so the exit code is unchanged), otherwise it names
 *     the ones that cannot start.
 *
 * Only a ✓ is touched: a row that already warns or fails keeps its own words.
 * `doctor()` alone — the watch path's preflight — runs no start probe and is
 * not changed.
 *
 * @param {object[]} local  `doctor().checks`
 * @param {object[]} start  `executorStartChecks()`
 */
export function startOutranksPresence(local, start) {
  if (!(start || []).length) return local;
  const uriOf = (row) => row.name.slice("Executor start · ".length);
  const failing = start.filter((r) => !r.ok);
  if (!failing.length) return local;
  const anyStarts = failing.length < start.length;
  return local.map((c) => {
    if (checkState(c) !== "pass") return c;
    if (c.name === "Claude Code CLI") {
      const row = failing.find((r) => uriOf(r) === "cli://claude-code");
      if (!row) return c;
      return {
        ...c,
        ok: false,
        state: row.state,
        required: false,
        detail: `answers --version, but cannot start (${row.probe_stage || "start"}) — see Executor start · cli://claude-code`,
      };
    }
    if (c.name === "Execution tools") {
      const cannot = failing.map(uriOf).join(", ");
      if (anyStarts) return { ...c, detail: `${c.detail} · cannot start: ${cannot}` };
      return {
        ...c,
        ok: false,
        state: "fail",
        detail: `${c.detail} · none of them can start (${cannot}) — see the Executor start rows`,
      };
    }
    return c;
  });
}

/**
 * Local machine + the link to the company, in one report.
 *
 * `doctor()` stays synchronous and local: `morning watch` calls it as a mission
 * preflight and must never be made to wait on the network to start work.
 */
export async function doctorAll(repo = process.cwd(), opts = {}) {
  const local = doctor(repo);
  const start = opts.skipExecutorStart ? [] : await executorStartChecks(opts.executor || {});
  const cloud = await cloudChecks(opts);
  /* Is anyone actually on shift? Imported lazily so `doctor()` — which
   * `morning watch` calls as a mission preflight — never pulls the worker
   * module into its own startup path. These checks are advisory (`required:
   * false`): a machine with no launchd agent is a machine you are watching by
   * hand, which is a warning, not a broken machine. */
  const { workerChecks, companyClockCheck } = await import("./watch.js");
  const worker = opts.skipWorker ? [] : workerChecks(repo, opts.worker || {});
  const clock = companyClockCheck({ env: opts.env || process.env, nowMs: opts.nowMs });
  const checks = [...startOutranksPresence(local.checks, start), ...start, ...cloud, ...worker, clock];
  const ok = checks.every((c) => {
    if (c.required === false) return true;
    return checkState(c) !== "fail";
  });
  return { ok, checks, tools: local.tools, isolation: local.isolation, local_ok: local.ok };
}
