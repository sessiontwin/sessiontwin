/**
 * A DRAFT PR IS OPENED ONLY WHEN THE USER ASKED — AND ONLY AFTER A PASS.
 *
 * lib/draft-pr.js pushes a branch and calls `gh pr create --draft` with the
 * receipt as the body. Those are the two things a verified run otherwise never
 * does, so this file holds every door shut by default:
 *
 *   D1  not asked (absent, false, "yes", 1): no git call and no gh call at all.
 *   D2  asked, but no remote / gh absent / gh not authenticated / detached
 *       HEAD / no commit / not a PASS: refused with the reason, and nothing is
 *       pushed — the remote and auth checks run before the push.
 *   D3  asked, after a PASS: one push of exactly the receipt's head commit to
 *       a NEW branch `morning/<mission>`, never the branch the user is on, then
 *       `gh pr create --draft` with the receipt's markdown as the body file.
 *   D4  end to end through `runMission`, against a throwaway bare repository
 *       as the remote and a fake `gh` first on PATH that records its argv:
 *       with the flag absent the bare remote holds no ref and gh was never
 *       run; with `draftPr: true` the branch lands at HEAD and the PR body is
 *       the receipt. No real gh and no real remote are reached — the fake gh
 *       refuses to run unless its log path is set, and the remote is a path
 *       under the test's own temp directory.
 *   D5  the CLI names the flag and passes it only from `--draft-pr`.
 *
 * RED WITHOUT THE CHANGE: lib/draft-pr.js does not exist on the base branch,
 * so this file fails at import. With it present and the run.js hook removed,
 * D4's "draftPr: true" cases fail (nothing pushed, `out.draft_pr` undefined).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { openDraftPr, missionBranch, draftPrTitle } from "../lib/draft-pr.js";
import { runMission } from "../lib/run.js";
import { hermeticGit } from "./helpers/hermetic-git.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "demo", "fixture");
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

const HEAD = "b".repeat(40);
const BASE = "a".repeat(40);
const passReceipt = (over = {}) => ({
  mission: { local_id: "mi_ABC123", goal: "fix divide()", cloud_id: null },
  verdict: { word: "PASS", label: "PASS (participant-executed)", mission_status: "completed" },
  commits: { base: BASE, head: HEAD },
  ...over,
});

/** Recording fakes. `answers` maps a joined argv prefix to a result. */
function fakes(answers = {}) {
  const calls = { git: [], gh: [] };
  const answer = (tool) => (args) => {
    calls[tool].push(args);
    const key = Object.keys(answers).filter((k) => k.startsWith(`${tool} `) && `${tool} ${args.join(" ")}`.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    return { status: 0, stdout: "", stderr: "", error: null, ...(key ? answers[key] : {}) };
  };
  return { calls, git: answer("git"), gh: answer("gh") };
}
const HAPPY = {
  "git remote": { stdout: "origin\n" },
  "git rev-parse --abbrev-ref HEAD": { stdout: "main\n" },
  "gh pr create": { stdout: "https://github.example/acme/app/pull/7\n" },
};
const pushes = (calls) => calls.git.filter((a) => a[0] === "push");

describe("D1 not asked: no git call, no gh call", () => {
  for (const optIn of [undefined, false, "yes", 1, "true"]) {
    it(`optIn ${JSON.stringify(optIn)}`, () => {
      const f = fakes(HAPPY);
      const r = openDraftPr({ repo: "/nowhere", optIn, receipt: passReceipt(), bodyFile: "/nowhere/receipt.md", git: f.git, gh: f.gh });
      assert.equal(r.attempted, false);
      assert.match(r.reason, /opt-in/);
      assert.deepEqual(f.calls, { git: [], gh: [] });
    });
  }
});

describe("D2 asked, and refused with the reason before anything leaves", () => {
  const ask = (answers, receipt = passReceipt()) => {
    const f = fakes({ ...HAPPY, ...answers });
    const r = openDraftPr({ repo: "/nowhere", optIn: true, receipt, bodyFile: "/nowhere/receipt.md", git: f.git, gh: f.gh });
    return { r, f };
  };

  it("no remote", () => {
    const { r, f } = ask({ "git remote": { stdout: "" } });
    assert.equal(r.ok, false);
    assert.equal(r.refused, true);
    assert.match(r.reason, /no git remote/);
    assert.deepEqual(pushes(f.calls), []);
    assert.deepEqual(f.calls.gh, [], "gh is not even asked about auth when there is nowhere to push");
  });

  it("several remotes and none is origin", () => {
    const { r, f } = ask({ "git remote": { stdout: "upstream\nfork\n" } });
    assert.match(r.reason, /several remotes/);
    assert.deepEqual(pushes(f.calls), []);
  });

  it("gh not authenticated", () => {
    const { r, f } = ask({ "gh auth status": { status: 1, stderr: "You are not logged into any GitHub hosts.\n" } });
    assert.equal(r.refused, true);
    assert.match(r.reason, /gh is not authenticated/);
    assert.match(r.reason, /gh auth login/);
    assert.deepEqual(pushes(f.calls), []);
    assert.equal(f.calls.gh.some((a) => a[0] === "pr"), false);
  });

  it("gh not installed", () => {
    const err = Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" });
    const { r, f } = ask({ "gh auth status": { status: null, error: err } });
    assert.match(r.reason, /not installed/);
    assert.deepEqual(pushes(f.calls), []);
  });

  it("a detached HEAD", () => {
    const { r, f } = ask({ "git rev-parse --abbrev-ref HEAD": { stdout: "HEAD\n" } });
    assert.match(r.reason, /detached/);
    assert.deepEqual(pushes(f.calls), []);
  });

  it("no commit on top of the base", () => {
    const { r, f } = ask({}, passReceipt({ commits: { base: BASE, head: BASE } }));
    assert.match(r.reason, /no commit on top of its base/);
    assert.deepEqual(f.calls, { git: [], gh: [] });
  });

  for (const v of [
    { word: "FAIL", label: "FAIL", mission_status: "failed" },
    { word: "PASS", label: "PASS", mission_status: "inconclusive" },
    { word: "INCONCLUSIVE", label: "INCONCLUSIVE", mission_status: "inconclusive" },
  ]) {
    it(`not a completed PASS (${v.label} / ${v.mission_status})`, () => {
      const { r, f } = ask({}, passReceipt({ verdict: v }));
      assert.match(r.reason, /only after a PASS/);
      assert.deepEqual(f.calls, { git: [], gh: [] });
    });
  }

  it("no receipt at all", () => {
    const { r, f } = ask({}, null);
    assert.match(r.reason, /no receipt/);
    assert.deepEqual(f.calls, { git: [], gh: [] });
  });
});

describe("D3 asked, after a PASS", () => {
  it("pushes exactly the receipt's head commit to a new mission branch, then opens a DRAFT with the receipt as body", () => {
    const f = fakes(HAPPY);
    const r = openDraftPr({ repo: "/nowhere", optIn: true, receipt: passReceipt(), bodyFile: "/nowhere/.stwin/receipt.md", git: f.git, gh: f.gh });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.url, "https://github.example/acme/app/pull/7");
    assert.deepEqual(pushes(f.calls), [["push", "origin", `${HEAD}:refs/heads/morning/mi_abc123`]]);
    assert.equal(pushes(f.calls)[0].includes("--force"), false);
    const pr = f.calls.gh.find((a) => a[0] === "pr");
    assert.deepEqual(pr, ["pr", "create", "--draft", "--head", "morning/mi_abc123", "--base", "main",
      "--title", "morning: fix divide()", "--body-file", "/nowhere/.stwin/receipt.md"]);
  });

  it("a failed push is reported and no PR is attempted", () => {
    const f = fakes({ ...HAPPY, "git push": { status: 1, stderr: "rejected\n" } });
    const r = openDraftPr({ repo: "/nowhere", optIn: true, receipt: passReceipt(), bodyFile: "/x.md", git: f.git, gh: f.gh });
    assert.equal(r.ok, false);
    assert.match(r.reason, /git push to origin failed: rejected/);
    assert.equal(f.calls.gh.some((a) => a[0] === "pr"), false);
  });

  it("branch and title are safe and bounded", () => {
    assert.equal(missionBranch({ mission: { local_id: "mi_A/B C..;" } }), "morning/mi_a-b-c");
    assert.equal(draftPrTitle({ mission: { goal: "x".repeat(200) } }).length, 72);
  });
});

describe("D4 end to end through runMission, against a fake remote and a fake gh", () => {
  let FAKE_BIN;
  const prevPath = process.env.PATH;
  const prevHome = process.env.HOME;
  const prevLog = process.env.FAKE_GH_LOG;
  const prevAuth = process.env.FAKE_GH_AUTH;
  let restoreGit = () => {};

  before(() => {
    // The machine's git identity and global config are not this suite's
    // subject, and the demo participant's commit would read them. Measured
    // (2026-10-21, with HOME moved below): no identity, so every arm reported
    // the run FAILED on `Author identity unknown`. hermetic-git.mjs says what
    // else it closes, and which part of that was not measured here.
    restoreGit = hermeticGit();
    process.env.HOME = scratch("morning-draftpr-home-");
    FAKE_BIN = scratch("morning-draftpr-bin-");
    // A gh that records and answers, and runs nothing real. It refuses outright
    // without FAKE_GH_LOG so a PATH mistake cannot fall through to anything.
    writeFileSync(join(FAKE_BIN, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const log = process.env.FAKE_GH_LOG;
if (!log) { process.stderr.write("fake gh: no FAKE_GH_LOG\\n"); process.exit(97); }
const args = process.argv.slice(2);
const entry = { args };
const i = args.indexOf("--body-file");
if (i >= 0) entry.body = fs.readFileSync(args[i + 1], "utf8");
fs.appendFileSync(log, JSON.stringify(entry) + "\\n");
if (args[0] === "auth") process.exit(process.env.FAKE_GH_AUTH === "fail" ? 1 : 0);
if (args[0] === "pr") { process.stdout.write("https://github.example/acme/app/pull/1\\n"); process.exit(0); }
process.exit(2);
`);
    chmodSync(join(FAKE_BIN, "gh"), 0o755);
    process.env.PATH = `${FAKE_BIN}:${prevPath}`;
  });
  after(() => {
    process.env.PATH = prevPath;
    process.env.HOME = prevHome;
    if (prevLog === undefined) delete process.env.FAKE_GH_LOG; else process.env.FAKE_GH_LOG = prevLog;
    if (prevAuth === undefined) delete process.env.FAKE_GH_AUTH; else process.env.FAKE_GH_AUTH = prevAuth;
    restoreGit();
  });

  /** The demo fixture committed on `main`, optionally with a bare repository as `origin`. */
  function machine({ remote = true } = {}) {
    const repo = scratch("morning-draftpr-repo-");
    cpSync(FIXTURE, repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main", ".");
    // Their repository has a committer identity of its own, as `morning demo`'s
    // scratch repo does (lib/paths.js demoRepo). The scripted participant
    // commits with whatever identity the repo resolves; without this the
    // commit leaned on the machine's — a global gitconfig, or one git derives
    // from the hostname — and the run FAILED on a CI runner that has neither.
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "broken divide()");
    let bare = null;
    if (remote) {
      bare = scratch("morning-draftpr-remote-");
      git(bare, "init", "-q", "--bare", ".");
      git(repo, "remote", "add", "origin", bare);
    }
    const log = join(scratch("morning-draftpr-log-"), "gh.jsonl");
    process.env.FAKE_GH_LOG = log;
    return { repo, bare, log };
  }
  const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
  const ghCalls = (log) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const mission = (repo, extra = {}) => runMission({ repo, goal: "fix divide() so zero division raises ValueError", demo: true, cloud: false, ...extra });

  it("HARNESS: the fake gh is the gh on PATH", () => {
    const log = join(scratch("morning-draftpr-probe-"), "gh.jsonl");
    execFileSync("gh", ["auth", "status"], { env: { ...process.env, FAKE_GH_LOG: log } });
    assert.deepEqual(ghCalls(log), [{ args: ["auth", "status"] }]);
  });

  it("flag absent: a PASS, a receipt — and no push, no gh call", async () => {
    process.env.FAKE_GH_AUTH = "ok";
    const m = machine();
    const out = await mission(m.repo);
    assert.equal(out.ok, true, `HARNESS: the run did not PASS (${out.phase})`);
    assert.ok(existsSync(join(m.repo, ".stwin", "receipt.md")), "the receipt is written either way");
    assert.equal(out.draft_pr, null);
    assert.equal(refs(m.bare), "", "nothing may be pushed when nobody asked");
    assert.deepEqual(ghCalls(m.log), [], "gh may not be run when nobody asked");
  });

  it("draftPr: true — the mission branch lands at HEAD and the PR body is the receipt", async () => {
    process.env.FAKE_GH_AUTH = "ok";
    const m = machine();
    const out = await mission(m.repo, { draftPr: true });
    assert.equal(out.ok, true, `HARNESS: the run did not PASS (${out.phase})`);
    assert.equal(out.draft_pr?.ok, true, JSON.stringify(out.draft_pr));
    const receipt = JSON.parse(readFileSync(join(m.repo, ".stwin", "receipt.json"), "utf8"));
    const branch = `morning/${receipt.mission.local_id.toLowerCase()}`;
    const head = git(m.repo, "rev-parse", "HEAD");
    assert.equal(refs(m.bare), `refs/heads/${branch} ${head}`, "exactly one branch, the mission's, at the graded HEAD");
    assert.equal(git(m.repo, "rev-parse", "--abbrev-ref", "HEAD"), "main", "their checkout is untouched");
    const calls = ghCalls(m.log);
    assert.deepEqual(calls.map((c) => c.args.slice(0, 2)), [["auth", "status"], ["pr", "create"]]);
    const pr = calls[1];
    assert.ok(pr.args.includes("--draft"));
    assert.equal(pr.args[pr.args.indexOf("--head") + 1], branch);
    assert.equal(pr.args[pr.args.indexOf("--base") + 1], "main");
    assert.equal(pr.body, readFileSync(join(m.repo, ".stwin", "receipt.md"), "utf8"), "the PR body is the receipt");
    assert.equal(out.draft_pr.url, "https://github.example/acme/app/pull/1");
  });

  it("draftPr: true with no remote — refused by name, gh never run", async () => {
    process.env.FAKE_GH_AUTH = "ok";
    const m = machine({ remote: false });
    const out = await mission(m.repo, { draftPr: true });
    assert.equal(out.ok, true, "a refused PR never changes the mission's outcome");
    assert.equal(out.draft_pr?.refused, true);
    assert.match(out.draft_pr.reason, /no git remote/);
    assert.deepEqual(ghCalls(m.log), []);
  });

  it("draftPr: true with gh not authenticated — refused, nothing pushed", async () => {
    process.env.FAKE_GH_AUTH = "fail";
    const m = machine();
    const out = await mission(m.repo, { draftPr: true });
    assert.equal(out.ok, true);
    assert.equal(out.draft_pr?.refused, true);
    assert.match(out.draft_pr.reason, /not authenticated/);
    assert.equal(refs(m.bare), "", "a refusal leaves no branch behind");
    assert.deepEqual(ghCalls(m.log).map((c) => c.args[0]), ["auth"]);
  });
});

describe("D5 the CLI", () => {
  it("names --draft-pr in help, and passes draftPr only from that flag", () => {
    const help = execFileSync(process.execPath, [MORNING_BIN, "help"], { encoding: "utf8" });
    assert.match(help, /--draft-pr/);
    assert.match(help, /morning receipt <mission>/);
    const src = readFileSync(MORNING_BIN, "utf8");
    assert.match(src, /const draftPr = argv\.includes\("--draft-pr"\);/);
    assert.match(src, /runMission\(\{[^}]*\bdraftPr\b[^}]*\}\)/);
  });
});

after(() => { for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } } });
