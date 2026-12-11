/**
 * THE STRANGER'S MAC, AS AN ENVIRONMENT — built in one place, so that what
 * `journey.js` gives the worker is something a test can RUN, not a sentence a
 * test greps for.
 *
 * Plain ESM with `node:` imports only: Deno loads it from journey.js, Node
 * loads it from test/a-real-stranger-journey-lends-only-the-keychain-claude-reads.test.js.
 *
 * ── WHAT --real LENDS THE WORKER, AND WHAT IT DOES NOT ─────────────────────
 *
 * The worker's $HOME is the mktemp's own `stranger-mac/home`, scripted and
 * --real alike. Under --real exactly ONE thing in it points outside the mktemp:
 *
 *     <worker home>/Library/Keychains  →  <operator home>/Library/Keychains
 *
 * because that is where the `claude` binary itself resolves its login on
 * macOS. MEASURED 2026-10-07 (exit codes only, no output kept), `claude auth
 * status` with a cleared environment answers 0 with the real $HOME; 1 with an
 * empty $HOME; 0 with an empty $HOME holding only that directory link and
 * $USER set; 1 with a keychain link but no $USER. Whether the MODEL call then
 * succeeds is what a --real run measures. Nothing here reads, copies or
 * prints a credential — the CLI looks it
 * up the way it always does. The DIRECTORY is linked, not the one keychain
 * file, because the keychain is saved by writing a sibling file and renaming
 * it over the old one: through a file link that rename would replace the link
 * with a private copy, and a token Claude Code refreshed during the run would
 * then never reach their real keychain.
 *
 * Everything else the worker resolves from $HOME is the mktemp's: morning's
 * state (MORNING_HOME, and $HOME/.morning would be the mktemp's too), stwin's
 * ledger key ($HOME/.stwin/keys/ledger-hmac), git's global config, and Claude
 * Code's own ~/.claude and ~/.claude.json — so their user-level Claude settings,
 * hooks and CLAUDE.md are not loaded into the run.
 *
 * WHY NO STWIN_KEY_HOME / STWIN_LEDGER_HMAC_KEY. A participant is stripped of
 * both (stwin participant-isolate.js PARTICIPANT_FORBIDDEN_ENV), so its own
 * `stwin` resolves the ledger key from $HOME/.stwin/keys/ledger-hmac (log.js
 * resolveLedgerHmacKey). Measured 2026-10-07, the run before this module:
 * with $HOME the operator's and the runtime keyed by STWIN_LEDGER_HMAC_KEY,
 * the participant read THEIR production key, the two keys disagreed, and every
 * in-participant `stwin` call failed "head auth mismatch". With $HOME the
 * mktemp's and no key in the env, the runtime and the participant resolve the
 * SAME file, and it is a throwaway one.
 *
 * WHAT THIS IS NOT. Not a sandbox. The participant runs SAME-UID, asked for
 * by name (STWIN_PARTICIPANT_SAME_UID=1 — the provisioned `stwin-agent` has no
 * Claude login and cannot traverse the mktemp), so it can still READ anything
 * the operator can — them ~/.morning, ~/.stwin, ~/.claude — by absolute path,
 * and can ask the keychain for anything the keychain hands to a same-uid
 * process. This module decides what the worker is GIVEN, not what a hostile
 * participant could take.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { Buffer } from "node:buffer";
import { platform as osPlatform } from "node:os";
import { join } from "node:path";

/** Where Claude Code's login lives on macOS, relative to a home. */
export const KEYCHAIN_DIR = join("Library", "Keychains");

/** The stranger's Mac inside the journey's mktemp. */
export function macLayout(work) {
  if (!work || !String(work).startsWith("/")) throw new Error(`macLayout: work must be an absolute path (got ${JSON.stringify(work)})`);
  const mac = join(work, "stranger-mac");
  return {
    mac,
    home: join(mac, "home"),
    morningHome: join(mac, "morning-home"),
    checkout: join(mac, "ledger"),
    tmp: join(mac, "tmp"),
  };
}

/**
 * The worker's whole environment (it is spawned with clearEnv).
 *
 * @param {{ work: string, path: string, gitId: Record<string,string>,
 *           real?: null | { claudeBin: string, user: string } }} o
 */
export function workerEnvFor({ work, path, gitId = {}, real = null }) {
  const L = macLayout(work);
  const env = {
    HOME: L.home,
    PATH: path || "/usr/bin:/bin",
    TMPDIR: L.tmp,
    LANG: "en_US.UTF-8",
    MORNING_CREDENTIAL_STORE: "file",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    ...gitId,
  };
  if (!real) return env;
  if (!real.user) throw new Error("workerEnvFor: --real needs the operator's user name — Claude Code's keychain lookup is keyed by it");
  const bin = String(real.claudeBin || "");
  const claudeDir = bin.includes("/") ? bin.slice(0, bin.lastIndexOf("/")) : "";
  return {
    ...env,
    // $HOME stays the mktemp's. USER/LOGNAME are a name, not a file: the
    // keychain item Claude Code reads is keyed by the account name.
    USER: real.user,
    LOGNAME: real.user,
    PATH: claudeDir ? `${claudeDir}:${env.PATH}` : env.PATH,
    MORNING_HOME: L.morningHome,
    STWIN_PARTICIPANT_SAME_UID: "1",
    // A fresh ~/.claude.json has Claude Code's defaults, auto-update among
    // them: a run must not reinstall the operator's `claude` (an npm install
    // into their global prefix) as a side effect.
    DISABLE_AUTOUPDATER: "1",
  };
}

/**
 * --hosted: the stranger has NO Mac. The hosted worker's box inside the
 * journey's mktemp — a sibling of `stranger-mac`, never inside it, so nothing
 * a Mac run leaves can be read as the hosted worker's.
 */
export function hostedLayout(work) {
  if (!work || !String(work).startsWith("/")) throw new Error(`hostedLayout: work must be an absolute path (got ${JSON.stringify(work)})`);
  const host = join(work, "stranger-host");
  return {
    host,
    home: join(host, "home"),
    morningHome: join(host, "morning-home"),
    checkout: join(host, "ledger"),
    tmp: join(host, "tmp"),
  };
}

/** The label the hosted worker registers under (MORNING_MACHINE_LABEL). */
export const HOSTED_MACHINE_LABEL = "stranger-hosted";

/**
 * The hosted worker's whole environment (spawned with clearEnv): what a host
 * that runs `morning watch --hosted` gives it, and nothing of the operator's.
 *
 * The plane credential is SESSIONTWIN_WORKER_TOKEN, the plane is
 * MORNING_API_BASE, every file morning keeps is under MORNING_HOME, and the
 * label is MORNING_MACHINE_LABEL. There is no USER/LOGNAME (no keychain lookup
 * is keyed by anyone) and nothing in $HOME is linked anywhere: the scripted
 * executor needs no login. `token` absent omits SESSIONTWIN_WORKER_TOKEN — the
 * rig's own git and npm calls are given no bearer.
 *
 * @param {{ work: string, path: string, gitId?: Record<string,string>, token?: string, apiBase?: string }} o
 */
export function hostedWorkerEnvFor({ work, path, gitId = {}, token = "", apiBase = "" }) {
  const L = hostedLayout(work);
  const env = {
    HOME: L.home,
    PATH: path || "/usr/bin:/bin",
    TMPDIR: L.tmp,
    LANG: "en_US.UTF-8",
    MORNING_CREDENTIAL_STORE: "file",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    MORNING_HOME: L.morningHome,
    MORNING_MACHINE_LABEL: HOSTED_MACHINE_LABEL,
    ...(apiBase ? { MORNING_API_BASE: String(apiBase) } : {}),
    ...(token ? { SESSIONTWIN_WORKER_TOKEN: String(token) } : {}),
    ...gitId,
  };
  return env;
}

/**
 * Every regular file under `root` (links not followed) whose bytes contain
 * `needle`. Returns paths only — never a line of what matched.
 */
export function filesContaining(root, needle) {
  const found = [];
  if (!needle) throw new Error("filesContaining: an empty needle matches everything");
  const want = Buffer.from(String(needle));
  const walk = (dir) => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory()) { walk(p); continue; }
      if (!st.isFile()) continue;
      let bytes;
      try { bytes = readFileSync(p); } catch { continue; }
      if (bytes.includes(want)) found.push(p);
    }
  };
  walk(root);
  return found;
}

/**
 * Lend the worker the one thing `claude` needs from the operator's home: a
 * link to their keychain directory. Never copies, never reads.
 *
 * @returns {{ lent: Array<{ path: string, target: string }>, reason: string }}
 */
export function lendClaudeLogin({ workerHome, operatorHome, platform = osPlatform() }) {
  if (platform !== "darwin") {
    return { lent: [], reason: `not macOS (${platform}): nothing is lent; \`claude auth status\` in the worker's environment decides whether it can sign in` };
  }
  const target = join(operatorHome, KEYCHAIN_DIR);
  if (!existsSync(target)) return { lent: [], reason: `the operator has no ${target}` };
  const path = join(workerHome, KEYCHAIN_DIR);
  mkdirSync(join(workerHome, "Library"), { recursive: true });
  symlinkSync(target, path);
  return { lent: [{ path, target }], reason: "the keychain directory, where `claude` resolves its own login" };
}

/**
 * Every symlink under `root` (not followed) whose target is outside `inside`.
 * What the worker was lent, as found on disk afterwards rather than as declared.
 */
export function linksOutside(root, inside) {
  const out = [];
  const walk = (dir) => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) {
        const t = readlinkSync(p);
        const abs = t.startsWith("/") ? t : join(dir, t);
        if (!(abs === inside || abs.startsWith(`${inside}/`))) out.push({ path: p, target: t });
      } else if (st.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(root);
  return out;
}

/**
 * What Claude Code's OWN session files, under a projects directory, record of
 * model replies. A reply is an `assistant` entry carrying `message.usage` and
 * a model name that is not Claude Code's `<synthetic>` (the stand-in it writes
 * for an API error, which is not a reply). Counted, never printed: nothing
 * here returns a line of what was said.
 *
 * This is a record the CLI wrote, read back from disk — not a call observed on
 * the wire. A same-uid participant could write such a file; the trailer says
 * where the number came from.
 *
 * @returns {{ looked: boolean, files: number, replies: number }}
 */
export function modelRepliesRecorded(projectsDir) {
  const seen = { looked: false, files: 0, replies: 0 };
  if (!projectsDir || !existsSync(projectsDir)) return seen;
  seen.looked = true;
  const walk = (dir) => {
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory()) { walk(p); continue; }
      if (!st.isFile() || !n.endsWith(".jsonl")) continue;
      seen.files += 1;
      let text = "";
      try { text = readFileSync(p, "utf8"); } catch { continue; }
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        const m = e?.message;
        if (e?.type === "assistant" && m && typeof m.usage === "object" && m.usage
          && typeof m.model === "string" && m.model && m.model !== "<synthetic>") seen.replies += 1;
      }
    }
  };
  walk(projectsDir);
  return seen;
}

/**
 * The --real trailer. Every sentence about what THIS run did is printed only
 * when this run measured it; otherwise the line says what was measured
 * instead, or that it was not.
 *
 *   lent        what lendClaudeLogin returned (null: the run stopped before it)
 *   probeCode   `claude auth status` in the worker's environment (null: never asked)
 *   watchRan    `morning watch` was run with the real executor
 *   record      modelRepliesRecorded(<worker home>/.claude/projects)
 *
 * @returns {string[]}
 */
export function realTrailer({ lent, probeCode, watchRan, record }) {
  const L = lent?.lent || [];
  const out = [];
  out.push(`--real lent the worker, outside the mktemp: ${L.length ? L.map((l) => l.target).join(", ") : "nothing"} (and their user name).`);
  if (!lent) {
    out.push("Its login: NOT_MEASURED — the run stopped before anything was lent or asked.");
  } else if (!L.length) {
    out.push(`No login of the operator's was lent, so none was read through a link (${lent.reason}).`);
  } else if (probeCode === null || probeCode === undefined) {
    out.push("Whether claude resolved its login through that link: NOT_MEASURED — `claude auth status` was never asked in the worker's environment.");
  } else if (probeCode === 0) {
    out.push("Through that link claude resolved its own login (`claude auth status` answered 0 in the worker's environment); it writes the login back there if it refreshes it.");
  } else {
    out.push(`Through that link claude did NOT resolve a login: \`claude auth status\` answered ${probeCode} in the worker's environment.`);
  }
  if (!watchRan) {
    out.push("The model API: NOT_MEASURED — the run stopped before `morning watch` ran the real executor.");
  } else if (record?.replies > 0) {
    out.push(`It called the model API: Claude Code's own session files in the worker's $HOME record ${record.replies} model ${record.replies === 1 ? "reply" : "replies"} (read from those files, not observed on the wire).`);
    out.push(`Those ${record.files} session file(s) went to the worker's $HOME/.claude, inside the mktemp.`);
  } else {
    out.push(`No model reply is recorded: Claude Code's session files in the worker's $HOME number ${record?.files || 0} and hold no reply — this run shows no model API call.`);
  }
  out.push("NOT prevented: a same-uid participant can READ the operator's files by absolute path (them ~/.morning, ~/.stwin, ~/.claude); see worker-env.js.");
  return out;
}
