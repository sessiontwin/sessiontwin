/**
 * Local companion — browser pairs via 127.0.0.1 (no CLI token paste).
 *
 * Security posture (Claude Code-grade local control):
 * - Listen on 127.0.0.1 only
 * - CORS: localhost + sessiontwin.ai + the ONE configured office origin
 *   (`configuredOfficeOrigin`, ruling R6) only — never *.base44.app, never *
 * - Redeem URL pinned: a caller api_base must be on the redeem allowlist, and
 *   a loopback (http) one is honoured only when this companion was itself
 *   started against a loopback plane (dev). Otherwise /connect refuses.
 * - /connect requires companion_nonce from this process (a nonce any local
 *   caller can read from /health — it stops a foreign web page, not a local
 *   process)
 * - /connect (F254): the page hands this process NOTHING the plane issued. It
 *   asks for the device-code pairing (lib/device-connect.js); this process
 *   opens the approval page with its code on this Mac, and the credential
 *   arrives here from the plane after the user approves. A squatter on this port
 *   receives consent ticks, never a capability.
 * - /pair is GONE (SEC-05, 2026-11-13). It linked this Mac to whatever
 *   workspace a caller named, on a nonce any local process reads from /health,
 *   and the product page has not used it since /connect (F254). It now answers
 *   410 `pair_removed` and redeems, writes and starts nothing.
 * - Posture is decided on THIS Mac, never on the wire (SEC-05): same-uid
 *   ("run as my user") and launchd ("keep online") are granted only when the
 *   operator who started this companion granted them (`morning companion
 *   --run-as-my-user --keep-online`, the `grant` option). The page's ticks can
 *   decline a grant, never make one. Default: neither.
 */
import http from "node:http";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { morningHome } from "./paths.js";
import { cloudMetaState } from "./cloud.js";
import { configuredApiBase, configuredPlane, configuredSupabaseRef, normalizeApiBase, planeProblem } from "./plane.js";
import { detectWorkerTools } from "./executor-ready.js";
import { resolveRepoIdentity } from "./repo.js";
import { repoLockKey } from "./repo-lock.js";
import { installWatchAgent } from "./watch.js";
import { connectWithDeviceCode, openInBrowser } from "./device-connect.js";
import { officeFor } from "./office-link.js";
import { absolutePathOnly } from "./which.js";

export const COMPANION_PORT = Number(process.env.MORNING_COMPANION_PORT) || 19234;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING_BIN = join(ROOT, "bin", "morning.js");

/**
 * The origin of the office this machine is configured for — the same answer
 * morning PRINTS (lib/office-link.js `officeFor`: the office recorded with the
 * link, else MORNING_OFFICE_URL, else a distribution's plane.json `office_url`
 * for that plane) — or "" when there is none.
 *
 * Ruling R6 (2026-10-25): a self-hoster's office (https://office.example.com)
 * opened their own Connect page and every call here was refused "origin not
 * allowed", because the allowlist below knew only localhost and the hosted
 * product. It now also admits this ONE origin, compared exactly. Only an https
 * origin whose host is an ordinary DNS name or IP counts: a configured `*`, a
 * wildcard host, or plain http on another host admits nothing (a loopback
 * office is localhost, already admitted). Anything that cannot be read — no
 * link, a malformed setting, a throw — is "" (closed, never open).
 */
export function configuredOfficeOrigin(env = process.env) {
  let cfg = null;
  try { cfg = cloudMetaState().meta; } catch { cfg = null; }
  let url = "";
  try { url = String(officeFor(cfg, env)?.url || ""); } catch { return ""; }
  if (!url) return "";
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return "";
    if (!/^[a-z0-9.-]+$/i.test(u.hostname)) return "";
    return u.origin;
  } catch {
    return "";
  }
}

/** Origins allowed to call companion from a browser. Exact hosts only, never a wildcard. */
export function isAllowedCompanionOrigin(origin) {
  const o = String(origin || "");
  if (!o) return false;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o)) return true;
  if (/^https:\/\/([a-z0-9-]+\.)?sessiontwin\.ai$/i.test(o)) return true;
  const office = configuredOfficeOrigin();
  if (office && o === office) return true;
  return false;
}

/**
 * Redeem hosts the companion may call. Caller api_base is used only if it
 * matches — never an arbitrary URL (SSRF / token exfil).
 * Supabase is pinned to the CONFIGURED project, not every *.supabase.co.
 *
 * 2026-08-21 this file kept its own copy of the project ref, and the drift was
 * fixed by aliasing cloud.js's. 2026-10-24 (Apache-2.0 release): there is no
 * project ref in the source at all. The one derivation is lib/plane.js, read at
 * call time — MORNING_SUPABASE_REF, MORNING_API_BASE or a distribution's
 * plane.json — so the companion and every cloud call resolve the same plane by
 * construction. With none configured this admits NO Supabase project: a page
 * cannot point the companion at one, and the companion itself refuses to start
 * (`morning companion`) or to pair (`/connect`) by name. The plane
 * this Mac is linked to is admitted when it is the plane the companion pins
 * (`pinnedApiBase`: nothing configured, so the link is the plane).
 *
 * `PINNED_SUPABASE_REF` is the configured ref at module load, or "" — kept as
 * an export for callers that name it; nothing in this file reads it.
 */
export const PINNED_SUPABASE_REF = configuredSupabaseRef();

/** True when `raw` is the same functions base as `base` (origin and path, trailing slash ignored). */
function sameBase(raw, base) {
  try {
    const a = new URL(String(raw).trim());
    const b = new URL(String(base).trim());
    return a.origin === b.origin && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

/** The two hosts a plane on this Mac is reached at. One copy (debt D5): both
 *  the operator's allowlist and the companion's loopback test read it. */
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1)$/i;

export function isAllowedRedeemBase(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const host = u.hostname.toLowerCase();
    if (u.protocol === "http:") {
      return LOOPBACK_HOST_RE.test(host);
    }
    if (u.protocol !== "https:") return false;
    if (host === "sessiontwin-ai.base44.app" && path === "/api/functions") return true;
    const ref = configuredSupabaseRef();
    if (ref && host === `${ref}.supabase.co` && path.endsWith("/functions/v1")) return true;
    const plane = configuredApiBase();
    if (plane && sameBase(raw, plane)) return true;
    // The plane the companion PINS — the configured one, else this Mac's own
    // link (cloud.json api_base), exactly as `pinnedApiBase` resolves it. A Mac
    // linked before 2026-10-24 with no plane.json and no setting pinned its
    // linked plane while this allowlist refused it: two gates, one plane, two
    // answers (P4, 2026-10-28; test/a-mac-pairs-with-the-plane-it-is-linked-to).
    // Only the pinned plane: with a plane configured, a different linked plane
    // is not admitted, and a malformed setting or an unreadable link pins "".
    const pinned = pinnedApiBase("");
    if (pinned && sameBase(raw, pinned)) return true;
    if (
      (host === "sessiontwin.ai" || host.endsWith(".sessiontwin.ai"))
      && (path === "/api/functions" || path.endsWith("/functions/v1"))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** True for an http://localhost or http://127.0.0.1 base — a plane on this Mac. */
export function isLoopbackBase(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "http:" && LOOPBACK_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Whether a CALLER-supplied redeem base may be used by a companion pinned to
 * `pinned`. `isAllowedRedeemBase` admits loopback for the operator's own CLI
 * (`morning connect --api`); the companion is different, because anything on
 * this Mac can reach it — another uid, the isolated participant (its sandbox
 * allows localhost:*), any http://localhost page — and read its nonce. A
 * loopback base from such a caller would redeem against a plane IT runs and
 * overwrite their link (F78, 2026-09-29). So loopback is honoured only when the
 * companion itself was started against a loopback plane: the operator's dev
 * choice, never the caller's.
 */
export function isAllowedCallerRedeemBase(raw, pinned) {
  if (!isAllowedRedeemBase(raw)) return false;
  return !isLoopbackBase(raw) || isLoopbackBase(pinned);
}

/**
 * The plane this companion pairs with: a valid explicit override (dev may use
 * http://127.0.0.1), else the configured plane (lib/plane.js), else the plane
 * this Mac is already linked to — its own earlier choice, so a hosted Mac whose
 * link was refused can pair again. "" when there is none: the caller refuses
 * by name (`companionPlaneProblem`). There is no production fallback.
 */
export function pinnedApiBase(envOverride = process.env.MORNING_API_BASE) {
  const fromEnv = normalizeApiBase(envOverride);
  if (fromEnv) return fromEnv;
  // A setting that is present but malformed is refused, not skipped (rule 11).
  if (configuredPlane()?.error) return "";
  const configured = configuredApiBase();
  if (configured) return configured;
  // The link's RECORD, not its credential: a Mac whose token was refused or
  // revoked still knows which plane it belongs to, and that is when it re-pairs.
  let linked = "";
  try {
    const meta = cloudMetaState().meta;
    linked = normalizeApiBase(meta?.api_base || meta?.api) || "";
  } catch { /* no readable link: no plane */ }
  return linked;
}

/** The sentence a companion with no plane refuses with. */
export function companionPlaneProblem() {
  return planeProblem(process.env, undefined, "the companion");
}

export function mintCompanionNonce() {
  return randomBytes(24).toString("hex");
}

function cors(res, origin) {
  const o = String(origin || "");
  if (isAllowedCompanionOrigin(o)) {
    res.setHeader("Access-Control-Allow-Origin", o);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Vary", "Origin");
  } else {
    // Do not reflect foreign origins — including *.base44.app.
    res.setHeader("Access-Control-Allow-Origin", "null");
    res.setHeader("Vary", "Origin");
  }
}

function send(res, status, body, origin) {
  cors(res, origin);
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  try {
    for await (const c of req) chunks.push(c);
  } catch {
    // The client hung up mid-body (ECONNRESET / "aborted"): no request to read.
    return null;
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

/* ────────────────── the watch's own diagnosis, made readable ─────────────────
 *
 * MEASURED GAP. The companion spawned `morning watch` with `stdio: "ignore"`,
 * so every sentence that child ever said about itself went to /dev/null. When
 * the watch then failed `doctor()` — and on a fresh Mac the dominant cause is
 * Participant isolation, whose remedy needs admin rights — the founder saw a
 * bounce back to /onboarding/setup and NOT ONE WORD anywhere about why. A
 * refusal nobody can read is the same outage as no refusal at all.
 *
 * Two channels, because they answer different questions:
 *
 *   the log     everything the child said, appended forever, for a human who
 *               is already looking. `~/.morning/watch/watch-<key>.log`.
 *   the status  ONE machine-readable record of the last thing the watch
 *               refused to do, for the browser that polls /health every 4s.
 *               `~/.morning/watch/<key>.status.json`.
 *
 * WHY THESE LIVE HERE and not in watch.js: the companion is the reader — it
 * serves /health — and it is also the process that chooses where the child's
 * output goes. The watch is one writer of the status file; the companion owns
 * the contract. watch.js imports these; nothing here imports watch.js.
 *
 * §38: the status file records FAILURES only. Its absence means "no failure
 * has been recorded on this machine", which is not a claim that the watch is
 * running, or healthy, or that one was ever started. `/health` says so.
 */

/** ~/.morning/watch — the same state dir the watch heartbeat already uses. */
export function watchStateDir() {
  return join(morningHome(), "watch");
}

/** Stable per-repo path for a companion-spawned watch's stdout + stderr. */
export function companionWatchLogPath(repo) {
  return join(watchStateDir(), `watch-${repoLockKey(repo)}.log`);
}

/** Stable per-repo path for the last refusal the watch recorded. */
export function watchStatusPath(repo) {
  return join(watchStateDir(), `${repoLockKey(repo)}.status.json`);
}

/**
 * Stable per-repo path for the last INFORMATIONAL cycle result the watch
 * recorded — never a failure. Kept in a file separate from `watchStatusPath`
 * on purpose: `readWatchFailure` asserts `ok === false` as its whole
 * contract, and a successful "nothing to claim, but other repos have work"
 * cycle must never be able to satisfy that filter by sharing its storage.
 */
export function watchNotePath(repo) {
  return join(watchStateDir(), `${repoLockKey(repo)}.note.json`);
}

/**
 * `~/.morning/…` instead of `/Users/<name>/.morning/…`.
 *
 * A human can still find the file, and the account name does not travel to a
 * web page. Same reason `localSnapshot` withholds the absolute repo path from
 * a browser: findable is the requirement, not verbatim.
 */
export function tildePath(p, home = homedir()) {
  const s = String(p || "");
  const h = String(home || "");
  if (!h || h === "/") return s;
  return s === h ? "~" : s.startsWith(`${h}/`) ? `~${s.slice(h.length)}` : s;
}

/**
 * A sentence the companion composed about this Mac — a launchd outcome — as a
 * browser may read it: `tildePath` applied INSIDE the text, to every place the
 * repo or their home appears, including the `/private/…` realpath macOS hands
 * back for a path under `/var` or `/tmp`. A repo outside their home is named by
 * its folder name, the way `localSnapshot` names it (`repo_identity`).
 *
 * Why: `connect.launchd.detail` is `installWatchAgent`'s own words — "refusing
 * to put a worker on shift at /Users/<account>/…", "installed · /Users/<account>/
 * Library/LaunchAgents/…" — and `/health` answers an allowed browser origin. The
 * account name does not travel to a web page (2026-10-08, the verifier's
 * refutation of the first keep-online fix).
 */
export function withoutAbsolutePaths(text, { repo = "", home = homedir() } = {}) {
  let s = String(text ?? "");
  const variants = (p) => {
    const out = new Set();
    const raw = String(p || "").replace(/\/+$/, "");
    if (!raw || raw === "/") return out;
    out.add(raw);
    try {
      out.add(realpathSync(raw));
    } catch {
      /* gone, or never on disk: the spelling given is the one to withhold */
    }
    return out;
  };
  const swaps = [];
  const homeNames = variants(home);
  for (const r of variants(repo)) {
    let shown = basename(r);
    for (const h of homeNames) if (r === h || r.startsWith(`${h}/`)) shown = tildePath(r, h);
    swaps.push([r, shown]);
  }
  for (const h of homeNames) swaps.push([h, "~"]);
  // Longest first: "/private/var/…/home" contains "/var/…/home".
  swaps.sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of swaps) {
    // Whole path names only: /Users/al is not a prefix of /Users/alice.
    const re = new RegExp(`(?<![A-Za-z0-9._-])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^A-Za-z0-9._-])`, "g");
    s = s.replace(re, to);
  }
  return s;
}

/**
 * Persist the refusal so something other than a discarded stdout knows it.
 *
 * Best effort by construction: a watch must not die because it could not write
 * a note about why it will not work.
 *
 * @param {string} repo
 * @param {{ phase: string, error: string, blocked?: object, repo_mismatch?: object }} failure
 */
export function recordWatchFailure(repo, failure = {}) {
  const record = {
    at: new Date().toISOString(),
    ok: false,
    phase: String(failure.phase || "watch"),
    error: String(failure.error || "watch cycle failed"),
    ...(failure.blocked ? { blocked: failure.blocked } : {}),
    ...(failure.repo_mismatch ? { repo_mismatch: failure.repo_mismatch } : {}),
  };
  try {
    mkdirSync(watchStateDir(), { recursive: true, mode: 0o700 });
    writeFileSync(watchStatusPath(repo), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  } catch {
    /* best effort — see above */
  }
  return record;
}

/** @returns {object|null} the recorded failure, or null if none is on disk. */
export function readWatchFailure(repo) {
  try {
    const raw = JSON.parse(readFileSync(watchStatusPath(repo), "utf8"));
    return raw && raw.ok === false ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Withdraw a refusal this cycle just disproved — and ONLY that one.
 *
 * Clearing unconditionally would let a passing `doctor()` erase a repo
 * mismatch that is still true, which is the same fiction in the other
 * direction. A record from a different phase is left exactly where it is.
 */
export function clearWatchFailure(repo, phase) {
  const held = readWatchFailure(repo);
  if (!held || held.phase !== String(phase)) return false;
  try {
    unlinkSync(watchStatusPath(repo));
    return true;
  } catch {
    return false;
  }
}

/**
 * Persist a successful-but-worth-saying cycle result — e.g. "nothing to
 * claim here, but other repos have queued work". `ok: true` always; this is
 * `recordWatchFailure`'s sibling, not its replacement, and the two never
 * share a file (see `watchNotePath`).
 *
 * @param {string} repo
 * @param {{ phase: string, error: string, note?: object, repo_mismatch?: object }} info
 */
export function recordWatchNote(repo, info = {}) {
  const record = {
    at: new Date().toISOString(),
    ok: true,
    phase: String(info.phase || "note"),
    error: String(info.error || ""),
    ...(info.note ? { note: info.note } : {}),
    ...(info.repo_mismatch ? { repo_mismatch: info.repo_mismatch } : {}),
  };
  try {
    mkdirSync(watchStateDir(), { recursive: true, mode: 0o700 });
    writeFileSync(watchNotePath(repo), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  } catch {
    /* best effort — see recordWatchFailure */
  }
  return record;
}

/** @returns {object|null} the recorded note, or null if none is on disk. */
export function readWatchNote(repo) {
  try {
    const raw = JSON.parse(readFileSync(watchNotePath(repo), "utf8"));
    return raw && raw.ok === true ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Withdraw a note this cycle just disproved — and ONLY that one. Same rule
 * as `clearWatchFailure`: a note from a different phase is left alone.
 */
export function clearWatchNote(repo, phase) {
  const held = readWatchNote(repo);
  if (!held || held.phase !== String(phase)) return false;
  try {
    unlinkSync(watchNotePath(repo));
    return true;
  } catch {
    return false;
  }
}

/**
 * What /health tells a browser (and a curl) about the watch this companion
 * would have started. Paths always; a failure only when one was recorded.
 */
function watchReport(repo, { absolute = false } = {}) {
  const log = companionWatchLogPath(repo);
  const show = (p) => (absolute ? p : tildePath(p));
  return {
    log: show(log),
    /* Whether the FILE exists — not whether a watch is running. A companion
     * that never spawned one has no log, and says so. */
    log_present: existsSync(log),
    status_file: show(watchStatusPath(repo)),
    /* null = no failure recorded. NOT "the watch is fine". §38. */
    last_failure: readWatchFailure(repo),
    note_file: show(watchNotePath(repo)),
    /* null = nothing worth saying recorded. A populated `last_note` is
     * `ok: true` by construction — see `recordWatchNote` — and must never be
     * read as a reason to mark this worker unhealthy. */
    last_note: readWatchNote(repo),
  };
}

/**
 * Spawn the watch with its output pointed at a file somebody can open.
 *
 * `spawnFn` is injected so tests can prove the stdio wiring without leaving a
 * real long-lived worker behind.
 *
 * @returns {{ pid: number|null, log: string|null, log_error: string|null }}
 *   `log: null` means the log could not be opened and the child's output is
 *   discarded again — reported, never hidden.
 */
/**
 * The environment a worker runs in when its owner chose, on the connect page,
 * to let the agent run as their own macOS user. Same-uid is the only posture
 * that can do governed work today (stwin/src/participant-isolate.js: an
 * isolated user cannot reach the ledger key), and stwin refuses it unless it
 * is asked for by name — so it is asked for here, and only when the user ticked
 * the box. Policy and approvals are unchanged; what the user gives up is uid
 * isolation, and the page says so in those words.
 */
export function sameUidEnv(env = process.env) {
  return { ...env, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" };
}

/**
 * The environment a worker runs in when the user did NOT tick the box: the
 * companion's own, minus the two same-uid names. Without this, a companion
 * started from a shell that happened to export them handed same-uid to the
 * watch and into the launchd plist while the companion answered
 * `run_as_my_user: false` (review, 2026-09-24). Their tick, behind this Mac's
 * own grant (SEC-05), is the only grant.
 */
export function withoutSameUid(env = process.env) {
  const { STWIN_ALLOW_SAME_UID_PARTICIPANT: _a, STWIN_PARTICIPANT_SAME_UID: _b, ...rest } = env;
  return rest;
}

export function startWatch(repoPath, { spawnFn = spawn, env = process.env } = {}) {
  const log = companionWatchLogPath(repoPath);
  let fd = null;
  let log_error = null;
  try {
    mkdirSync(watchStateDir(), { recursive: true, mode: 0o700 });
    fd = openSync(log, "a", 0o600);
  } catch (e) {
    fd = null;
    log_error = (e?.message || String(e)).slice(0, 240);
  }
  const child = spawnFn(
    process.execPath,
    [MORNING_BIN, "watch", "--repo", repoPath, "--interval", "15"],
    {
      detached: true,
      /* Both streams into one file, in order — the same shape the launchd
       * agent uses, so the founder reads one thing either way. */
      stdio: fd === null ? "ignore" : ["ignore", fd, fd],
      // cwd is their repository: a relative PATH entry would resolve into it (SEC-31).
      env: { ...env, PATH: absolutePathOnly(env.PATH, { outside: [repoPath] }) },
      cwd: repoPath,
    },
  );
  if (fd !== null) {
    try {
      closeSync(fd);
    } catch {
      /* the child holds its own descriptor */
    }
  }
  child?.unref?.();
  return { pid: child?.pid ?? null, log: fd === null ? null : log, log_error };
}

/**
 * Keep this Mac on shift after it sleeps: the package's own launchd install
 * (`installWatchAgent`, the one `morning watch install` uses), with the posture
 * this pair was granted.
 *
 * Until 2026-09-24 this shelled to `../../scripts/install-morning-watch-launchd.sh`
 * — a file in the founder's workspace, outside this package — so on every Mac
 * a stranger installed from the download it answered "installer missing", and
 * the pair fell back to a watch that dies with the Mac's sleep. And the script
 * ran with the companion's own environment, so a worker the user had ticked "run as
 * my macOS user" for went on shift WITHOUT it and stopped at isolation.
 *
 * The posture is forwarded, never minted: only the keys present in `env` travel
 * into the plist — the same rule `morning watch install` follows — and `env`
 * carries the grant only when `/connect` built it from their tick AND this
 * Mac's grant (`effectivePosture`, SEC-05).
 *
 * @param {string} repoPath
 * @param {{ env?: NodeJS.ProcessEnv, installer?: typeof installWatchAgent }} [opts]
 * @returns {{ ok: boolean, detail: string, env_keys?: string[] }}
 */
export function installLaunchdWatch(repoPath, { env = process.env, installer = installWatchAgent } = {}) {
  if (process.platform !== "darwin" && installer === installWatchAgent) {
    return { ok: false, detail: "launchd is macOS-only" };
  }
  const forwarded = {};
  for (const k of ["MORNING_CREDENTIAL_STORE", "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID"]) {
    if (env[k]) forwarded[k] = env[k];
  }
  /* MORNING_HOME too, resolved by the one resolver — exactly as `morning watch
   * install` does (bin/morning.js). The companion saved the link under it; a
   * worker without it reads $HOME/.morning, a different link or none. A
   * relative or in-repo value is refused here, never written into a plist the
   * worker would refuse at boot. */
  if (env.MORNING_HOME) {
    try {
      forwarded.MORNING_HOME = morningHome({ env });
    } catch (e) {
      return { ok: false, detail: (e?.message || String(e)).slice(0, 240) };
    }
  }
  let r;
  try {
    r = installer({ repo: repoPath, namedRepo: true, enforceTarget: true, env: forwarded });
  } catch (e) {
    return { ok: false, detail: (e?.message || String(e)).slice(0, 240) };
  }
  const ok = Boolean(r?.ok);
  const detail = ok
    ? `${r.action || "installed"}${r.plist ? ` · ${r.plist}` : ""}`
    : String(r?.error || r?.action || "install failed").slice(0, 240);
  return { ok, detail, env_keys: Object.keys(forwarded) };
}

/** The module's own installLaunchdWatch, for the server's bound seam below. */
const installLaunchdWatchWith = (repoPath, opts) => installLaunchdWatch(repoPath, opts);

function localSnapshot(repo, { includeAbsolutePath = false } = {}) {
  const snap = {
    repo_identity: resolveRepoIdentity(repo),
    tools: detectWorkerTools(),
    platform: process.platform,
    launchd_available: process.platform === "darwin",
  };
  if (includeAbsolutePath) snap.repo = repo;
  return snap;
}

/**
 * The posture THIS Mac's operator granted when the user started the companion
 * (SEC-05). Strictly-true flags only; anything else — absent, a string, a
 * truthy accident — grants nothing. The page's ticks can narrow this, never
 * widen it: `effectivePosture`.
 *
 * @param {{ runAsMyUser?: unknown, keepOnline?: unknown } | null | undefined} grant
 * @returns {{ runAsMyUser: boolean, keepOnline: boolean }}
 */
export function localGrant(grant) {
  return {
    runAsMyUser: grant?.runAsMyUser === true,
    keepOnline: grant?.keepOnline === true,
  };
}

/**
 * What a /connect actually gets: the page's tick AND this Mac's grant, each
 * strictly true. `declined` names what the page asked for that this Mac did
 * not grant — said back to the page, never silently dropped (rule 7).
 */
export function effectivePosture(body, grant) {
  const g = localGrant(grant);
  const askedRunAsMe = body?.run_as_my_user === true;
  const askedLaunchd = body?.install_launchd === true;
  const declined = [];
  if (askedRunAsMe && !g.runAsMyUser) declined.push("run_as_my_user");
  if (askedLaunchd && !g.keepOnline) declined.push("install_launchd");
  return {
    runAsMe: askedRunAsMe && g.runAsMyUser,
    wantLaunchd: askedLaunchd && g.keepOnline,
    declined,
  };
}

/** The sentence a page reads when it asked for a posture this Mac did not grant. */
export function notGrantedHere(declined) {
  if (!declined?.length) return null;
  const flags = declined.map((k) => (k === "run_as_my_user" ? "--run-as-my-user" : "--keep-online")).join(" ");
  return `this Mac did not grant ${declined.join(" and ")} — the page cannot grant it. `
    + `Start the helper again and allow it on this Mac (morning companion ${flags}).`;
}

/**
 * @param {{ port?: number, repo?: string, onLog?: (msg: string) => void,
 *           apiBase?: string, spawnFn?: Function,
 *           grant?: { runAsMyUser?: boolean, keepOnline?: boolean },
 *           idleMs?: number, onIdle?: () => void }} [opts]
 */
export async function startCompanionServer(opts = {}) {
  const port = opts.port || COMPANION_PORT;
  const repo = opts.repo || process.cwd();
  const onLog = opts.onLog || ((m) => console.log(m));
  const spawnFn = opts.spawnFn || spawn;
  const apiBase = pinnedApiBase(opts.apiBase);
  const connectFn = opts.connectFn || connectWithDeviceCode;
  const openBrowser = opts.openBrowser || openInBrowser;
  const companionNonce = mintCompanionNonce();
  /* SEC-05: decided by whoever started this process, on this Mac. */
  const grant = localGrant(opts.grant);
  /* The launchd install this server performs. Injected only by tests, so a
   * refused or successful install can be proven without reaching launchd. The
   * local name shadows the module's on purpose: every call below goes through
   * it, with the env their tick built and nothing else changed. */
  const launchdInstaller = opts.launchdInstaller || installWatchAgent;
  const installLaunchdWatch = (repoPath, o) => installLaunchdWatchWith(repoPath, { ...o, installer: launchdInstaller });
  let lastPair = null;
  /* The device-code pairing /connect started: its state only, never its code. */
  let connecting = null;

  /* The plane a caller's api_base may point this companion at (F78), shared
   * by /connect (and by /pair until SEC-05 removed it). `{ refused }` is a
   * 403 with that sentence. */
  function redeemBaseFor(requestedBase) {
    // No plane pinned: nothing to pair with, whatever the caller names (rule 7).
    if (!apiBase) return { refused: companionPlaneProblem() };
    if (!requestedBase) return { base: apiBase };
    if (isAllowedCallerRedeemBase(requestedBase, apiBase)) {
      return { base: requestedBase.replace(/\/$/, "") };
    }
    if (isLoopbackBase(requestedBase)) {
      // A plane on this Mac that this companion was not started against:
      // refuse loudly and write nothing (F78). Ignoring it would still
      // redeem the caller's pair_id against their real plane.
      onLog("refused caller api_base: loopback plane, companion not started against one");
      return { refused: "api_base refused: this companion pairs only with the plane it was started against" };
    }
    onLog("ignoring caller api_base (not on redeem allowlist)");
    return { base: apiBase };
  }

  /* A launchd outcome as this caller may read it: a browser gets the detail
   * with every absolute path to their home or the repo withheld (see
   * withoutAbsolutePaths); a curl (no Origin) gets it verbatim, like the
   * rest of /health. null: "keep online" was not asked for. */
  function launchdOutcome(l, { fromBrowser }) {
    if (!l) return null;
    const detail = String(l.detail ?? "");
    return { ok: Boolean(l.ok), detail: fromBrowser ? withoutAbsolutePaths(detail, { repo }) : detail };
  }

  /* Linked: start the worker with the posture `effectivePosture` decided —
   * their tick on the page AND this Mac's grant (SEC-05). */
  function goOnShift({ workspace_id, watch, wantLaunchd, runAsMe }) {
    const watchEnv = runAsMe ? sameUidEnv(process.env) : withoutSameUid(process.env);
    let watch_pid = null;
    let started = null;
    let launchd = null;
    if (wantLaunchd) {
      launchd = installLaunchdWatch(repo, { env: watchEnv });
      if (!launchd.ok && watch) {
        started = startWatch(repo, { spawnFn, env: watchEnv });
      }
    } else if (watch) {
      started = startWatch(repo, { spawnFn, env: watchEnv });
    }
    if (started) {
      watch_pid = started.pid;
      if (started.log_error) {
        onLog(`! watch output could not be logged: ${started.log_error}`);
      }
    }
    const snap = localSnapshot(repo, { includeAbsolutePath: false });
    lastPair = {
      workspace_id,
      at: new Date().toISOString(),
      tools: snap.tools,
      repo_identity: snap.repo_identity,
      watch_pid,
      run_as_my_user: runAsMe,
      launchd: launchd ? { ok: launchd.ok, detail: launchd.detail } : null,
    };
    onLog(`✓ Paired workspace ${workspace_id}`
      + (launchd?.ok ? " · launchd installed" : "")
      // The user asked to stay online and it was not set up: say so, and why.
      + (launchd && !launchd.ok ? ` · launchd NOT installed: ${launchd.detail}` : "")
      + (watch_pid ? ` · watch pid ${watch_pid}` : "")
      + (started?.log ? ` · log ${started.log}` : ""));
    return { snap, watch_pid, started, launchd };
  }

  // DNS rebinding (F79): a rebound page's same-origin GET carries no Origin,
  // so Origin alone would hand it the nonce and the absolute repo path. The
  // Host header is the one thing such a page cannot choose.
  const ownHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  /* One broken request must never take the companion down (2026-10-08): the
   * handler is async, and a rejection out of it is an unhandled rejection,
   * which exits the process the connect page depends on. */
  const server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      onLog(`! request failed: ${(e?.message || String(e)).slice(0, 240)}`);
      if (!res.headersSent && !res.destroyed) {
        const bad = e?.code === "ERR_INVALID_URL";
        try {
          send(res, bad ? 400 : 500, { error: bad ? "invalid request target" : "internal error" }, req.headers?.origin || "");
        } catch {
          /* the socket is gone; nothing left to answer */
        }
      }
    }
  });

  /* Idle timeout (SEC-05 hardening): a companion nobody has asked anything
   * of for `idleMs` closes, so a helper window left open is not a pairing
   * door forever. Never while a pairing waits for their approval. 0: none. */
  const idleMs = Number(opts.idleMs) > 0 ? Number(opts.idleMs) : 0;
  let idleTimer = null;
  function armIdle() {
    if (!idleMs) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (connecting?.state === "waiting") {
        armIdle();
        return;
      }
      onLog(`companion idle for ${Math.round(idleMs / 1000)}s — closing. Open the helper again to connect.`);
      server.close();
      server.closeAllConnections?.();
      opts.onIdle?.();
    }, idleMs);
    idleTimer.unref?.();
  }
  server.on("close", () => { if (idleTimer) clearTimeout(idleTimer); });

  async function handle(req, res) {
    armIdle();
    const origin = req.headers.origin || "";
    if (!ownHosts.has(String(req.headers.host || "").toLowerCase())) {
      send(res, 403, { error: "host not allowed" }, origin);
      return;
    }
    if (req.method === "OPTIONS") {
      if (!isAllowedCompanionOrigin(origin)) {
        send(res, 403, { error: "origin not allowed" }, origin);
        return;
      }
      cors(res, origin);
      // A public https page reaching loopback is a private-network request:
      // Chrome's preflight asks, and drops the real call unless we say yes.
      // Granted only here, after the origin passed the allow-list above.
      if (String(req.headers["access-control-request-private-network"] || "").toLowerCase() === "true") {
        res.setHeader("Access-Control-Allow-Private-Network", "true");
      }
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const originOk = !origin || isAllowedCompanionOrigin(origin);

    if (req.method === "GET" && url.pathname === "/health") {
      if (origin && !originOk) {
        send(res, 403, { error: "origin not allowed" }, origin);
        return;
      }
      // Same-origin / curl (no Origin): full snapshot. Browser: identity + nonce only.
      const fromBrowser = Boolean(origin);
      send(res, 200, {
        ok: true,
        service: "morning-companion",
        companion_nonce: companionNonce,
        ...localSnapshot(repo, { includeAbsolutePath: !fromBrowser }),
        /* The watch's own diagnosis. `ok: true` above is this SERVER answering;
         * it never spoke for the worker, and now it does not have to. */
        watch: watchReport(repo, { absolute: !fromBrowser }),
        last_pair: lastPair
          ? {
            workspace_id: lastPair.workspace_id,
            at: lastPair.at,
            repo_identity: lastPair.repo_identity,
          }
          : null,
        /* The pairing /connect started: waiting | linked | failed, and why.
         * Never its code — that is shown on this Mac only. */
        connect: connecting
          ? {
            state: connecting.state,
            reason: connecting.reason || null,
            at: connecting.at,
            /* The posture this pairing will run with: the first caller's
             * ticks AND this Mac's own grant (SEC-05), so false means not
             * ticked or not granted here. */
            run_as_my_user: connecting.run_as_my_user === true,
            install_launchd: connecting.install_launchd === true,
            /* What the page asked for that this Mac did not grant, in words. */
            not_granted: connecting.not_granted || null,
            /* { ok, detail } once linked with "keep online" ticked; null when
             * it was not asked for or the pairing is not linked yet. */
            launchd: launchdOutcome(connecting.launchd, { fromBrowser }),
          }
          : null,
      }, origin);
      return;
    }

    if (req.method === "POST" && url.pathname === "/connect") {
      if (origin && !originOk) {
        send(res, 403, { error: "origin not allowed" }, origin);
        return;
      }
      const body = await readJson(req);
      if (!body) {
        send(res, 400, { error: "invalid JSON" }, origin);
        return;
      }
      const nonce = String(body.companion_nonce || "").trim();
      if (!nonce || nonce !== companionNonce) {
        send(res, 403, {
          error: "companion_nonce required — GET /health from this companion first",
        }, origin);
        return;
      }
      const target = redeemBaseFor(String(body.api_base || "").trim());
      if (target.refused) {
        send(res, 403, { error: target.refused }, origin);
        return;
      }
      if (connecting?.state === "waiting") {
        send(res, 409, {
          error: "this Mac is already waiting for approval — approve it on the page it opened, or let it expire",
          state: "waiting",
          /* What the pending pairing will do once approved — chosen by the
           * caller that asked first, not by this one. */
          run_as_my_user: connecting.run_as_my_user,
          install_launchd: connecting.install_launchd,
        }, origin);
        return;
      }
      /* SEC-05: the page's ticks AND this Mac's grant, each strictly true.
       * A caller on the wire can decline a grant, never make one. */
      const posture = effectivePosture(body, grant);
      const shift = {
        watch: body.start_watch !== false,
        wantLaunchd: posture.wantLaunchd,
        runAsMe: posture.runAsMe,
      };
      const not_granted = notGrantedHere(posture.declined);
      if (not_granted) onLog(`! ${not_granted}`);
      const mine = {
        state: "waiting",
        reason: null,
        at: new Date().toISOString(),
        run_as_my_user: shift.runAsMe,
        install_launchd: shift.wantLaunchd,
        not_granted,
      };
      connecting = mine;
      Promise.resolve()
        .then(() => connectFn({ apiBase: target.base, openBrowser, log: onLog }))
        .then((r) => {
          if (!r?.ok) {
            onLog(`✗ Not linked — ${r?.error || "pairing failed"}`);
            Object.assign(mine, { state: "failed", reason: String(r?.reason || "failed"), at: new Date().toISOString() });
            return;
          }
          const { launchd } = goOnShift({ workspace_id: String(r.workspace_id || ""), ...shift });
          Object.assign(mine, {
            state: "linked",
            reason: null,
            at: new Date().toISOString(),
            /* Whether "keep the company online" was honoured. null: not asked. */
            launchd: launchd ? { ok: launchd.ok, detail: launchd.detail } : null,
          });
        })
        .catch((e) => {
          onLog(`✗ Not linked — ${e?.message || e}`);
          Object.assign(mine, { state: "failed", reason: "error", at: new Date().toISOString() });
        });
      send(res, 202, {
        ok: true,
        state: "waiting",
        run_as_my_user: shift.runAsMe,
        install_launchd: shift.wantLaunchd,
        not_granted,
        note: "This Mac opened the approval page in your browser. Approve it signed in as the owner.",
      }, origin);
      return;
    }

    /* SEC-05 (2026-11-13): /pair linked this Mac to whatever workspace the
     * body named, gated by a nonce any local process reads from /health. The
     * product page has not called it since /connect (F254). It is refused by
     * name for every caller and method: nothing is redeemed, written or started. */
    if (url.pathname === "/pair") {
      send(res, 410, {
        error: "/pair was removed — connect this Mac from the Connect page, which shows a code you approve",
        reason: "pair_removed",
      }, origin);
      return;
    }

    send(res, 404, { error: "not found" }, origin);
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  armIdle();
  const snap = localSnapshot(repo, { includeAbsolutePath: true });
  onLog(`morning companion listening on http://127.0.0.1:${port}`);
  onLog(`  granted on this Mac: run as my user ${grant.runAsMyUser ? "YES" : "no"} · keep online ${grant.keepOnline ? "YES" : "no"}`
    + (idleMs ? ` · closes after ${Math.round(idleMs / 60000)} min idle` : ""));
  onLog(`  repo ${snap.repo}`);
  onLog(`  identity ${snap.repo_identity}`);
  onLog(`  api ${apiBase}`);
  onLog(`  tools ${snap.tools.join(", ") || "(none detected)"}`);
  onLog(`  watch log ${companionWatchLogPath(repo)}`);
  onLog(`  In SessionTwin: Connect Mac — this Mac opens a code for you to approve.`);
  onLog(`  Health: curl -s http://127.0.0.1:${port}/health`);

  return server;
}
