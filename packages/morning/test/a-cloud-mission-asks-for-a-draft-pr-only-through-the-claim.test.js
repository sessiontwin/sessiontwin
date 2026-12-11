/**
 * A CLOUD MISSION ASKS FOR A DRAFT PR ONLY THROUGH THE CLAIM — AND ONLY WITH `true`.
 *
 * `morning run --draft-pr` (lib/draft-pr.js, wave 2) pushes a new branch
 * `morning/<mission>` to the repository's remote after a PASS and runs
 * `gh pr create --draft` with the receipt as the body. A mission claimed from
 * the cloud could not ask for it: `watchOnce` hands `runMission` named fields
 * and `draftPr` was not one. The plane now stores the founder's tick on the
 * mission (`missions.draft_pr`) and the claim carries it as `draft_pr`; this
 * file holds the worker's half:
 *
 *   W1  `draftPrFromClaim` — only the boolean true is a yes. Absent (an older
 *       plane), false, "true", 1, {}: not asked.
 *   W2  watch.js passes it — `runMission` replaced by a recording fake
 *       (node's module mocks, in a child process), the claim served by the
 *       fake cloud behind a proxy that adds `draft_pr` to the claim answer.
 *       true → `draftPr: true`; false, absent, "true" → `draftPr: false`.
 *   W3  end to end, the real `watchOnce` → `runMission` → `afterVerdict` in a
 *       real worker process, with a throwaway BARE repository as `origin` and
 *       a fake `gh` first on PATH that records its argv and refuses to run
 *       without its log path. Claim says `draft_pr: true`: the mission branch
 *       lands at the graded HEAD and gh is asked for `pr create --draft`.
 *       Claim says false, or says nothing: the bare remote holds no ref and gh
 *       was never run — not even `gh auth status`.
 *
 * Nothing here reaches a real remote or a real gh: the remote is a path under
 * the test's temp directory, and the fake gh exits 97 without FAKE_GH_LOG.
 *
 * RED WITHOUT THE CHANGE: `draftPrFromClaim` is not exported, so W1 fails; W2's
 * true case records `draftPr: undefined`; W3's true case pushes nothing.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { draftPrFromClaim } from "../lib/watch.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, runWorker, mustHaveRun, cleanupTempDirs } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = join(HERE, "..");

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

/**
 * The fake cloud, with `draft_pr` added to every claim answer for a mission
 * named in `draftFor` — exactly the field `report/index.ts` now sends. A
 * mission not named gets an answer with NO `draft_pr` key: an older plane.
 */
async function proxiedCloud(cloud, draftFor) {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", async () => {
      const upstream = await fetch(`http://127.0.0.1:${cloud.port}${req.url}`, {
        method: req.method,
        headers: { "content-type": "application/json", authorization: String(req.headers.authorization || "") },
        body: raw || undefined,
      });
      let text = await upstream.text();
      let action = null;
      try { action = JSON.parse(raw || "{}").action; } catch { /* not ours */ }
      if (action === "claim" && upstream.status === 200) {
        const j = JSON.parse(text);
        if (j.mission_id && draftFor.has(j.mission_id)) j.draft_pr = draftFor.get(j.mission_id);
        text = JSON.stringify(j);
      }
      res.setHeader("Connection", "close");
      res.writeHead(upstream.status, { "Content-Type": "application/json" });
      res.end(text);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    apiBase: `http://127.0.0.1:${port}/api/functions`,
    token: cloud.token,
    close: () => new Promise((r) => server.close(r)),
  };
}

describe("W1 only the boolean true is a yes", () => {
  it("true asks", () => {
    assert.equal(draftPrFromClaim({ draft_pr: true }), true);
  });
  for (const [what, claimed] of [
    ["absent — an older plane", { mission_id: "m" }],
    ["false", { draft_pr: false }],
    ["the string true", { draft_pr: "true" }],
    ["1", { draft_pr: 1 }],
    ["an object", { draft_pr: {} }],
    ["null claim", null],
    ["undefined claim", undefined],
  ]) {
    it(`${what} does not`, () => {
      assert.equal(draftPrFromClaim(claimed), false);
    });
  }
});

describe("W2 watch.js hands runMission what the claim said (runMission faked)", () => {
  let cloud;
  let proxy;
  const draftFor = new Map();
  before(async () => {
    cloud = await startFakeCloud();
    proxy = await proxiedCloud(cloud, draftFor);
  });
  after(async () => {
    await proxy?.close();
    await cloud?.close();
  });

  /**
   * One watchOnce in a child process whose `lib/run.js` has a recording
   * runMission. Spawned asynchronously: the fake cloud answers from THIS
   * process's event loop, which a synchronous spawn would hold shut.
   */
  async function watchWithFakeRun(missionId) {
    const home = scratch("draftpr-w2-home-");
    const repo = scratch("draftpr-w2-repo-");
    git(repo, "init", "-q");
    const child = join(scratch("draftpr-w2-child-"), "child.mjs");
    const RUN = pathToFileURL(join(MORNING, "lib", "run.js")).href;
    writeFileSync(child, `
import { mock } from "node:test";
process.env.HOME = ${JSON.stringify(home)};
process.env.MORNING_CREDENTIAL_STORE = "file";
process.env.MORNING_ALLOW_OS_CLAIMS = "1";
process.env.NO_COLOR = "1";
const real = await import(${JSON.stringify(`${RUN}?real`)});
const calls = [];
mock.module(${JSON.stringify(RUN)}, {
  namedExports: {
    ...real,
    runMission: async (opts) => {
      calls.push({ has: Object.prototype.hasOwnProperty.call(opts, "draftPr"), draftPr: opts.draftPr, claimedMissionId: opts.claimedMissionId });
      return { ok: true, phase: "done" };
    },
  },
});
const { saveCloudConfig } = await import(${JSON.stringify(pathToFileURL(join(MORNING, "lib", "cloud.js")).href)});
saveCloudConfig({ workspace_id: "ws-draftpr", api_base: ${JSON.stringify(proxy.apiBase)}, token: ${JSON.stringify(proxy.token)} });
const { watchOnce } = await import(${JSON.stringify(pathToFileURL(join(MORNING, "lib", "watch.js")).href)});
const r = await watchOnce({ repo: ${JSON.stringify(repo)}, demo: true, cloud: true });
process.stdout.write("##" + JSON.stringify({ calls, ok: r.ok, phase: r.phase, error: r.error || null, mission_id: r.mission_id || null }) + "\\n");
`);
    const r = await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, ["--experimental-test-module-mocks", "--no-warnings", child], {
        env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => { stdout += d; });
      p.stderr.on("data", (d) => { stderr += d; });
      // Our own child, by pid, and only on a hang.
      const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } reject(new Error(`child hung\n${stdout}\n${stderr}`)); }, 120_000);
      p.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
    const line = (r.stdout || "").split("\n").find((l) => l.startsWith("##"));
    assert.ok(line, `HARNESS: the child printed no result (exit ${r.status})\n${r.stdout}\n${r.stderr}`);
    const out = JSON.parse(line.slice(2));
    assert.equal(out.mission_id, missionId, `HARNESS: the child claimed another mission: ${JSON.stringify(out)}`);
    assert.equal(out.calls.length, 1, `HARNESS: runMission was called ${out.calls.length} times: ${JSON.stringify(out)}`);
    return out.calls[0];
  }

  const CASES = [
    ["the claim says true", true, true],
    ["the claim says false", false, false],
    ["the claim says the string \"true\"", "true", false],
    ["the claim says nothing (an older plane)", undefined, false],
  ];
  for (const [what, sent, want] of CASES) {
    it(`${what} → runMission gets draftPr: ${want}`, async () => {
      const id = `m-w2-${String(sent)}`;
      cloud.addMission({ id, goal: "fix divide()", executor: "cli://script" });
      if (sent !== undefined) draftFor.set(id, sent);
      const call = await watchWithFakeRun(id);
      assert.equal(call.claimedMissionId, id);
      assert.equal(call.has, true, "watch.js does not name draftPr in its runMission call");
      assert.equal(call.draftPr, want);
      cloud.mission(id).status = "completed"; // out of the queue for the next case
    });
  }
});

describe("W3 end to end: the real worker, a bare remote, a fake gh", () => {
  let cloud;
  let proxy;
  let FAKE_BIN;
  const draftFor = new Map();

  before(async () => {
    cloud = await startFakeCloud();
    proxy = await proxiedCloud(cloud, draftFor);
    FAKE_BIN = scratch("draftpr-w3-bin-");
    writeFileSync(join(FAKE_BIN, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const log = process.env.FAKE_GH_LOG;
if (!log) { process.stderr.write("fake gh: no FAKE_GH_LOG\\n"); process.exit(97); }
const args = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ args }) + "\\n");
if (args[0] === "auth") process.exit(0);
if (args[0] === "pr") { process.stdout.write("https://github.example/acme/app/pull/3\\n"); process.exit(0); }
process.exit(2);
`);
    chmodSync(join(FAKE_BIN, "gh"), 0o755);
  });
  after(async () => {
    await proxy?.close();
    await cloud?.close();
  });

  function machineWithRemote(name) {
    const m = newFixtureMachine(name);
    const bare = scratch(`draftpr-w3-${name}-remote-`);
    git(bare, "init", "-q", "--bare", ".");
    git(m.repo, "remote", "add", "origin", bare);
    const log = join(scratch(`draftpr-w3-${name}-log-`), "gh.jsonl");
    return { ...m, bare, log };
  }
  const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");
  const ghCalls = (log) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const work = (m) => runWorker(m, proxy, {
    env: { PATH: `${FAKE_BIN}:${process.env.PATH}`, FAKE_GH_LOG: m.log },
  });

  it("HARNESS: the fake gh is the gh the worker's PATH finds", () => {
    const log = join(scratch("draftpr-w3-probe-"), "gh.jsonl");
    execFileSync("gh", ["auth", "status"], { env: { ...process.env, PATH: `${FAKE_BIN}:${process.env.PATH}`, FAKE_GH_LOG: log } });
    assert.deepEqual(ghCalls(log), [{ args: ["auth", "status"] }]);
  });

  it("the claim says true: after the PASS the mission branch is pushed at HEAD and a draft PR is asked for", async () => {
    const m = machineWithRemote("asked");
    cloud.addMission({ id: "m-w3-asked", goal: "fix divide()" });
    draftFor.set("m-w3-asked", true);
    const run = await work(m);
    mustHaveRun(run, assert);
    assert.equal(run.result?.ok, true, `HARNESS: the mission did not PASS: ${run.result?.error}\n${run.stderr.slice(-1500)}`);
    assert.equal(cloud.mission("m-w3-asked").status, "completed");
    const receipt = JSON.parse(readFileSync(join(m.repo, ".stwin", "receipt.json"), "utf8"));
    const branch = `morning/${receipt.mission.local_id.toLowerCase()}`;
    const head = git(m.repo, "rev-parse", "HEAD");
    assert.equal(refs(m.bare), `refs/heads/${branch} ${head}`, "exactly one branch, the mission's, at the graded HEAD");
    const calls = ghCalls(m.log);
    assert.deepEqual(calls.map((c) => c.args.slice(0, 2)), [["auth", "status"], ["pr", "create"]]);
    assert.ok(calls[1].args.includes("--draft"), "the PR was not opened as a draft");
    assert.equal(calls[1].args[calls[1].args.indexOf("--head") + 1], branch);
  });

  for (const [what, sent] of [["the claim says false", false], ["the claim says nothing", undefined]]) {
    it(`${what}: a PASS, and no push, no gh call at all`, async () => {
      const id = `m-w3-${String(sent)}`;
      const m = machineWithRemote(String(sent));
      cloud.addMission({ id, goal: "fix divide()" });
      if (sent !== undefined) draftFor.set(id, sent);
      const run = await work(m);
      mustHaveRun(run, assert);
      assert.equal(run.result?.ok, true, `HARNESS: the mission did not PASS: ${run.result?.error}\n${run.stderr.slice(-1500)}`);
      assert.ok(existsSync(join(m.repo, ".stwin", "receipt.json")), "HARNESS: no receipt — the PASS path was not reached");
      assert.equal(refs(m.bare), "", "nothing may be pushed when nobody asked");
      assert.deepEqual(ghCalls(m.log), [], "gh may not be run when nobody asked");
    });
  }
});

after(() => {
  cleanupTempDirs();
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});
