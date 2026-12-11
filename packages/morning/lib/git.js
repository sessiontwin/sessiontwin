/**
 * EVERY GIT MORNING RUNS IN A REPOSITORY GOES THROUGH HERE.
 *
 * The repository is one the participant could write, `.git/config` included,
 * and morning runs git in it as the founder. A repository's own config can
 * name programs git will run on an ordinary read. Measured, git 2.43, with
 * each planted in the repository's own config:
 *
 *   git status      core.fsmonitor, the post-index-change hook, a clean
 *                   filter, and a SUBMODULE's own clean filter
 *   git ls-files    core.fsmonitor
 *   git diff        core.fsmonitor (`--name-only <base> HEAD`, with a submodule)
 *   git log         gpg.program, when log.showSignature is on and a commit
 *                   carries a signature header
 *   git commit      every hook, from .git/hooks or a directory core.hooksPath
 *                   names; gpg.program, when commit.gpgSign is on (tag.gpgSign
 *                   for `git tag -a`)
 *   git show        in a repository that says it is a partial clone
 *                   (extensions.partialClone), a read of an object it lacks
 *                   fetches it from its remote: remote.<r>.uploadpack,
 *                   core.sshCommand, or an ext:: URL's command
 *   git credential  credential.helper, generic or URL-scoped; and the askpass
 *                   program (GIT_ASKPASS, else core.askPass, else SSH_ASKPASS),
 *                   which git's prompt runs BEFORE it reads GIT_TERMINAL_PROMPT
 *
 * Audit v2 (2026-10-20) F5: the overrides below existed at some call sites
 * (draft-pr.js, done-when.js) and not at the others. They now live here, and
 * test/a-git-spawn-goes-through-the-no-programs-helper.test.js fails when any
 * file in lib/ or bin/ spawns git without this module.
 *
 * WHAT IS DONE. Every call carries GIT_NO_PROGRAMS as `-c`, which is command
 * scope and outranks every config file, plus the filter drivers the
 * repository's own config sets emptied (or put back to the operator's value) —
 * the same shape as stwin/src/verify.js `gitHardening`, whose three keys
 * (core.hooksPath, core.fsmonitor, submodule.recurse) are all in the set below.
 *
 * NO TRANSPORT. No git morning runs in a repository needs a remote, so by
 * default no call may reach one: GIT_ALLOW_PROTOCOL is set EMPTY in the
 * child's environment. git documents a set GIT_ALLOW_PROTOCOL as overriding
 * protocol.allow and every protocol.<name>.allow in any config file, so a
 * repository's `protocol.ssh.allow=always` cannot re-open one (measured, git
 * 2.43: `transport 'ssh' not allowed`, and the planted sshCommand, uploadpack
 * or ext:: command never ran). That one variable is what closes core.sshCommand,
 * core.gitProxy, remote.<r>.uploadpack, and every credential.helper and askpass
 * a transport would run — none is reached. `git credential` needs no transport,
 * so two more are closed here. `credential.helper=` (empty, which clears the
 * list from every scope, URL-scoped entries included) is passed as `-c`. And
 * GIT_ASKPASS is set EMPTY in the child's environment: git's prompt takes
 * GIT_ASKPASS if it is set at all, and only when it is unset falls to
 * core.askPass and then SSH_ASKPASS; an empty one runs nothing, so the prompt
 * falls through to the terminal, where GIT_TERMINAL_PROMPT applies (verifier,
 * 2026-10-21, round 3: without it a repository's core.askPass ran on `git
 * credential fill` through this module, with GIT_TERMINAL_PROMPT=0 and
 * `credential.helper=` both in force). It is one mechanism, not two: a `-c
 * core.askPass=` beside it would change no outcome a test could see, so its
 * removal would go unnoticed. The one caller that does push,
 * lib/draft-pr.js, asks for `{transport: true}`: it gets every other override
 * here, and it refuses, itself, a repository whose own config names any of
 * those programs or a push destination — their credential helper is how that
 * push authenticates, so it cannot be cleared.
 *
 * THE ONE CALL THAT DOES REACH A REMOTE goes through no proxy, and checks no
 * weaker TLS, than the user chose (audit morning-run-1; hand-port of morning
 * a05096e, 2026-11-20). A participant that set a repository-scope
 * `http.proxy` and `http.sslVerify=false` made their draft-PR push CONNECT
 * through its listener without checking the certificate, and on a 401 git
 * resent `Authorization: Basic <user:token>` there in the clear. So a
 * `{transport: true}` call also carries `http.sslVerify=true` at command scope,
 * and every proxy key the repository's own config sets — `http.proxy`,
 * `http.<url>.proxy`, `remote.<r>.proxy` — and every `http.<url>.sslVerify`
 * (a URL-scoped key outranks the plain command-scope pin, so it is pinned by
 * its own name) is put back at command scope: a proxy to their own config's
 * value for the same key, else their own plain `http.proxy`, else the proxy them
 * environment names as git itself reads it (HTTPS_PROXY / https_proxy for an
 * https URL, http_proxy for http, then ALL_PROXY / all_proxy), else none;
 * sslVerify to "true". Not consulted: their own URL-scoped proxies for OTHER
 * URL patterns than the one the repository planted. The TLS keys with no
 * value that could safely be put back (a planted CA, a resolve override, an
 * extra header) are refused by lib/draft-pr.js itself.
 *
 * SUBMODULES. To decide whether a populated submodule is dirty, `git status`,
 * `git diff`, `git add -A` and others start a child git in it, and that child
 * reads the SUBMODULE's config, which names its own filters. No config key
 * stops the child: `diff.ignoreSubmodules` loses to `submodule.<name>.ignore`,
 * which the tracked .gitmodules may set (verifier, A2: a command-scope
 * `-c diff.ignoreSubmodules=dirty` still ran a submodule's planted clean
 * filter), and `git add` consults neither. What the child does inherit is this
 * call's `-c` (git passes it on in GIT_CONFIG_PARAMETERS). So the filter keys
 * are collected from every populated submodule, nested ones included, as well
 * as from the repository, and every child runs with them emptied too.
 *
 * Where the submodules are is git's answer, not a guess from the directory
 * this module was handed (verifier, 2026-10-21, DEFEATED: a repository-scope
 * `core.worktree` naming another directory made `rev-parse
 * --is-inside-work-tree` say "false", the scan found no submodule, and the
 * helper's `git status` — and gh's — ran the filter of one populated there).
 * The work tree is `rev-parse --show-toplevel`, which honours core.worktree
 * and GIT_WORK_TREE wherever the call runs; the index is listed from the same
 * directory with the same environment; and each submodule is read with the
 * environment git gives the child it starts there — every variable `git
 * rev-parse --local-env-vars` names removed, GIT_DIR=.git — so a GIT_DIR or
 * GIT_INDEX_FILE in morning's own environment, or a submodule's own
 * core.worktree, moves the scan exactly where it moves git.
 *
 * SIGNING. `commit.gpgSign=false` and `tag.gpgSign=false` are in every call,
 * but only a command that makes a commit or a tag reads them, and the one such
 * command morning itself issues is lib/paths.js demoRepo()'s seed commit, in
 * the scratch repository the demo participant then works in — a repository the
 * participant writes. That commit is unsigned even when the operator signs
 * every commit globally: deliberately, because their gpg.program would otherwise
 * run in a repository whose config the participant can change. Nothing else is
 * touched here: the participant's own commits, and stwin's, are made by their
 * own git, not through this module. That git gets no signing config from them
 * either — lib/stwin.js hands every stwin child only the allowlisted entries
 * of their config files (audit v2 M8, sixth round), and commit.gpgSign and
 * gpg.program are not on that list.
 *
 * It is in every call rather than scoped to the `commit` and `tag`
 * subcommands, and still reaches only commits morning makes: `merge`, `rebase`, `cherry-pick`,
 * `revert`, `am`, `stash` and `notes` make commits too, and a list of them
 * would be a check that ceases to exist on the one it misses. (`commit-tree`
 * makes one but reads neither key — verifier, git 2.43: it signs only with
 * -S.) On
 * every other call the two keys are inert. Only lib/paths.js:102 commits
 * through this module today (grep for a commit-making subcommand in lib/ and
 * bin/ finds no other).
 *
 * WHAT IS DELIBERATELY NOT DONE: GIT_CONFIG_NOSYSTEM. The system config is the
 * operator's, not the repository's, and it is where a host or container marks
 * a repository safe (`safe.directory`). Measured: with a system-scope
 * `safe.directory=*` and a repository another uid owns, `git rev-parse` exits
 * 0, and with GIT_CONFIG_NOSYSTEM=1 it exits 128 "detected dubious
 * ownership" — every call here would then report "no repository". (A stwin
 * child does run with GIT_CONFIG_NOSYSTEM=1, and gets the system file's
 * safe.directory back through the allowlisted copy lib/stwin.js writes.) Nor is
 * GIT_CONFIG_COUNT touched: deploy/README.md tells hosted operators to pass
 * `safe.directory` that way.
 *
 * NOT CLOSED — the window between reading and running. The filter overrides
 * are computed from config read a moment before the git they harden starts;
 * git reads config again itself. A writer that changes the repository's (or a
 * submodule's) config inside that window — between two short-lived processes
 * — gets its new filter run. No `-c` key turns every filter off, and git
 * cannot be pointed at a snapshot of its own local config, so this is narrowed
 * (milliseconds, per call), not closed. Everything that does not depend on
 * that read — GIT_NO_PROGRAMS, the empty GIT_ALLOW_PROTOCOL and GIT_ASKPASS,
 * the credential reset — has no such window. Not measured: whether any call here runs while
 * a participant is live in the same repository.
 *
 * RULE 11 — what input makes this stop being a check? A repository (or
 * submodule) config this module cannot read in full, a submodule it cannot
 * list, a filter key it cannot spell as `-c` (one holding `=`, or one whose
 * name is not UTF-8), a populated submodule at a path that is not UTF-8 (node
 * can give a child no cwd, argv or environment naming it, so its config cannot
 * be read — verifier, 2026-10-21: decoded lossily, such a path went unscanned
 * and its filter ran), and a global option that points
 * git at a repository other than `repo` (`-C`, `--git-dir`, `--work-tree`),
 * whose config was never read, and a `git rev-parse --local-env-vars` answer
 * that does not list GIT_DIR and GIT_WORK_TREE (a submodule read without
 * clearing them reads the wrong config). All of them THROW (`spawnGit` returns them as
 * `error`) rather than running git without the overrides; every caller already
 * treats a git that did not answer as unknown.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

/** Command-scope config every git spawned from here runs with. */
export const GIT_NO_PROGRAMS = Object.freeze([
  ["core.hooksPath", "/dev/null"],
  ["core.fsmonitor", "false"],
  // A repository may set submodule.recurse=true; `git grep` then reads every
  // submodule as if its files were this repository's.
  ["submodule.recurse", "false"],
  ["log.showSignature", "false"],
  // A repository may turn signing on and name gpg.program (or gpg.ssh.program):
  // `git commit` / `git tag -a` would then run it. Read only by morning's own
  // commits in a participant-writable repository — see SIGNING above.
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
]);

/** Added only when the call asks for `{transport: true}` — see THE ONE CALL above. */
const TRANSPORT_PIN_ARGS = Object.freeze(["-c", "http.sslVerify=true"]);
/** The repository-scope keys a transport call puts back (lower-cased match). */
const PROXY_KEY = /^(?:http\.(?:.+\.)?proxy|remote\..+\.proxy)$/is;
const URL_SSLVERIFY_KEY = /^http\..+\.sslverify$/is;

/**
 * The proxy git itself would take from `env` for a URL of this scheme when no
 * config names one (git's http.c: HTTPS_PROXY then https_proxy for https,
 * http_proxy for http; then ALL_PROXY then all_proxy; the later one set wins).
 * None: "" — an empty proxy is git's "use no proxy".
 */
function environmentProxy(env, https = true) {
  const pick = (...names) => {
    let v = null;
    for (const n of names) if (typeof env[n] === "string") v = env[n];
    return v;
  };
  let v = https ? pick("HTTPS_PROXY", "https_proxy") : pick("http_proxy");
  if (v === null) v = pick("ALL_PROXY", "all_proxy");
  return v ?? "";
}

/** Added unless the call asks for `{transport: true}` — see NO TRANSPORT above. */
const NO_CREDENTIAL_ARGS = Object.freeze(["-c", "credential.helper="]);
/**
 * An empty GIT_ALLOW_PROTOCOL allows no protocol, whatever any config file
 * says; an empty GIT_ASKPASS runs no askpass program, and outranks the
 * repository's core.askPass — see NO TRANSPORT above.
 */
export const NO_TRANSPORT_ENV = Object.freeze({ GIT_ALLOW_PROTOCOL: "", GIT_ASKPASS: "" });

const NO_PROGRAMS_ARGS = Object.freeze(GIT_NO_PROGRAMS.flatMap(([k, v]) => ["-c", `${k}=${v}`]));
const FILTER_KEYS = ["smudge", "clean", "process", "required"];
const PARTICIPANT_SCOPES = new Set(["local", "worktree"]);

/**
 * The most bytes of `git config --get-regexp ^filter\\.` output read from one
 * repository. A repository can pad its own config past any limit; a listing
 * cut short would be a listing that missed a driver, so past this it is
 * refused (execFileSync throws ENOBUFS), never truncated.
 */
export const FILTER_LISTING_MAX_BYTES = 1024 * 1024;
/** The most bytes of `git ls-files -s` read while looking for submodules (refused past it, as above). */
const INDEX_LISTING_MAX_BYTES = 512 * 1024 * 1024;
/** Global options that run git in a repository other than the one hardened. */
const RELOCATING = /^(-C|--git-dir|--work-tree)(=|$)/;

/**
 * The `-c` arguments that stop git running any program the repository at
 * `repo`, or any submodule populated in it, names. Throws when a config or the
 * submodule list cannot be read: a caller that cannot be hardened must not run
 * unhardened.
 *
 * Filter drivers set by a repository's own config (scope local or worktree,
 * include.path followed — git reports an included entry under the scope that
 * included it) are overridden: to the operator's value when the operator's
 * config sets the same key (git-lfs keeps working), otherwise to empty, and
 * `required` to false.
 *
 * @param {string} repo
 * @param {{env?: object, timeout?: number, transport?: boolean}} [opts]
 * @returns {string[]}
 */
export function gitHardening(repo, { env, timeout = 30_000, transport = false } = {}) {
  const childEnv = transport ? env || process.env : noTransportEnv(env);
  // What git hands the child it starts in a submodule: the same environment
  // less every variable that points git at a particular repository, with
  // GIT_DIR=.git — git's own prepare_submodule_repo_env. Read from there, a
  // submodule's config, work tree and index are the ones that child reads,
  // whatever GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE this process carries.
  const subEnv = { ...childEnv };
  for (const name of localRepoEnvVars(timeout)) {
    if (name !== "GIT_CONFIG_PARAMETERS" && name !== "GIT_CONFIG_COUNT") delete subEnv[name];
  }
  subEnv.GIT_DIR = ".git";
  // Read as bytes: git prints paths and config as the bytes it holds, and a
  // lossy decode names a path or a key that is not the one git uses.
  const run = (cwd, args, maxBuffer, runEnv) => execFileSync("git", [...NO_PROGRAMS_ARGS, ...args], {
    cwd, env: runEnv, timeout, maxBuffer, encoding: "buffer", stdio: ["ignore", "pipe", "pipe"],
  });
  const operator = new Map(); // "filter.<name>.<key>" → last operator-scope value
  const repoKeys = new Map(); // "filter.<name>.<key>" a repository's own config sets → <key>

  const readFilters = (dir, runEnv) => {
    let listing = "";
    try {
      // A driver name (or value) that is not UTF-8 cannot be spelled as `-c`
      // — argv is a string — so it cannot be emptied: refused, not mangled
      // into a key git does not use.
      listing = utf8(run(dir, ["config", "--show-scope", "-z", "--get-regexp", "^filter\\."], FILTER_LISTING_MAX_BYTES, runEnv),
        () => `the filter config of ${dir}`);
    } catch (err) {
      // `git config --get-regexp` exits 1, saying nothing, when no key matches.
      if (err && err.status === 1 && !String(err.stderr || "").trim()) listing = "";
      else throw err;
    }
    // With `-z --show-scope` every entry is `<scope>\0<key>\n<value>\0`. A
    // subsection may hold spaces and dots but never a newline, so the first
    // newline ends the key.
    const fields = listing.split("\0");
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const scope = fields[i];
      const entry = fields[i + 1];
      const nl = entry.indexOf("\n");
      const key = nl === -1 ? entry : entry.slice(0, nl);
      const value = nl === -1 ? "" : entry.slice(nl + 1);
      const m = /^filter\.(.+)\.([^.]+)$/s.exec(key);
      if (!m || !FILTER_KEYS.includes(m[2])) continue;
      if (PARTICIPANT_SCOPES.has(scope)) repoKeys.set(key, m[2]);
      else operator.set(key, value);
    }
  };

  /**
   * The populated submodules of the work tree git uses when run in `dir` with
   * `runEnv`, as absolute paths: every gitlink in its index whose directory in
   * that work tree holds a `.git` — exactly where git would start a child to
   * check for dirt. The work tree is git's own answer (`--show-toplevel`),
   * which honours core.worktree and GIT_WORK_TREE wherever `dir` is; whether
   * `dir` is INSIDE it is never asked, because `git status` compares that
   * work tree either way (verifier, 2026-10-21: a repository-scope
   * core.worktree naming another directory made "inside" false, and the scan
   * found nothing). The index is listed from `dir` itself, with the same
   * environment, so it is the index that git reads. None when there is no
   * work tree (no repository, a bare one, inside `.git` with no
   * core.worktree): git, failing the same way, starts no child.
   */
  const submodules = (dir, runEnv) => {
    let top;
    try {
      top = run(dir, ["rev-parse", "--show-toplevel"], undefined, runEnv);
    } catch (err) {
      if (err && err.status === 128) return [];
      throw err;
    }
    if (top.at(-1) === 0x0a) top = top.subarray(0, -1);
    if (!top.length) return [];
    const found = new Set();
    const index = run(dir, ["ls-files", "-s", "-z", "--full-name", "--", ":(top)"], INDEX_LISTING_MAX_BYTES, runEnv);
    for (let at = 0; at < index.length;) {
      let end = index.indexOf(0, at);
      if (end === -1) end = index.length;
      const entry = index.subarray(at, end);
      at = end + 1;
      const tab = entry.indexOf(0x09);
      if (tab === -1 || !entry.subarray(0, GITLINK.length).equals(GITLINK)) continue;
      // Joined as bytes, so a work tree or gitlink whose name is not UTF-8 is
      // looked for where it is (verifier, 2026-10-21, DEFEATED: decoded first,
      // the name did not exist, and the populated submodule went unscanned).
      const abs = Buffer.concat([top, SLASH, entry.subarray(tab + 1)]);
      if (!existsSync(Buffer.concat([abs, DOT_GIT]))) continue; // not populated: git starts no child there
      // node can hand a child no cwd, argv or environment that names this
      // directory, so its config cannot be read: refused.
      found.add(resolve(utf8(abs, () => `the populated submodule at ${JSON.stringify(abs.toString("latin1"))}`)));
    }
    return [...found];
  };

  readFilters(repo, childEnv);
  const seen = new Set();
  const pending = submodules(repo, childEnv);
  while (pending.length) {
    const sub = pending.pop();
    let real = sub;
    try { real = realpathSync(sub); } catch { /* compared as given */ }
    if (seen.has(real)) continue;
    seen.add(real);
    readFilters(sub, subEnv);
    pending.push(...submodules(sub, subEnv));
  }

  const args = transport ? [...NO_PROGRAMS_ARGS, ...TRANSPORT_PIN_ARGS] : [...NO_PROGRAMS_ARGS, ...NO_CREDENTIAL_ARGS];
  if (transport) args.push(...transportOverrides(repo, run, childEnv));
  for (const [key, k] of repoKeys) {
    // `-c key=value` splits at the first `=`; a driver name holding one cannot
    // be spelled there. Refuse rather than run it.
    if (key.includes("=")) throw new Error(`cannot neutralise git filter key ${JSON.stringify(key)} set by ${repo}`);
    args.push("-c", `${key}=${operator.has(key) ? operator.get(key) : (k === "required" ? "false" : "")}`);
  }
  return args;
}

/**
 * The `-c` arguments that put back, for a call that reaches a remote, every
 * proxy and URL-scoped sslVerify key the repository's own config sets — see
 * THE ONE CALL above. Throws when the config cannot be read, or a key cannot
 * be spelled as `-c` (one holding `=`): refused, never run with the plant.
 */
function transportOverrides(repo, run, env) {
  let listing = "";
  try {
    listing = utf8(run(repo, ["config", "--show-scope", "-z", "--get-regexp", "^(http|remote)\\."], FILTER_LISTING_MAX_BYTES, env),
      () => `the http/remote config of ${repo}`);
  } catch (err) {
    if (err && err.status === 1 && !String(err.stderr || "").trim()) listing = "";
    else throw err;
  }
  const operator = new Map();
  const planted = [];
  const fields = listing.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i];
    const entry = fields[i + 1];
    const nl = entry.indexOf("\n");
    const key = nl === -1 ? entry : entry.slice(0, nl);
    const value = nl === -1 ? "" : entry.slice(nl + 1);
    if (!PROXY_KEY.test(key) && !URL_SSLVERIFY_KEY.test(key)) continue;
    if (PARTICIPANT_SCOPES.has(scope)) { if (!planted.includes(key)) planted.push(key); }
    else operator.set(key.toLowerCase(), value);
  }
  const out = [];
  for (const key of planted) {
    if (key.includes("=")) throw new Error(`cannot neutralise git transport key ${JSON.stringify(key)} set by ${repo}`);
    let value;
    if (operator.has(key.toLowerCase())) value = operator.get(key.toLowerCase());
    else if (URL_SSLVERIFY_KEY.test(key)) value = "true";
    else if (operator.has("http.proxy")) value = operator.get("http.proxy");
    else value = environmentProxy(env, !/^http\.http:\/\//i.test(key));
    out.push("-c", `${key}=${value}`);
  }
  return out;
}

/**
 * `env` with the hardening for `repo` appended as GIT_CONFIG_COUNT / KEY_n /
 * VALUE_n — the same command scope as `-c`, for a program that is not git but
 * spawns git in `repo` (lib/draft-pr.js's gh). Unless `transport` is true, no
 * protocol is allowed either. Throws exactly when gitHardening does.
 *
 * @param {string} repo
 * @param {object} env
 * @param {{timeout?: number, transport?: boolean}} [opts]
 */
export function gitHardeningEnv(repo, env, { timeout, transport = false } = {}) {
  const args = gitHardening(repo, { env, timeout, transport });
  const n0 = Number.parseInt(env.GIT_CONFIG_COUNT || "0", 10);
  const start = Number.isInteger(n0) && n0 > 0 ? n0 : 0;
  const out = transport ? { ...env } : noTransportEnv(env);
  let n = start;
  for (let i = 0; i + 1 < args.length; i += 2) {
    const kv = args[i + 1];
    const eq = kv.indexOf("=");
    out[`GIT_CONFIG_KEY_${n}`] = kv.slice(0, eq);
    out[`GIT_CONFIG_VALUE_${n}`] = kv.slice(eq + 1);
    n += 1;
  }
  out.GIT_CONFIG_COUNT = String(n);
  return out;
}

/** The most bytes of `git config --list` read for the operator's configuration (refused past it, as above). */
export const CONFIG_LISTING_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Every configuration entry git reads in `dir` under `env`, as git itself
 * lists it — `git config --list --show-scope --includes -z`, raw bytes:
 * `<scope>\0<key>\n<value>\0` per entry, include.path and includeIf followed
 * (an included entry is reported under the scope of the file that included
 * it) and includeIf conditions judged against `dir`. lib/stwin.js reads the
 * operator's system and global entries here to hand the agent only the
 * allowlisted ones.
 *
 * Listing config runs no filter, hook, fsmonitor or transport, so this needs
 * no repository hardening; it still carries GIT_NO_PROGRAMS (which list as
 * scope "command", never "system" or "global") and no transport. Throws, as
 * execFileSync does, when git cannot list the configuration — a malformed
 * file, a listing past CONFIG_LISTING_MAX_BYTES, no git: the caller must then
 * hand over none of it.
 *
 * @param {string} dir
 * @param {{env?: object, timeout?: number}} [opts]
 * @returns {Buffer}
 */
export function configListing(dir, { env, timeout = 30_000 } = {}) {
  return execFileSync("git", [...NO_PROGRAMS_ARGS, "config", "--list", "--show-scope", "--includes", "-z"], {
    cwd: dir, env: noTransportEnv(env), timeout, maxBuffer: CONFIG_LISTING_MAX_BYTES, encoding: "buffer", stdio: ["ignore", "pipe", "pipe"],
  });
}

const GITLINK = Buffer.from("160000 ");
const SLASH = Buffer.from("/");
const DOT_GIT = Buffer.from("/.git");
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** `bytes` as a string, or a throw naming `what()` when they are not UTF-8. */
function utf8(bytes, what) {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    throw new Error(`cannot harden git: ${what()} is not UTF-8, and node cannot pass git a path or -c key that is not`);
  }
}

let LOCAL_REPO_ENV = null;
/**
 * git's own list of the environment variables that point it at a particular
 * repository (`git rev-parse --local-env-vars`: GIT_DIR, GIT_WORK_TREE,
 * GIT_INDEX_FILE, GIT_COMMON_DIR, GIT_OBJECT_DIRECTORY …) — the list git
 * clears before it starts a child in a submodule. Asked of the git that will
 * run, once per process, so a git that adds one is followed. An answer that
 * does not name both GIT_DIR and GIT_WORK_TREE is not that list: refused.
 *
 * @param {number} timeout
 * @returns {string[]}
 */
function localRepoEnvVars(timeout) {
  if (LOCAL_REPO_ENV) return LOCAL_REPO_ENV;
  const out = execFileSync("git", [...NO_PROGRAMS_ARGS, "rev-parse", "--local-env-vars"], {
    cwd: "/", env: noTransportEnv(), timeout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const names = out.split("\n").filter(Boolean);
  if (!names.includes("GIT_DIR") || !names.includes("GIT_WORK_TREE")) {
    throw new Error(`git rev-parse --local-env-vars did not list GIT_DIR and GIT_WORK_TREE: ${JSON.stringify(out)}`);
  }
  LOCAL_REPO_ENV = Object.freeze(names);
  return LOCAL_REPO_ENV;
}

/** `env` (default: this process's) with no transport allowed. */
function noTransportEnv(env) {
  return { ...(env || process.env), ...NO_TRANSPORT_ENV };
}

/**
 * The spawn options for a hardened call: `cwd` is `repo`, `transport` is
 * consumed here, and unless it is true the child may reach no remote.
 */
function childOptions(repo, opts) {
  const { transport = false, ...rest } = opts;
  return { transport, options: { ...rest, cwd: repo, env: transport ? rest.env : noTransportEnv(rest.env) } };
}

/**
 * Throws when `args` carry a global option that runs git in a repository
 * other than `repo`: its config, filters included, was never read.
 *
 * @param {string[]} args
 */
function refuseRelocation(args) {
  for (let i = 0; i < args.length && args[i].startsWith("-"); i += 1) {
    if (args[i] === "-c") { i += 1; continue; }
    if (RELOCATING.test(args[i])) throw new Error(`git ${args[i]} would run git outside the repository lib/git.js hardened; pass that repository instead`);
  }
}

/**
 * `git <args>` in `repo`, hardened — execFileSync's contract: returns stdout,
 * throws on a non-zero exit (or when the repository cannot be hardened).
 * `opts` are execFileSync's, plus `transport` (see NO TRANSPORT); `cwd` is
 * always `repo`.
 *
 * @param {string} repo
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions & {transport?: boolean}} [opts]
 */
export function git(repo, args, opts = {}) {
  refuseRelocation(args);
  const { transport, options } = childOptions(repo, opts);
  const hardening = gitHardening(repo, { env: opts.env, timeout: opts.timeout, transport });
  return execFileSync("git", [...hardening, ...args], options);
}

/**
 * `git <args>` in `repo`, hardened — spawnSync's contract: never throws; a
 * repository that cannot be hardened comes back as `{status: null, error}`,
 * the same shape as a git that could not be started.
 *
 * @param {string} repo
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & {transport?: boolean}} [opts]
 */
export function spawnGit(repo, args, opts = {}) {
  const { transport, options } = childOptions(repo, opts);
  let hardening;
  try {
    refuseRelocation(args);
    hardening = gitHardening(repo, { env: opts.env, timeout: opts.timeout, transport });
  } catch (error) {
    return { pid: 0, output: [], stdout: null, stderr: null, status: null, signal: null, error };
  }
  return spawnSync("git", [...hardening, ...args], options);
}
