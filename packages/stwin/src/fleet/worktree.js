// Git worktree helpers for fleet stream isolation.

import { execFileSync } from "node:child_process";
import {
  existsSync, mkdirSync, copyFileSync, rmSync, readdirSync, realpathSync, lstatSync, readlinkSync,
  renameSync, constants as fsConstants,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join, dirname, resolve, sep, basename, posix } from "node:path";
// The one list of files that make the runtime run somebody else's code — the
// same list `touchesRuntime` stops an agent writing. Promotion must refuse the
// same paths, or the fleet is the door round the hook.
import { RUNTIME_PROTECTED_PATHS } from "../../hooks/lib.mjs";
// The verifier's own answer to "run no program the repository names" — one
// implementation, so the coordinator cannot drift from it.
import { gitHardening } from "../verify.js";

/**
 * ONE GIT CALL, AND ITS FAILURE ARRIVES WHERE SOMEBODY IS READING.
 *
 * `execFileSync` pipes stdout and lets the child's STDERR through to the parent
 * terminal. Every call in this file therefore printed git's own words directly
 * at the founder, unattributed and out of order with the fleet's own output —
 * including the ones that are PROBES and whose failure is the normal case.
 * `fleetRun`'s first act is `git rev-parse --abbrev-ref HEAD` inside a
 * `try {} catch {}`; on a repository with no commit yet that writes
 *
 *     fatal: ambiguous argument 'HEAD': unknown revision …
 *
 * to the terminal of a fleet that is working correctly and about to carry on.
 * A line that says `fatal:` and means "carry on" is the shape this runtime is
 * for refusing, and it was coming out of this runtime.
 *
 * So stderr is captured. It is not discarded: it is put on the thrown error,
 * FLATTENED TO ONE LINE and prefixed with the command that produced it, because
 * the caller that reports it — `runStream`'s `promote failed: ${err.message}` —
 * puts it in a single row of the morning report, and a four-line git error there
 * breaks the one-stream-one-row reading that makes the report scannable.
 *
 * `code` and `status` are carried across unchanged. `isDiskFull` in
 * coordinator.js reads `err.code === "ENOSPC"` and then the message, and a
 * quarantine that stops being recognised as a full disk is a fleet that reports
 * the wrong cause.
 */
export class GitFailed extends Error {
  constructor(msg) { super(msg); this.name = "GitFailed"; }
}

/**
 * No program the repository names runs on the coordinator's behalf. Every call
 * below is checkout / add / diff / commit / worktree in the operator's
 * repository with the operator's privileges, after streams have had the shared
 * `.git/config` within reach — and a planted `core.hooksPath`, `core.fsmonitor`
 * or repository-scope filter driver was a program run by the fleet (named open
 * in the 2026-11-13 hook-bypass recommendation). `gitHardening` is verify.js's:
 * hooks off from every scope, no fsmonitor, no submodule recursion, no replace
 * refs, and every filter key the repository's own config sets put back to the
 * operator's value or to nothing. It throws when the config cannot be read, and
 * an unhardened call is not made.
 *
 * THE COST, STATED: fleet commits skip the operator's own hooks too (husky,
 * pre-commit), and a filter the repository's own config sets (`git lfs install
 * --local`) is blanked, so such a repository's integration branch gets raw
 * blobs rather than pointers. An operator-scope (`~/.gitconfig`) LFS install
 * is honoured, as in the verifier. Guarded by
 * test/fleet/the-coordinators-git-runs-no-program-the-repository-names.test.js.
 */
export function git(repo, args) {
  try {
    return execFileSync("git", [...gitHardening(repo), ...args], {
      cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    // A refusal from `gitHardening` itself carries no stderr; its message is the reason.
    const said = String(err.stderr || err.stdout || (err instanceof Error && err.status === undefined ? err.message : "")).trim()
      .split("\n").map((l) => l.trim()).filter(Boolean).join(" · ");
    const e = new GitFailed(
      `git ${args.join(" ")} failed in ${repo}${said ? `: ${said}` : ` (exit ${err.status ?? "?"})`}`);
    e.code = err.code;
    e.status = err.status;
    e.stderr = err.stderr;
    e.cause = err;
    throw e;
  }
}

/**
 * "A fleet path resolved outside the directory it is required to live in."
 *
 * Its own class, with a code, because this is the one outcome that must never
 * be mistaken for "the directory was stale, recreate it" — the branch it
 * replaces (R7: a refusal, never a silent recreate).
 */
export class WorktreeEscapeError extends Error {
  constructor(what, root, real) {
    super(
      `${what} resolves outside the directory it must stay inside.\n` +
      `  required root: ${root}\n` +
      `  resolved to:   ${real}\n` +
      `  Nothing was created, removed or copied. A fleet stream is isolated by the\n` +
      `  directory it runs in; a stream whose path leaves that directory is not a\n` +
      `  stream with a bad name, it is a stream running in someone else's checkout.`,
    );
    this.name = "WorktreeEscapeError";
    this.code = "STWIN_WORKTREE_ESCAPE";
    this.root = root;
    this.resolved = real;
  }
}

/**
 * Assert that `candidate` really lives under `root`, and return where it landed.
 *
 * CONTAINMENT BY PATH COMPONENT, NOT BY STRING PREFIX. `"/a/bc".startsWith("/a/b")`
 * is true and `/a/bc` is not under `/a/b`; comparing against `root + sep` is what
 * makes the answer a statement about the tree rather than about the characters.
 * `root` itself is excluded too: the worktrees directory is not a stream's
 * worktree, and an id of `.` resolves to exactly that.
 *
 * REALPATH ON BOTH SIDES, INCLUDING A PATH THAT DOES NOT EXIST YET. `resolve()`
 * collapses `..` lexically and cannot see a symlink at all, so a
 * `worktrees/alpha` symlinked to the parent repository would pass a lexical
 * check.
 *
 * THE FIRST VERSION REALPATH'D THE ROOT AND ONLY `resolve()`D A CANDIDATE THAT
 * DID NOT EXIST — which is EVERY new stream worktree, on its first run. If any
 * component of the path is a symlink the two sides are then written
 * differently and nothing is ever contained: reproduced 2026-09-18 with a repo
 * reached through `/tmp/x/via -> /tmp/x/actual`, where `ensureStreamWorktree`
 * refused `alpha` outright. That is not a corner case — on macOS `/tmp` is a
 * symlink to `/private/tmp` and `/var` to `/private/var`, so this would have
 * refused every fleet run on the founder's own machine, and a guard that
 * refuses everything is not a guard, it is an outage. It was invisible here
 * because this container's `/tmp` is a real directory.
 *
 * So a candidate that does not exist is resolved through the deepest ancestor
 * that DOES: that ancestor has a realpath, the remaining segments are names
 * that cannot hide a symlink because nothing is there to be one, and the
 * comparison is between two paths written the same way. `..` is still
 * collapsed by `resolve()` before the walk, which is the attack this refuses.
 *
 * @param {string} rootReal  the realpath of the directory the candidate must be under
 * @param {string} candidate the path to check
 * @param {string} what      named in the refusal
 * @returns {string} the resolved path
 */
function realpathThroughMissing(candidate) {
  let head = resolve(candidate);
  const tail = [];
  let hops = 0;
  for (;;) {
    try {
      return tail.length ? join(realpathSync(head), ...tail) : realpathSync(head);
    } catch {
      /* A DANGLING SYMLINK IS NOT A NAME THAT "DOES NOT EXIST YET". realpath
       * fails on it exactly as it fails on a missing name, and the first
       * version climbed past it — `<repo>/out.txt -> /outside/pwned.txt` came
       * back as `<repo>/out.txt`, contained — while every writer that follows
       * (copyFileSync, open) FOLLOWS the link and creates the outside file.
       * Measured 2026-09-24 by review: the payload landed outside the repo.
       * So a name lstat shows is a link is followed, the way the write will
       * follow it, and the walk continues from where it points. A loop of links
       * is not contained anywhere. */
      let st = null;
      try { st = lstatSync(head); } catch { /* genuinely missing */ }
      if (st?.isSymbolicLink()) {
        if (++hops > 40) return `${resolve(candidate)} (a symlink loop)`;
        head = resolve(dirname(head), readlinkSync(head));
        continue;
      }
      const parent = dirname(head);
      if (parent === head) return resolve(candidate); // no existing ancestor at all
      /* `basename`, NOT `head.slice(parent.length + 1)`. When `parent` is "/"
       * that arithmetic drops a character — `/nope` climbed to `/ope` — so
       * every refusal whose walk reached the root named a path that does not
       * exist, and a root of `/rand` against a candidate of `/brand/...` would
       * have been ACCEPTED as contained. Measured 2026-09-18 by review; the
       * slice is right for every parent except the one that has no parent. */
      tail.unshift(basename(head));
      head = parent;
    }
  }
}

function assertContained(rootReal, candidate, what) {
  const real = realpathThroughMissing(candidate);
  if (real !== rootReal && real.startsWith(rootReal + sep)) return real;
  throw new WorktreeEscapeError(what, rootReal, real);
}

/**
 * "This stream may not put that path into the operator's repository."
 *
 * Its own class, distinct from WorktreeEscapeError: the path does not leave the
 * repository, it lands somewhere inside it that the stream was never given.
 */
export class PromotionRefusedError extends Error {
  constructor(stream_key, path, why) {
    super(
      `stream "${stream_key}" may not promote "${path}": ${why}.\n` +
      `  Nothing was checked out, copied or committed. A scripted stream promotes only\n` +
      `  the file it names under its own path_prefix, and never a file the runtime\n` +
      `  itself runs (hooks, settings, contract, policy). Fix worker.file or path_prefix\n` +
      `  in the streams file; retrying the promotion will refuse again.`,
    );
    this.name = "PromotionRefusedError";
    this.code = "STWIN_PROMOTION_REFUSED";
    this.path = path;
  }
}

/** Repo-relative, forward slashes, no leading `./`, no trailing `/`. */
function repoRel(p) {
  return posix.normalize(String(p ?? "").replace(/\\/g, "/")).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

/**
 * Why `relPath` may not be promoted into the operator's checkout, or null.
 *
 * THE DEFECT THIS EXISTS FOR. The containment fix of 2026-09-18 asked only "does
 * the destination stay under the repository root". `.claude/settings.json` does.
 * So a scripted stream whose worker.file was `.claude/settings.json` committed a
 * PreToolUse command hook in its own worktree, and promotion copied it into the
 * operator's checkout and committed it on fleet/<id>/integration — a hook that
 * runs arbitrary commands in their next Claude session. Measured 2026-09-24 on the
 * merge: no refusal, `fleet: promote alpha (.claude/settings.json)`.
 *
 * Case-folded, because the founder's disk (APFS) is case-insensitive:
 * `.Claude/Settings.json` IS `.claude/settings.json` there.
 */
export function promotionRefusal(relPath) {
  const p = repoRel(relPath);
  const lower = p.toLowerCase();
  const parts = lower.split("/");
  if (!p || p === "." || parts.includes("..") || posix.isAbsolute(p)) return "it is not a path inside the repository";
  if (parts.includes(".git")) return "it is inside a .git directory";
  if (parts[0] === ".stwin" || parts[0] === ".claude") return `${parts[0]}/ is the runtime's own directory`;
  const hit = RUNTIME_PROTECTED_PATHS.find((g) => {
    const gl = g.toLowerCase();
    const bare = gl.replace(/\/$/, "");
    return lower === gl || lower === bare || lower.startsWith(bare + "/");
  });
  if (hit) return `${hit} is a file the runtime runs (RUNTIME_PROTECTED_PATHS in hooks/lib.mjs)`;
  return null;
}

/**
 * The first component of `relPath` under `root` that is a symbolic link, or
 * null. Stops at the first component that does not exist: nothing below a
 * missing name can be a link, and `mkdirSync` creates real directories there.
 */
function symlinkOnTheWay(root, relPath) {
  let cur = root;
  for (const part of repoRel(relPath).split("/")) {
    cur = join(cur, part);
    let st;
    try { st = lstatSync(cur); } catch { return null; }
    if (st.isSymbolicLink()) return cur.slice(root.length + 1);
  }
  return null;
}

/**
 * The first component of `relPath` that `rev` records as a symlink, or null —
 * the same question as `symlinkOnTheWay`, asked of a tree that is not checked
 * out yet. Every leading path is listed, not just the file: `d -> /outside` on
 * the branch makes `d/x` a write through a link while `d/x` itself is absent.
 */
function symlinkInTree(repo, rev, relPath) {
  const parts = repoRel(relPath).split("/");
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  const out = git(repo, ["--literal-pathspecs", "ls-tree", "-z", rev, "--", ...paths]);
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    if (entry.startsWith("120000 ")) return entry.slice(tab + 1);
  }
  return null;
}

/**
 * Why the symlink `linkPath -> target` may not be committed into the territory
 * `prefix`, or null.
 *
 * THE DEFECT THIS EXISTS FOR. The live promotion checked every ENTRY's name —
 * `src/keys` is under `src`, so it passed — and git checks a symlink out as a
 * symlink, so where the entry POINTED was never asked. Measured 2026-09-25 by
 * an independent critic: a stream branch holding `src/keys -> ~/.ssh` and
 * `src/cl -> ../.claude`, promoted with path_prefix `src`, committed both on
 * fleet/<id>/integration as mode 120000.
 *
 * A link is committed only when its target is relative and only DESCENDS: no
 * absolute target, no `..` component anywhere. Normalising the target and
 * asking whether the result is under the prefix is NOT the same question, and
 * is not asked instead: with `src/self -> .`, the target `self/../.claude`
 * normalises to `src/.claude` and resolves on disk to `<repo>/.claude`, because
 * `..` is taken from where the link landed, not from where its name sits. A
 * target that never climbs cannot leave the directory its link sits in,
 * whatever other links it passes through, provided those descend too — which
 * is why every link under the prefix is asked, on both branches.
 *
 * `\` is split on as well: it is an ordinary byte on this disk and a separator
 * on another, and a rule that refuses more on one platform is the safe way to
 * be wrong.
 */
function symlinkTargetRefusal(linkPath, target, prefix) {
  const t = String(target ?? "");
  if (!t || t.includes("\0")) return "it is a symbolic link with no usable target";
  if (t.startsWith("/") || t.startsWith("\\") || /^[A-Za-z]:/.test(t)) {
    return `it is a symbolic link to the absolute path "${t}", and a territory holds only links that stay inside it`;
  }
  if (t.split(/[\\/]/).includes("..")) {
    return `it is a symbolic link to "${t}", which climbs with "..", and a link that climbs can leave the territory ` +
      "through the directory another link lands in";
  }
  const landed = posix.join(posix.dirname(repoRel(linkPath)), t);
  if (!underPrefix(landed, prefix)) {
    return `it is a symbolic link that lands on "${landed}", outside the stream's path_prefix "${prefix}"`;
  }
  const why = promotionRefusal(landed);
  if (why) return `it is a symbolic link into "${landed}", and ${why}`;
  return null;
}

/**
 * Every entry `rev` holds at or under `prefix`, as {mode, oid, name}. `-z` so a
 * name git would quote is the name the checkout writes; `--literal-pathspecs`
 * so the prefix is read the way the checkout reads it.
 */
function treeEntries(repo, rev, prefix) {
  const out = git(repo, ["--literal-pathspecs", "ls-tree", "-r", "-z", rev, "--", prefix]);
  const entries = [];
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, , oid] = entry.slice(0, tab).split(" ");
    entries.push({ mode, oid, name: entry.slice(tab + 1) });
  }
  return entries;
}

/** `relPath` sits at or under `prefix`, by path component. */
function underPrefix(relPath, prefix) {
  const p = repoRel(relPath);
  const pre = repoRel(prefix);
  if (!pre || pre === ".") return false;
  return p === pre || p.startsWith(pre + "/");
}

/** Best-effort: drop stream worktrees so temp repos do not leak disk under ENOSPC. */
export function removeAllStreamWorktrees(repo, fleetDir) {
  const wtRoot = join(fleetDir, "worktrees");
  if (!existsSync(wtRoot)) return;
  for (const name of readdirSync(wtRoot)) {
    const wt = join(wtRoot, name);
    try { git(repo, ["worktree", "remove", "--force", wt]); } catch { /* already gone */ }
    try { rmSync(wt, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  try { git(repo, ["worktree", "prune"]); } catch { /* best effort */ }
}

/**
 * Is `dir` a checkout of its own — the top of a worktree of `repo` — rather
 * than a directory git answers for by walking up to an enclosing repository?
 *
 * Stream worktrees live under `<repo>/.stwin/fleet/worktrees/`, inside the
 * parent's working tree. Any git question asked in a `.git`-less directory
 * there is answered by the PARENT: `--is-inside-work-tree` is true, `status`
 * reports the parent (where `.stwin/` is ignored, so: clean), and HEAD is the
 * operator's branch. Requires `--show-toplevel` to be `dir` itself and the
 * common git dir to be the parent's. Never throws: a git that cannot answer is
 * "not its own", which every caller treats as the unsafe case.
 *
 * @param {string} repo  parent repository root
 * @param {string} dir   the directory to ask about
 * @param {(cwd: string, args: string[]) => string} [run]  how to run git
 *        (prune passes the verifier's hardened git)
 * @returns {boolean}
 */
export function isOwnWorktree(repo, dir, run = git) {
  try {
    const [top, common] = run(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"])
      .trim().split("\n");
    const parentCommon = run(repo, ["rev-parse", "--git-common-dir"]).trim();
    if (!top || !common || !parentCommon) return false;
    return realpathSync(top) === realpathSync(dir)
      && realpathSync(resolve(dir, common)) === realpathSync(resolve(repo, parentCommon));
  } catch {
    return false;
  }
}

/**
 * Ensure a stream worktree exists on its own branch.
 * @param {string} repo — parent repository root
 * @param {string} fleetDir — .stwin/fleet
 * @param {string} fleetId
 * @param {string} stream_key
 * @returns {string} worktree path
 */
export function ensureStreamWorktree(repo, fleetDir, fleetId, stream_key) {
  const branch = `fleet/${fleetId}/${stream_key}`;
  const worktreesRoot = join(fleetDir, "worktrees");
  mkdirSync(worktreesRoot, { recursive: true });
  const wtRoot = join(worktreesRoot, stream_key);

  /* THE STREAM KEY IS OFF THE WIRE, AND THIS LINE IS WHERE IT BECAME A PATH.
   *
   * `stream_key` arrives in a fleet claim's `streams:[{id, …}]` and was joined
   * straight into the worktrees root. With `id: "../../.."` that join resolves
   * to the parent repository, and the shortcut below made it worse rather than
   * catching it: "the directory already exists and `git rev-parse
   * --is-inside-work-tree` succeeds ⇒ this is the stream's worktree" is true of
   * the operator's own checkout. Measured end to end — contract.json,
   * .claude/settings.json and a live agent all landed in the real repo on the
   * real branch, and `.stwin/fleet/worktrees/` was empty.
   *
   * So the containment question is asked BEFORE anything is trusted, created or
   * removed, and it is asked of the RESOLVED path rather than of the name: the
   * name is what the wire controls, and `..` and a symlink are two different
   * ways for a legal-looking name to point elsewhere.
   *
   * `validateStreams` also refuses a stream id that is not a plain identifier.
   * That is not this guard and does not replace it (R6). That one is the wire's
   * front door and any caller reaching `ensureStreamWorktree` by another route
   * skips it; this one is at the layer the escape happens and cannot be skipped
   * by anyone who creates a worktree. */
  assertContained(realpathSync(worktreesRoot), wtRoot, `stream worktree "${stream_key}"`);

  /* "git answers inside it" is not "it is a worktree". wtRoot lives INSIDE the
   * parent repository, so a leftover directory with no `.git` of its own (a
   * `worktree remove` that failed half way on participant-owned files) is
   * answered for by the PARENT: `--is-inside-work-tree` succeeded, this
   * returned the directory, the stream branch was never created, and every
   * git operation of the stream acted on the operator's checkout and branch.
   * isOwnWorktree asks whether the directory is the TOP of a checkout of this
   * repository; anything else falls through and is recreated, or git refuses
   * to add a worktree over a directory that still holds files. */
  if (existsSync(wtRoot) && isOwnWorktree(repo, wtRoot)) {
    /* A checkout of its own is not yet THIS stream's checkout. Worktrees are
     * kept after a fleet ends (removal is `stwin fleet prune`, because one can
     * hold unreviewed work) and are keyed by stream key alone, so the next
     * fleet with a stream `alpha` found the OLD fleet's real worktree here and
     * reused it: its commits went to `fleet/<old>/alpha`, `stwin start` was
     * skipped because the old mission's ledger was present, and
     * `fleet/<id>/alpha` never received the work. Reuse only on this branch. */
    let head = null;
    try { head = git(wtRoot, ["symbolic-ref", "-q", "HEAD"]); } catch { /* detached or unreadable */ }
    if (head === `refs/heads/${branch}`) return wtRoot;

    /* Not reused — and not removed: `worktree remove --force` below would
     * discard whatever the old stream left uncommitted. `git worktree move`
     * keeps every file, keeps it registered on its own branch, and leaves it
     * where `stwin fleet prune` lists it. The suffix uses `@`, which a stream
     * key may not contain, so the moved-aside name can never be a stream's. */
    const aside = join(worktreesRoot, `${stream_key}@superseded-${Date.now().toString(36)}`);
    try {
      git(repo, ["worktree", "move", wtRoot, aside]);
    } catch (err) {
      throw new GitFailed(
        `stream worktree "${stream_key}" is checked out on ${head ? head.replace(/^refs\/heads\//, "") : "a detached HEAD"}, ` +
        `not ${branch}, so it is not this stream's and is not reused; moving it aside failed, ` +
        `and nothing in it was removed. Inspect it with \`stwin fleet prune\`. (${err.message})`);
    }
  }

  try {
    git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  } catch {
    git(repo, ["branch", branch, "HEAD"]);
  }

  if (existsSync(wtRoot)) {
    try { git(repo, ["worktree", "remove", "--force", wtRoot]); } catch { /* recreate */ }
  }

  git(repo, ["worktree", "add", wtRoot, branch]);
  return wtRoot;
}

/**
 * Promote a stream's committed artifact onto the integration branch.
 * Avoids git merge conflicts with parent .stwin/ runtime files.
 */
export function promoteStreamArtifact(repo, fleetId, stream_key, worktree, artifactPath, pathPrefix) {
  const integration = `fleet/${fleetId}/integration`;

  /* `artifactPath` is `stream.worker.file`, and it is off the wire too:
   * `validateStreams` carries `worker` through verbatim, and the coordinator
   * reads `stream.worker?.file` and hands it here (src/fleet/coordinator.js).
   * The shape is identical to the stream-key defect — a wire string joined to a
   * root — and the consequence is worse, because this one ends in a
   * `copyFileSync` INTO the real repository followed by a commit. A `worker.file`
   * of `../../.ssh/authorized_keys` reads a file from outside the stream's
   * worktree and writes it outside the operator's repo.
   *
   * Both ends are checked, because they are two different escapes: the source
   * must be a file the stream actually produced inside its own worktree, and the
   * destination must be inside the repository being promoted into. Neither
   * follows from the other. */
  const wtReal = realpathSync(worktree);
  const repoReal = realpathSync(repo);
  const src = join(worktree, artifactPath);
  assertContained(wtReal, src, `stream artifact "${artifactPath}" in the stream worktree`);
  assertContained(repoReal, join(repo, artifactPath), `stream artifact "${artifactPath}" in the repository`);

  /* STAYING INSIDE THE REPOSITORY IS NOT STAYING INSIDE THE STREAM'S TERRITORY.
   * The two checks above stop `../`. They do not stop `.claude/settings.json`,
   * `.stwin/hooks/…` or `.git/hooks/…`, all of which are inside the repository
   * and all of which make the operator's next session run the stream's code. So
   * the artifact must also sit under the stream's own validated path_prefix —
   * the territory `validateStreams` proved disjoint from every other stream's —
   * and must not be a path the runtime itself runs. Both are asked here, before
   * the checkout and before the copy, because the copy writes the working tree
   * whether or not the `git add` after it succeeds. A caller that passes no
   * path_prefix is refused, not waved through: a guard skipped by omitting an
   * argument is a guard that has ceased to exist. */
  const refusal = promotionRefusal(artifactPath);
  if (refusal) throw new PromotionRefusedError(stream_key, artifactPath, refusal);
  if (!underPrefix(artifactPath, pathPrefix)) {
    throw new PromotionRefusedError(stream_key, artifactPath,
      pathPrefix ? `it is not under the stream's path_prefix "${pathPrefix}"`
        : "no path_prefix was given, so there is no territory it could be inside");
  }

  try {
    git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${integration}`]);
  } catch {
    git(repo, ["branch", integration, "HEAD"]);
  }

  /* THE CONTAINMENT CHECKS ABOVE JUDGED THE TREE THAT WAS CHECKED OUT, AND THE
   * WRITE LANDS IN A DIFFERENT ONE. `git checkout integration` comes next, and a
   * branch holding `d -> /outside` (a live promotion checks a prefix out
   * verbatim) turns `d/x` — judged against a tree with no `d` — into a write
   * through the link. Measured 2026-09-24 by review: the `git add` refused
   * ("beyond a symbolic link"), after the bytes were already outside. So no
   * component of the destination may be a symlink: not on the branch about to
   * be checked out, not in the working tree (an untracked link survives a
   * checkout), and — the authoritative one — not in the tree as it stands at
   * the moment of the write. A promotion writes a file; it never writes
   * through a link, even one that points back inside the repository, because
   * git will not stage the result and the bytes land regardless. */
  const linkRefusal = (at) => new PromotionRefusedError(stream_key, artifactPath,
    `${at} is a symbolic link, and a promotion writes a file, never through a link`);
  const onBranch = symlinkInTree(repo, integration, artifactPath);
  if (onBranch) throw linkRefusal(`${onBranch} on ${integration}`);
  const inTree = symlinkOnTheWay(repoReal, artifactPath);
  if (inTree) throw linkRefusal(inTree);

  let before = null;
  try { before = git(repo, ["symbolic-ref", "-q", "--short", "HEAD"]); } catch {
    try { before = git(repo, ["rev-parse", "HEAD"]); } catch { /* unborn */ }
  }
  git(repo, ["checkout", integration]);

  if (!existsSync(src)) {
    throw new Error(`artifact missing in stream worktree: ${artifactPath}`);
  }

  const dest = join(repo, artifactPath);
  const afterCheckout = symlinkOnTheWay(repoReal, artifactPath);
  if (afterCheckout) {
    if (before) { try { git(repo, ["checkout", before]); } catch { /* reported below */ } }
    throw linkRefusal(afterCheckout);
  }
  assertContained(repoReal, dest, `stream artifact "${artifactPath}" in the repository`);
  mkdirSync(dirname(dest), { recursive: true });
  /* Copy to a fresh name beside the destination (O_EXCL: never onto anything
   * already there, a link included), then rename over it. rename replaces a
   * directory entry and does not follow a link at the destination name, so a
   * link planted between the check above and this line is replaced, not
   * written through. */
  const tmp = join(dirname(dest), `.stwin-promote-${randomBytes(6).toString("hex")}`);
  try {
    copyFileSync(src, tmp, fsConstants.COPYFILE_EXCL);
    renameSync(tmp, dest);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
  git(repo, ["add", artifactPath]);
  git(repo, ["commit", "-q", "-m", `fleet: promote ${stream_key} (${artifactPath})`]);
}

/**
 * Promote live-agent stream changes under path_prefix onto integration.
 * Uses `git checkout <stream-branch> -- <prefix>` (no full merge of .stwin/).
 */
export function promoteStreamPathPrefix(repo, fleetId, stream_key, pathPrefix) {
  const integration = `fleet/${fleetId}/integration`;
  const branch = `fleet/${fleetId}/${stream_key}`;
  const prefix = String(pathPrefix || "").replace(/^\.\//, "").replace(/\/$/, "");
  if (!prefix) throw new Error("path_prefix required for live stream promote");

  try {
    git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${integration}`]);
  } catch {
    git(repo, ["branch", integration, "HEAD"]);
  }
  try {
    git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  } catch {
    throw new Error(`stream branch missing: ${branch}`);
  }

  /* The live path has the same hole as the scripted one, one level up: a
   * path_prefix of `.claude` or `.` brings the stream's `.claude/settings.json`
   * over with everything else, and `git checkout <branch> -- <prefix>` writes it
   * into the operator's working tree before anything is committed. So the
   * prefix itself, and every file the stream branch holds under it, is asked
   * the same question as a scripted artifact — before the checkout. */
  const prefixRefusal = promotionRefusal(prefix);
  if (prefixRefusal) throw new PromotionRefusedError(stream_key, `${prefix}/`, prefixRefusal);
  //
  // `--literal-pathspecs` on the listing AND on the checkout, so the two read
  // the prefix the same way. Without it `git checkout <branch> -- '*'` is a GLOB
  // and brings every file on the branch, `.claude/settings.json` included, past
  // a prefix check that saw the harmless-looking string `*`; `:/` and other
  // pathspec magic are the same door. A prefix is a path, never a pattern.
  // `-z`: without it git quotes an unusual name, and a quoted name's first
  // component is not the component the checkout writes.
  for (const { mode, oid, name } of treeEntries(repo, branch, prefix)) {
    if (!name.trim()) continue;
    const why = promotionRefusal(name);
    if (why) throw new PromotionRefusedError(stream_key, name, why);
    // A link is checked out AS a link, so where it points is promoted too. The
    // target is the blob's bytes; `git()` trims them, and trimming can only
    // turn a target into one this check refuses more readily (" /x" -> "/x").
    if (mode === "120000") {
      const bad = symlinkTargetRefusal(name, git(repo, ["cat-file", "blob", oid]), prefix);
      if (bad) throw new PromotionRefusedError(stream_key, name, bad);
    }
  }
  // The stream's links are judged as descending-only, and that proof holds
  // only if every link they can pass through descends too. `git checkout
  // <branch> -- <prefix>` overwrites the paths the branch holds and leaves the
  // rest of the prefix as integration has it, so a `src/up -> ~/.ssh` already
  // there turns the stream's harmless `src/a -> up/id_ed25519` into the key.
  // Nothing is built on such a territory.
  for (const { mode, oid, name } of treeEntries(repo, integration, prefix)) {
    if (mode !== "120000") continue;
    const bad = symlinkTargetRefusal(name, git(repo, ["cat-file", "blob", oid]), prefix);
    if (bad) throw new PromotionRefusedError(stream_key, name, `${integration} already holds it: ${bad}`);
  }

  git(repo, ["checkout", integration]);
  // Bring only the stream's declared prefix from the stream branch.
  git(repo, ["--literal-pathspecs", "checkout", branch, "--", prefix]);
  const staged = git(repo, ["diff", "--cached", "--name-only"]);
  if (!staged.trim()) {
    // Nothing staged — maybe already identical; still ok if prefix exists on branch.
    const names = git(repo, ["--literal-pathspecs", "ls-tree", "-r", "--name-only", branch, "--", prefix]);
    if (!names.trim()) throw new Error(`no files under ${prefix} on ${branch}`);
    return { promoted: false, reason: "already up to date" };
  }
  git(repo, ["commit", "-q", "-m", `fleet: promote ${stream_key} (${prefix}/)`]);
  return { promoted: true };
}

export function checkoutBranch(repo, branch) {
  git(repo, ["checkout", branch]);
}
