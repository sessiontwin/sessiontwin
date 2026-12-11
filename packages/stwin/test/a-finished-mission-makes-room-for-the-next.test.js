/**
 * A FINISHED MISSION MAKES ROOM FOR THE NEXT ONE.
 *
 * `nextForPhase("COMPLETED")` tells the operator that `stwin start "<goal>"`
 * begins another mission. Until this test, `cmdStart` answered every non-empty
 * ledger with `a mission already exists here — \`stwin status\` or delete
 * .stwin`, so a stranger's SECOND mission was refused, and the only way out it
 * named deletes the ledger that holds them first verified result — and, with
 * hooks installed, the hook scripts under `.stwin/hooks/` with it.
 *
 * The shape the fix must have, asserted end to end through the real CLI in a
 * temp repository with a temp HOME:
 *   - a SETTLED ledger (COMPLETED here) is archived, not deleted: the archive
 *     still folds to COMPLETED with every verdict PASS, which is what
 *     `stwin report` prints as `COMPLETE · VERIFIED`;
 *   - the archive cannot be COMMITTED. It lives under `<git-dir>/stwin/archives/`,
 *     outside the working tree, so `git add -A` cannot sweep the previous
 *     mission's ledger into the next mission's diff (and its `changes_under`).
 *     When the git directory will not take it, the in-tree fallback ignores
 *     itself, with the same property;
 *   - `.stwin/hooks/` stays where it is, because the installed hook keeps
 *     governing the repository between missions;
 *   - the second `stwin start` exits 0 and its ledger is a fresh one.
 * And the CONTROL: a ledger that is NOT settled still refuses with the exact
 * existing message (pinned too by the two attack tests on the front door).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import { Log } from "../src/log.js";
import { compileReportSnapshot } from "../src/report-snapshot.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function repo(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
    return r;
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  writeFileSync(join(dir, "f.txt"), "x\n");
  g("add", "-A"); g("commit", "-q", "-m", "init");
  // A temp HOME and a file credential store: nothing here may reach the real
  // keychain, the real ~/.stwin keys or the real ~/.morning.
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_REPO: dir, MORNING_HOME: join(home, ".morning"),
  });
  const cli = (...args) => spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env });
  const must = (what, ...args) => {
    const r = cli(...args);
    assert.equal(r.status, 0, `harness failure — ${what} exited ${r.status}\n${plain(r.stdout)}\n${plain(r.stderr)}`);
    return r;
  };
  // Ledgers read in THIS process use the temp HOME's key, never the real one.
  const ledger = (d) => new Log(d, { home });
  return { dir, home, env, g, cli, must, ledger };
}

/** The archives stwin made, wherever they are: under the git dir, or in the tree. */
function archivesOf(m, phase = "completed") {
  const gitDir = m.g("rev-parse", "--absolute-git-dir").stdout.trim();
  const root = join(gitDir, "stwin", "archives");
  let outside = [];
  try { outside = readdirSync(root).filter((n) => n.startsWith(`${phase}-`)).map((n) => join(root, n)); } catch { /* none */ }
  const inTree = readdirSync(m.dir).filter((n) => n.startsWith(`.stwin.${phase}-`)).map((n) => join(m.dir, n));
  return { root, outside, inTree };
}

/** What `git add -A` would put in the next commit, after it has run. */
function stagedAfterAddAll(m) {
  m.g("add", "-A");
  return m.g("diff", "--cached", "--name-only").stdout.split("\n").filter(Boolean);
}

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** init → hooks → start → one governed write → commit → complete. */
function firstMissionCompleted(m) {
  m.must("stwin init", "init", "--done-when", "test -f README.md");
  m.g("add", "-A"); m.g("commit", "-q", "-m", "contract");
  m.must("stwin hooks install", "hooks", "install");
  m.must("stwin start", "start", "write a readme");
  const p = m.must("stwin effect propose", "effect", "propose",
    JSON.stringify({ kind: "file.write", target: { path: "README.md" }, idempotencyKey: "readme-1" }));
  const { id, capability } = JSON.parse(plain(p.stdout).trim().split("\n").pop());
  writeFileSync(join(m.dir, "README.md"), "# hello\n");
  m.must("stwin effect resolve", "effect", "resolve", id, "--capability", capability);
  m.g("add", "README.md"); m.g("commit", "-q", "-m", "readme");
  m.must("stwin complete", "complete");
  const report = m.must("stwin report", "report");
  assert.match(plain(report.stdout), /COMPLETE · VERIFIED/, "harness failure — the first mission did not complete verified");
}

describe("a finished mission makes room for the next", () => {
  test("after COMPLETED, `stwin start` begins another and the first stays readable", () => {
    const m = repo("stwin-next-mission-");
    firstMissionCompleted(m);
    assert.ok(existsSync(join(m.dir, ".stwin", "hooks", "pre-tool.mjs")), "harness failure — hooks were not installed");

    // The next mission needs its own done-when: the first one is true now, and
    // a contract that is already true is refused for its own reason.
    m.must("stwin init --force", "init", "--force", "--done-when", "test -f CHANGELOG.md");
    m.g("add", "-A"); m.g("commit", "-q", "-m", "second contract");

    const second = m.cli("start", "second");
    assert.equal(second.status, 0,
      `a second mission after a COMPLETED one was refused (exit ${second.status}):\n${plain(second.stderr)}`);

    // The hook scripts were not moved with the ledger.
    assert.ok(existsSync(join(m.dir, ".stwin", "hooks", "pre-tool.mjs")),
      "starting the next mission removed the installed hook");

    // The current ledger is the NEW mission, and only it.
    const now = m.ledger(join(m.dir, ".stwin")).read();
    const created = now.filter((e) => e.type === "MissionCreated");
    assert.equal(created.length, 1, "the new ledger does not hold exactly one mission");
    assert.equal(created[0].payload.goal, "second");
    assert.match(plain(m.cli("status").stdout), /EXECUTING/);

    // The first mission's ledger is archived, not deleted — and not in the tree.
    const { outside, inTree } = archivesOf(m);
    assert.deepEqual(inTree, [], "the archive was left in the working tree, where `git add -A` sweeps it");
    assert.equal(outside.length, 1, `expected one archived ledger under the git dir, found: ${outside.join(", ") || "none"}`);
    const arch = outside[0];
    assert.ok(existsSync(join(arch, "events.jsonl")) && existsSync(join(arch, "head.json")),
      "the archive does not hold the ledger and its head");
    assert.match(plain(second.stdout), new RegExp(`archived, not deleted: ${escapeRe(arch)}`),
      "start did not name where the previous ledger went");
    assert.deepEqual(stagedAfterAddAll(m).filter((f) => f.includes("events.jsonl") || f.includes("head.json")), [],
      "`git add -A` staged a previous mission's ledger into the next mission's diff");
    const old = m.ledger(arch).read();
    const snap = compileReportSnapshot(old, { repo: m.dir });
    assert.equal(snap.phase, "COMPLETED", "the archived ledger no longer folds to COMPLETED");
    assert.equal(snap.verified, true,
      "the archived ledger no longer reports COMPLETE · VERIFIED");
    assert.equal(old.filter((e) => e.type === "MissionCreated")[0].payload.goal, "write a readme");
    assert.equal(m.ledger(arch).verifyChain().ok, true, "the archived ledger no longer proves its own chain");
  });

  test("a next start refused at its planning guard puts the finished ledger back", () => {
    const m = repo("stwin-next-mission-refused-");
    firstMissionCompleted(m);
    m.must("stwin init --force", "init", "--force", "--done-when", "test -f CHANGELOG.md");
    m.g("add", "-A"); m.g("commit", "-q", "-m", "second contract");

    const bad = m.cli("start", "second", "--budget-usd", "abc");
    assert.notEqual(bad.status, 0, "harness failure — the malformed budget was supposed to refuse");
    assert.match(plain(bad.stderr), /cannot be planned/, "harness failure — this is not the planning path");

    assert.deepEqual(readdirSync(m.dir).filter((n) => n.startsWith(".stwin.")), [],
      "a refused start left an archive behind");
    assert.deepEqual(archivesOf(m).outside, [], "a refused start left an archive under the git dir");
    const kept = m.ledger(join(m.dir, ".stwin")).read();
    assert.deepEqual(kept.filter((e) => e.type === "MissionCreated").map((e) => e.payload.goal), ["write a readme"],
      "a refused start did not put the finished ledger back as it was");
    assert.equal(m.ledger(join(m.dir, ".stwin")).verifyChain().ok, true, "the restored ledger no longer proves its chain");
    assert.match(plain(m.must("stwin report", "report").stdout), /COMPLETE · VERIFIED/);
    assert.ok(existsSync(join(m.dir, ".stwin", "hooks", "pre-tool.mjs")), "a refused start removed the hook");

    // …and the retry, spelled correctly, works.
    assert.equal(m.cli("start", "second").status, 0, "the corrected retry was refused");
  });

  test("when the git dir will not take the archive, the in-tree fallback ignores itself", () => {
    const m = repo("stwin-next-mission-fallback-");
    firstMissionCompleted(m);
    m.must("stwin init --force", "init", "--force", "--done-when", "test -f CHANGELOG.md");
    m.g("add", "-A"); m.g("commit", "-q", "-m", "second contract");
    // A FILE where the archive root's parent directory would go: mkdir fails,
    // so the archive has to fall back into the working tree.
    const gitDir = m.g("rev-parse", "--absolute-git-dir").stdout.trim();
    writeFileSync(join(gitDir, "stwin"), "not a directory\n");

    const second = m.cli("start", "second");
    assert.equal(second.status, 0, `the fallback refused the next mission:\n${plain(second.stderr)}`);
    const { inTree } = archivesOf(m);
    assert.equal(inTree.length, 1, `expected one in-tree archive, found: ${readdirSync(m.dir).join(", ")}`);
    assert.ok(existsSync(join(inTree[0], "events.jsonl")), "the in-tree archive does not hold the ledger");
    assert.match(readFileSync(join(inTree[0], ".gitignore"), "utf8"), /^\*$/m, "the in-tree archive does not ignore itself");
    assert.deepEqual(stagedAfterAddAll(m).filter((f) => f.startsWith(".stwin.")), [],
      "`git add -A` staged the in-tree archive");
  });

  test("CONTROL: a mission still EXECUTING keeps refusing, with the exact message", () => {
    const m = repo("stwin-next-mission-live-");
    m.must("stwin init", "init", "--done-when", "test -f README.md");
    m.g("add", "-A"); m.g("commit", "-q", "-m", "contract");
    m.must("stwin start", "start", "write a readme");
    const again = m.cli("start", "second");
    assert.notEqual(again.status, 0, "a second mission was started over a live one");
    assert.match(plain(again.stderr), /a mission already exists here — `stwin status` or delete \.stwin/);
    assert.deepEqual(readdirSync(m.dir).filter((n) => n.startsWith(".stwin.")), [],
      "a refused start archived a live ledger");
    assert.deepEqual(archivesOf(m).outside, [], "a refused start archived a live ledger under the git dir");
    assert.match(plain(m.cli("status").stdout), /EXECUTING/);
  });
});
