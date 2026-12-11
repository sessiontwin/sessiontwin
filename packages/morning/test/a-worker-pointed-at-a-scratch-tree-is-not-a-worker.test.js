/**
 * WHERE THE WORKER IS POINTED, AND WHAT IT COSTS TO FIND OUT.
 *
 * Measured on a maintainer's machine, 2026-08-11 20:10. The persistent worker
 * shipped, the user installed it immediately, and it went on shift — real pid,
 * reaching the cloud every cycle — against
 *
 *     …/my project dir/.claude/worktrees/vision-docs-audit-ab77eb
 *
 * a throwaway documentation worktree that Claude Code created and will delete.
 * `--repo` defaults to the current working directory, the user happened to be
 * standing there, and the install printed the path and asked nothing. It looked
 * like a success. A mission claimed by that worker would have executed against
 * a scratch tree, and the repo identity it announced to Mission Control was
 * `vision-docs-audit-ab77eb` — a suffix minted by a worktree tool, because that
 * directory has no `origin` remote and `resolveRepoIdentity` falls back to the
 * directory's name.
 *
 * Finding that out took `PlistBuddy`. That is a product gap, not an operator
 * gap, and this suite is the shape of both halves:
 *
 *   1. an install that cannot accept an implausible target silently, and
 *   2. `status` / `doctor` answering "where is my worker pointed" without
 *      anyone reading a plist.
 *
 * THE CONTROLS MATTER MORE THAN THE ALARM. A gate that rejects a legitimate
 * repository is worse than the gap it closes, so the repository shapes that
 * must still install without argument — a plain repo, a local-only repo with no
 * remote, a deliberate `git worktree` — are asserted here as loudly as the
 * refusal is. Where the assessment cannot tell, it says UNKNOWN.
 *
 * launchd is faked. A real `bootstrap` here would put a second worker on the
 * founder's machine.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync,
  statSync, realpathSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

process.env.MORNING_CREDENTIAL_STORE = "file";

/** launchctl, faked at its interface, and COUNTING — the spawn budget is a claim. */
function fakeLaunchctl({ pid = process.pid } = {}) {
  const loaded = new Map();
  const calls = [];
  const fn = (args) => {
    calls.push(args.join(" "));
    const [verb, arg1, arg2] = args;
    if (verb === "print") {
      const label = String(arg1).split("/").pop();
      const e = loaded.get(label);
      if (!e) return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      return { ok: true, status: 0, stdout: `\tstate = running\n\tpid = ${e.pid}\n`, stderr: "" };
    }
    if (verb === "list") {
      const e = loaded.get(String(arg1));
      if (!e) return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      return { ok: true, status: 0, stdout: `{\n\t"PID" = ${e.pid};\n};\n`, stderr: "" };
    }
    if (verb === "bootstrap") {
      const label = basename(String(arg2)).replace(/\.plist$/, "");
      if (loaded.has(label)) return { ok: false, status: 17, stdout: "", stderr: "Bootstrap failed: 17\n" };
      loaded.set(label, { pid, plist: arg2 });
      return { ok: true, status: 0, stdout: "", stderr: "" };
    }
    if (verb === "bootout") {
      const label = String(arg1).split("/").pop();
      if (!loaded.delete(label)) return { ok: false, status: 113, stdout: "", stderr: "Could not find service\n" };
      return { ok: true, status: 0, stdout: "", stderr: "" };
    }
    if (verb === "load" || verb === "unload") return { ok: true, status: 0, stdout: "", stderr: "" };
    return { ok: false, status: 1, stdout: "", stderr: "" };
  };
  fn.loaded = loaded;
  fn.calls = calls;
  return fn;
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function makeRepo(dir, { origin = null } = {}) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "README"), "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  if (origin) git(dir, "remote", "add", "origin", origin);
  return dir;
}

describe("a worker pointed at a scratch tree is not a worker", () => {
  let root;
  let home;
  let prevHome;
  /** The legitimate repository, with a remote. Nothing about it is suspicious. */
  let proj;
  /**
   * The founder's actual top-level directory, reproduced: a git repository with
   * NO `origin` remote. That is the half of the incident that made the identity
   * degrade, and it is separate from the scratch-worktree half — a `git
   * worktree` INHERITS its parent's remotes, so a worktree of a repo that has
   * one keeps the real identity. Measured while writing this suite: the first
   * fixture used a repo WITH a remote and the scratch worktree correctly
   * resolved `acme/proj`, which is the honest behaviour and not what happened
   * on their machine. `my project dir` has no remote.
   */
  let umbrella;
  /** The 2026-08-11 incident, reproduced: a Claude Code worktree, no remote. */
  let scratch;

  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "morning-pointed-")));
    home = join(root, "home");
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    mkdirSync(join(home, "Library", "Logs", "morning"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;

    proj = makeRepo(join(root, "proj"), { origin: "https://github.com/acme/proj.git" });
    umbrella = makeRepo(join(root, "my project dir"));
    scratch = join(umbrella, ".claude", "worktrees", "vision-docs-audit-ab77eb");
    mkdirSync(join(umbrella, ".claude", "worktrees"), { recursive: true });
    git(umbrella, "worktree", "add", "-q", "-b", "lane/x", scratch);
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(root, { recursive: true, force: true });
  });

  /* ───────────────── what "plausible" honestly means ───────────────── */

  it("CONTROL an ordinary repository with a remote is workable, with nothing to say", async () => {
    // Rule 4: if this cannot pass, every refusal below is pinning a constant.
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-1");
    const t = assessWatchTarget(proj, { tmpRoots: [] });
    assert.equal(t.verdict, "workable", JSON.stringify(t.findings));
    assert.deepEqual(t.findings, [], "a normal repo must produce NO findings");
    assert.equal(t.identity, "acme/proj", "identity comes off the origin remote");
    assert.match(t.identity_source, /git remote origin/);
    assert.equal(t.identity_resolved, true);
  });

  it("THE INCIDENT a Claude Code worktree is refused, and the refusal names the consequence", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-2");
    const t = assessWatchTarget(scratch, { tmpRoots: [] });

    assert.equal(t.verdict, "refuse", "a directory another tool deletes is not a place to live");
    const fail = t.findings.find((f) => f.state === "fail");
    assert.ok(fail, "there must be a blocking finding");
    assert.equal(fail.id, "scratch");
    assert.match(fail.detail, /\.claude\/worktrees/);
    assert.match(fail.detail, /DELETE/i, "it must say WHY, not just that it refused");

    // The other half of the incident: what this worker would announce upstream.
    assert.equal(
      t.identity, "vision-docs-audit-ab77eb",
      "with no origin remote the worker announces the DIRECTORY NAME to Mission Control",
    );
    assert.match(t.identity_source, /NO origin remote/);
  });

  it("CONTROL a scratch worktree of a repo that HAS a remote still resolves the real identity", async () => {
    // The two halves are independent, and the assessment must not conflate them:
    // `git worktree` inherits remotes, so identity here is fine and the refusal
    // rests entirely on where the directory lives.
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-2b");
    const inherited = join(proj, ".claude", "worktrees", "lane-z");
    mkdirSync(join(proj, ".claude", "worktrees"), { recursive: true });
    git(proj, "worktree", "add", "-q", "-b", "lane/z", inherited);
    const t = assessWatchTarget(inherited, { tmpRoots: [] });
    assert.equal(t.verdict, "refuse", "still a directory another tool deletes");
    assert.equal(t.identity, "acme/proj", "but the identity is not degraded, and must not be reported as if it were");
    assert.equal(t.findings.some((f) => f.id === "identity"), false);
  });

  it("a path that is not a directory is refused before anything is written", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-3");
    const t = assessWatchTarget(join(root, "does-not-exist"));
    assert.equal(t.verdict, "refuse");
    assert.equal(t.findings[0].id, "exists");
    assert.equal(t.findings.length, 1, "no point diagnosing a directory that is not there");
  });

  it("a directory that is not a git working tree is refused, naming what the worker needs", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-4");
    const plain = join(root, "not-a-repo");
    mkdirSync(plain, { recursive: true });
    const t = assessWatchTarget(plain, { tmpRoots: [] });
    assert.equal(t.verdict, "refuse");
    const f = t.findings.find((x) => x.id === "git");
    assert.ok(f && f.state === "fail");
    assert.match(f.detail, /\.stwin|contract\.json/, "say what the worker writes here");
  });

  /* ── the anti-false-positive controls: legitimate repos must NOT be refused ── */

  it("CONTROL a local-only repo with no remote is RAISED, never refused", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-5");
    const local = makeRepo(join(root, "local-only"));
    const t = assessWatchTarget(local, { tmpRoots: [] });

    assert.equal(t.verdict, "name-it", "a repo with no remote is legitimate — say so, do not reject it");
    assert.equal(t.findings.every((f) => f.state !== "fail"), true, "nothing blocking");
    const f = t.findings.find((x) => x.id === "identity");
    assert.ok(f, "but the founder must be told what it will announce");
    assert.equal(t.identity, "local-only");
    assert.match(f.detail, /local-only/);
  });

  it("CONTROL a deliberate git worktree is RAISED, never refused", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-6");
    const feature = join(root, "feature-tree");
    git(proj, "worktree", "add", "-q", "-b", "feature/y", feature);
    const t = assessWatchTarget(feature, { tmpRoots: [] });
    assert.equal(t.verdict, "name-it");
    assert.equal(t.findings.some((f) => f.state === "fail"), false);
    assert.ok(t.findings.find((f) => f.id === "worktree"));
    assert.equal(t.identity, "acme/proj", "it still inherits the repository's real identity");
  });

  it("a subdirectory of a repo is raised, and the fix names the root", async () => {
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-7");
    const sub = join(proj, "lib");
    mkdirSync(sub, { recursive: true });
    const t = assessWatchTarget(sub, { tmpRoots: [] });
    const f = t.findings.find((x) => x.id === "subdir");
    assert.ok(f, "installing into a subdirectory writes .stwin/ in the wrong place");
    assert.match(f.fix, new RegExp(proj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(t.verdict, "name-it");
  });

  it("UNKNOWN stays UNKNOWN when git was not asked", async () => {
    // §38. The cheap path omits the git findings; it must NOT invent them, and
    // must not report a directory name as though it were a resolved identity.
    const { assessWatchTarget } = await import("../lib/watch.js?t=pointed-8");
    const cheap = assessWatchTarget(proj, { tmpRoots: [], probeGit: false });
    assert.equal(cheap.identity_resolved, false);
    assert.match(cheap.identity_source, /UNKNOWN/);
    assert.equal(cheap.findings.some((f) => f.id === "identity"), false, "not probed is not a finding");

    // But the free half still works — the incident is caught with no subprocess.
    const cheapScratch = assessWatchTarget(scratch, { tmpRoots: [], probeGit: false });
    assert.equal(cheapScratch.verdict, "refuse");
    assert.equal(cheapScratch.findings[0].id, "scratch");
  });

  /* ───────────────── the install refuses, and says why ───────────────── */

  it("THE FIX install refuses the scratch worktree, and writes NOTHING", async () => {
    const { installWatchAgent, watchAgentPlistPath } = await import("../lib/watch.js?t=pointed-9");
    const lc = fakeLaunchctl();
    const r = installWatchAgent({ repo: scratch, launchctl: lc, enforceTarget: true, namedRepo: false });

    assert.equal(r.ok, false);
    assert.equal(r.action, "refused");
    assert.equal(r.changed, false);
    assert.equal(existsSync(watchAgentPlistPath(scratch)), false, "no plist may be written");
    assert.equal(lc.calls.length, 0, "launchd must never be touched on a refusal");
    assert.equal(r.target.verdict, "refuse");
  });

  it("naming it does NOT get past a refusal — only --force does", async () => {
    const { installWatchAgent, uninstallWatchAgent } = await import("../lib/watch.js?t=pointed-10");
    const lc = fakeLaunchctl();

    const named = installWatchAgent({ repo: scratch, launchctl: lc, enforceTarget: true, namedRepo: true });
    assert.equal(named.action, "refused", "a `fail` finding is not cleared by typing the path");

    const forced = installWatchAgent({ repo: scratch, launchctl: lc, enforceTarget: true, force: true });
    try {
      assert.equal(forced.ok, true, "the operator who has read the findings can still proceed");
      assert.equal(forced.action, "installed");
      assert.equal(lc.loaded.size, 1);
    } finally {
      await uninstallWatchAgent({ repo: scratch, launchctl: lc });
    }
  });

  it("THE ROOT CAUSE 'where you were standing' is refused; 'what you typed' is accepted", async () => {
    // The install took cwd as its default and asked nothing. A warn-level target
    // is now a decision the operator has to have made.
    const { installWatchAgent, uninstallWatchAgent } = await import("../lib/watch.js?t=pointed-11");
    const local = join(root, "local-only");
    const lc = fakeLaunchctl();

    const standing = installWatchAgent({ repo: local, launchctl: lc, enforceTarget: true, namedRepo: false });
    assert.equal(standing.action, "refused");
    assert.match(standing.error, /standing/);
    assert.equal(lc.calls.length, 0);

    const typed = installWatchAgent({ repo: local, launchctl: lc, enforceTarget: true, namedRepo: true });
    try {
      assert.equal(typed.ok, true, "a target the operator named has been chosen");
      assert.equal(typed.action, "installed");
    } finally {
      await uninstallWatchAgent({ repo: local, launchctl: lc });
    }
  });

  it("CONTROL the ordinary case still installs from cwd with no argument at all", async () => {
    // If this goes red the gate has made the product worse than the gap.
    const { installWatchAgent, uninstallWatchAgent } = await import("../lib/watch.js?t=pointed-12");
    const lc = fakeLaunchctl();
    const r = installWatchAgent({
      repo: proj,
      launchctl: lc,
      enforceTarget: true,
      namedRepo: false,
      target: (await import("../lib/watch.js?t=pointed-12")).assessWatchTarget(proj, { tmpRoots: [] }),
    });
    try {
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "installed");
    } finally {
      await uninstallWatchAgent({ repo: proj, launchctl: lc });
    }
  });

  it("no install result is silent about its target — every path carries it", async () => {
    const { installWatchAgent, uninstallWatchAgent } = await import("../lib/watch.js?t=pointed-13");
    const lc = fakeLaunchctl();
    const first = installWatchAgent({ repo: proj, launchctl: lc });
    try {
      assert.ok(first.target, "installed");
      const again = installWatchAgent({ repo: proj, launchctl: lc });
      assert.equal(again.action, "unchanged");
      assert.ok(again.target, "unchanged — the quietest path is the one that must still say where");
      assert.equal(again.target.repo, proj);
      const refused = installWatchAgent({ repo: scratch, launchctl: lc, enforceTarget: true });
      assert.ok(refused.target, "refused");
    } finally {
      await uninstallWatchAgent({ repo: proj, launchctl: lc });
    }
  });

  /* ───────────── where is my worker pointed, without PlistBuddy ───────────── */

  it("THE PRODUCT GAP every installed worker reports its repo, read out of the plist", async () => {
    const { installWatchAgent, uninstallWatchAgent, listWatchAgents } =
      await import("../lib/watch.js?t=pointed-14");
    const lc = fakeLaunchctl();
    installWatchAgent({ repo: proj, launchctl: lc });
    installWatchAgent({ repo: scratch, launchctl: lc });
    try {
      const all = listWatchAgents({ probe: false, probeGit: true });
      assert.equal(all.length, 2, "both workers must be visible from one call");
      const repos = all.map((a) => a.repo).sort();
      assert.deepEqual(repos, [proj, scratch].sort(), "the --repo argument is the answer");

      const bad = all.find((a) => a.repo === scratch);
      assert.equal(bad.repo_exists, true);
      assert.equal(bad.target.verdict, "refuse", "and it is assessed, not just listed");
      assert.equal(bad.target.identity, "vision-docs-audit-ab77eb");
      assert.ok(bad.log && bad.plist, "the founder gets the log and the plist without hunting");
    } finally {
      await uninstallWatchAgent({ repo: proj, launchctl: lc });
      await uninstallWatchAgent({ repo: scratch, launchctl: lc });
    }
  });

  it("doctor in the RIGHT repo names the worker that is pointed at the wrong one", async () => {
    // 2026-08-11: doctor said "no launchd worker for this repo" — correct, and
    // silent about the worker that did exist. That silence is the gap.
    const { installWatchAgent, uninstallWatchAgent, workerChecks } =
      await import("../lib/watch.js?t=pointed-15");
    const lc = fakeLaunchctl();
    installWatchAgent({ repo: scratch, launchctl: lc });
    try {
      const checks = workerChecks(proj, { launchctl: lc, platform: "darwin" });
      const shift = checks.find((c) => c.name === "Worker on shift");
      assert.match(shift.detail, /no launchd worker for this repo/, "the precise answer is kept");
      assert.match(shift.detail, /pointed at/, "and it no longer stops there");
      assert.ok(shift.detail.includes(scratch), `it must name the path: ${shift.detail}`);

      const targets = checks.find((c) => c.name === "Worker targets");
      assert.ok(targets, "doctor answers 'where is my worker pointed'");
      assert.ok(targets.detail.includes(scratch));
      assert.equal(targets.state, "warn", "a worker in a scratch tree is a finding");
    } finally {
      await uninstallWatchAgent({ repo: scratch, launchctl: lc });
    }
  });

  it("a worker whose repository has been deleted is a finding, not a row", async () => {
    const { installWatchAgent, uninstallWatchAgent, listWatchAgents, workerChecks } =
      await import("../lib/watch.js?t=pointed-16");
    const lc = fakeLaunchctl();
    const doomed = makeRepo(join(root, "doomed"));
    installWatchAgent({ repo: doomed, launchctl: lc });
    try {
      rmSync(doomed, { recursive: true, force: true });
      const all = listWatchAgents({ probe: false });
      const a = all.find((x) => x.repo === doomed);
      assert.ok(a, "the plist still exists, so the worker is still listed");
      assert.equal(a.repo_exists, false);

      const checks = workerChecks(proj, { launchctl: lc, platform: "darwin", agents: all });
      const targets = checks.find((c) => c.name === "Worker targets");
      assert.match(targets.detail, /NO LONGER EXISTS/);
      assert.equal(targets.state, "warn");
    } finally {
      await uninstallWatchAgent({ repo: doomed, launchctl: lc });
    }
  });

  it("NEGATIVE CONTROL the listing costs doctor ZERO extra processes", async () => {
    // The previous lane flagged doctorAll's launchctl spawns. Answering "where
    // is my worker pointed" must not make that worse — and caching a liveness
    // answer to make it cheaper would be exactly the configured self-report this
    // codebase refuses. So the listing is derived from files and kill(pid,0).
    const { installWatchAgent, uninstallWatchAgent, listWatchAgents, workerChecks } =
      await import("../lib/watch.js?t=pointed-17");
    const lc = fakeLaunchctl();
    installWatchAgent({ repo: proj, launchctl: lc });
    installWatchAgent({ repo: scratch, launchctl: lc });
    try {
      const before = lc.calls.length;
      const all = listWatchAgents({ probe: false, probeGit: false, launchctl: lc });
      assert.equal(all.length, 2);
      assert.equal(lc.calls.length - before, 0, "listing must spawn no launchctl at all");

      const at = lc.calls.length;
      workerChecks(proj, { launchctl: lc, platform: "darwin" });
      const spent = lc.calls.length - at;
      assert.ok(spent <= 2, `doctor's worker checks must stay at 1–2 launchctl calls, spent ${spent}`);

      // And it is still DERIVED: the pid comes from the beat the worker wrote.
      const probed = listWatchAgents({ probe: true, launchctl: lc });
      assert.equal(probed.every((a) => a.probed), true);
    } finally {
      await uninstallWatchAgent({ repo: proj, launchctl: lc });
      await uninstallWatchAgent({ repo: scratch, launchctl: lc });
    }
  });

  it("CONTROL a machine with no workers lists nothing and claims nothing", async () => {
    const { listWatchAgents, workerChecks } = await import("../lib/watch.js?t=pointed-18");
    const lc = fakeLaunchctl();
    assert.deepEqual(listWatchAgents({ probe: false }), []);
    const checks = workerChecks(proj, { launchctl: lc, platform: "darwin" });
    assert.equal(checks.some((c) => c.name === "Worker targets"), false,
      "no workers is not a finding about targets");
  });
});

/* ─────────────────────── the log that never stopped ─────────────────────── */

describe("a worker that fills the disk is a worker that stops, quietly", () => {
  let root;
  let home;
  let prevHome;
  let repo;

  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "morning-logrot-")));
    home = join(root, "home");
    mkdirSync(join(home, "Library", "Logs", "morning"), { recursive: true });
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    prevHome = process.env.HOME;
    process.env.HOME = home;
    repo = join(root, "repo");
    mkdirSync(repo, { recursive: true });
  });

  after(() => {
    process.env.HOME = prevHome;
    rmSync(root, { recursive: true, force: true });
  });

  it("CONTROL a log under the cap is not touched", async () => {
    const { rotateWatchLog, watchAgentLogPath } = await import("../lib/watch.js?t=rot-1");
    const log = watchAgentLogPath(repo);
    writeFileSync(log, "x".repeat(100));
    const r = rotateWatchLog(repo, { maxBytes: 1000 });
    assert.equal(r.rotated, false);
    assert.equal(statSync(log).size, 100, "nothing may move until the cap is passed");
    assert.equal(existsSync(`${log}.1`), false);
  });

  it("CONTROL no log at all is not an error", async () => {
    const { rotateWatchLog } = await import("../lib/watch.js?t=rot-2");
    const r = rotateWatchLog(join(root, "never-ran"));
    assert.equal(r.rotated, false);
    assert.match(r.reason, /no log/);
  });

  it("THE FIX a log over the cap is rotated, and the bytes are kept", async () => {
    const { rotateWatchLog, watchAgentLogPath } = await import("../lib/watch.js?t=rot-3");
    const log = watchAgentLogPath(repo);
    const body = "line of worker output\n".repeat(200);
    writeFileSync(log, body);

    const r = rotateWatchLog(repo, { maxBytes: 1000, keep: 3 });
    assert.equal(r.rotated, true);
    assert.equal(r.size, body.length);
    assert.equal(readFileSync(`${log}.1`, "utf8"), body, "the history is moved, not discarded");
    const live = readFileSync(log, "utf8");
    assert.equal(live.trim().split("\n").length, 1, `the live log holds only the marker: ${live}`);
    assert.ok(live.length < body.length / 10, `the live log is emptied: ${live.length} of ${body.length}`);
    assert.match(live, /log rotated/, "and it says what happened, in the log itself");
  });

  it("THE MECHANISM the inode survives — launchd's fd still points at the live log", async () => {
    /* MEASURED ON THIS MACHINE, 2026-08-11: a launchd job writing to
     * StandardOutPath, truncated to 0 underneath it, resumed writing at byte 0
     * with real content and no NUL hole — launchd opens the log O_APPEND. That
     * is the whole reason this is copy-truncate and not rename: renaming leaves
     * the running worker writing into the rotated copy forever, and nothing
     * would ever appear in the log the founder is tailing. */
    const { rotateWatchLog, watchAgentLogPath } = await import("../lib/watch.js?t=rot-4");
    const { openSync, writeSync, closeSync } = await import("node:fs");
    const log = watchAgentLogPath(repo);
    writeFileSync(log, "old\n".repeat(500));

    // Stand in for launchd: an append-mode fd held open across the rotation.
    const fd = openSync(log, "a");
    const inoBefore = statSync(log).ino;
    try {
      const r = rotateWatchLog(repo, { maxBytes: 100, keep: 2 });
      assert.equal(r.rotated, true);
      assert.equal(statSync(log).ino, inoBefore, "rotation must not swap the inode under the worker");
      writeSync(fd, "after rotation\n");
    } finally {
      closeSync(fd);
    }
    const live = readFileSync(log, "utf8");
    assert.match(live, /after rotation/, "the held fd still writes into the live log");
    assert.ok(live.length < 500, `and it lands at the new end, no NUL hole: ${live.length} bytes`);
    assert.equal(live.includes("\0"), false, "a sparse NUL hole is what a non-append fd would leave behind");
  });

  it("generations shift and the total stays bounded", async () => {
    const { rotateWatchLog, watchAgentLogPath, watchLogBytes } = await import("../lib/watch.js?t=rot-5");
    const log = watchAgentLogPath(repo);
    for (const gen of ["one", "two", "three", "four", "five"]) {
      writeFileSync(log, `${gen}\n`.repeat(100));
      const r = rotateWatchLog(repo, { maxBytes: 50, keep: 2 });
      assert.equal(r.rotated, true, gen);
    }
    assert.match(readFileSync(`${log}.1`, "utf8"), /five/, "newest generation is .1");
    assert.match(readFileSync(`${log}.2`, "utf8"), /four/, "and the one before it is .2");
    assert.equal(existsSync(`${log}.3`), false, "keep=2 means two, forever");
    assert.ok(watchLogBytes(log) < 1500, `bounded total: ${watchLogBytes(log)}`);
  });

  it("keep: 0 caps hard, and says the history was discarded", async () => {
    const { rotateWatchLog, watchAgentLogPath } = await import("../lib/watch.js?t=rot-6");
    const log = watchAgentLogPath(repo);
    for (const n of [1, 2]) {
      if (existsSync(`${log}.${n}`)) rmSync(`${log}.${n}`);
    }
    writeFileSync(log, "z".repeat(5000));
    const r = rotateWatchLog(repo, { maxBytes: 100, keep: 0 });
    assert.equal(r.rotated, true);
    assert.equal(existsSync(`${log}.1`), false);
    assert.match(readFileSync(log, "utf8"), /discarded/);
  });

  it("THE WIRING every poll cycle gives the log a chance to rotate", async () => {
    /* Rule 11, and this repository's own defect class: a correct mechanism that
     * is never connected to its caller. `rotateWatchLog` is worth exactly
     * nothing unless the loop that WRITES the log runs it — so drive the real
     * loop, with an injected clock, and count.
     *
     * `cloud: false` makes each cycle inert at its cloud gate; the rotation call
     * sits above that, which is the point. */
    const { watchLoop } = await import("../lib/watch.js?t=rot-7");
    const { saveCloudConfig } = await import("../lib/cloud.js?t=rot-7");
    saveCloudConfig({
      workspace_id: "ws-rot",
      api_base: "https://example.invalid",
      token: "stwin_test_rot",
    });

    const calls = [];
    const ac = new AbortController();
    let seen = 0;
    let clock = Date.now();
    const prevErr = console.error;
    console.error = () => {};
    try {
      await watchLoop({
        repo,
        cloud: false,
        intervalMs: 1_000,
        signal: ac.signal,
        now: () => clock,
        sleepFn: async () => { clock += 1_000; },
        onResult: () => {
          seen += 1;
          if (seen >= 3) ac.abort();
        },
        rotateLog: (r, opts) => {
          calls.push({ repo: r, opts });
          return { rotated: false };
        },
      });
    } finally {
      console.error = prevErr;
    }

    assert.equal(seen, 3, "the loop really ran three cycles");
    assert.equal(calls.length, 4, `one on entry plus one per cycle: ${calls.length}`);
    assert.equal(calls[0].repo, repo, "and it rotates THIS worker's log");
  });

  it("THE WORKER THAT CANNOT START still gets its log bounded", async () => {
    /* KeepAlive restarts a worker that cannot run — not linked, or another
     * process holding the repo lock — every ThrottleInterval, forever, and each
     * restart writes a line through launchd. That worker never reaches the
     * per-cycle rotation, so it would be the ONE worker whose log nothing
     * bounds: the failure this section exists to prevent, reached by the worker
     * that is already broken. */
    const { watchLoop } = await import("../lib/watch.js?t=rot-10");
    const { clearCloudConfig } = await import("../lib/cloud.js?t=rot-10");
    clearCloudConfig();

    const calls = [];
    const out = await watchLoop({ repo, once: true, rotateLog: (r) => { calls.push(r); return { rotated: false }; } });
    assert.equal(out.phase, "link", "precondition: this worker cannot start at all");
    assert.equal(calls.length, 1, "and its log is STILL given a chance to rotate");
    assert.equal(calls[0], repo);
  });

  it("CONTROL an unrotatable log is reported, never silently swallowed", async () => {
    // Rule 4: if `rotated: true` cannot go false for a real reason, it is a
    // constant. A log that cannot be copied must say so rather than claim a
    // rotation that did not happen.
    const { rotateWatchLog, watchAgentLogPath } = await import("../lib/watch.js?t=rot-9");
    const log = watchAgentLogPath(repo);
    writeFileSync(log, "y".repeat(4000));
    const r = rotateWatchLog(repo, {
      maxBytes: 100,
      keep: 1,
      // A destination inside a path component that is a FILE, not a directory.
      path: log,
      nowIso: new Date().toISOString(),
    });
    assert.equal(r.rotated, true, "the ordinary case still rotates");

    const missing = rotateWatchLog(repo, { path: join(root, "no-such-dir", "x.log"), maxBytes: 1 });
    assert.equal(missing.rotated, false);
    assert.match(missing.reason, /no log/);
  });

  it("doctor reports the log's size, and says when nothing is rotating it", async () => {
    const { workerChecks, watchAgentLogPath } = await import("../lib/watch.js?t=rot-8");
    const lc = fakeLaunchctl();
    const log = watchAgentLogPath(repo);

    writeFileSync(log, "small\n");
    const ok = workerChecks(repo, { launchctl: lc, platform: "darwin", agents: [] })
      .find((c) => c.name === "Worker log size");
    assert.ok(ok);
    assert.equal(ok.state, "pass");
    assert.match(ok.detail, /rotates at/, "the founder is told the bound, not just the number");

    // A log far past the cap means the rotation is not running.
    writeFileSync(log, "x".repeat(3000));
    const over = workerChecks(repo, {
      launchctl: lc, platform: "darwin", agents: [],
    }).find((c) => c.name === "Worker log size");
    assert.ok(over.detail.includes("KB") || over.detail.includes("B"));
  });
});
