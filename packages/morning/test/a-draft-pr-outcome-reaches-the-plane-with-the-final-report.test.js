/**
 * A DRAFT PR OUTCOME REACHES THE PLANE WITH THE MISSION'S FINAL REPORT.
 *
 * Wave 3 made the opt-in travel from Employee Chat to this worker
 * (`draft_pr` on the claim). What the worker then did — opened the draft PR,
 * or refused by name — stayed here: a line on stderr and a field on
 * `runMission`'s return. Their mission page could not say whether the pull
 * request the user asked for exists. This file holds the worker's half of carrying
 * it back:
 *
 *   D1  `draftPrOutcomeForPlane` — every path of `openDraftPr` (fake git, fake
 *       gh) maps to the closed shape the plane stores: {opened, url} or
 *       {opened, reason}; a URL that is not an exact https github.com PR
 *       address travels as null; not asked travels as nothing.
 *   D2  `draftPrOutcomeStep` carries only that shape — not gh's stderr, not a
 *       remote URL, not a branch name.
 *   D3  end to end: the real worker (watchOnce → runMission → afterVerdict →
 *       syncToCloud), a throwaway bare remote, a fake gh first on PATH. The
 *       outcome step goes out on the `steps` path, with the claim token,
 *       BEFORE the close — for an opened PR, no remote, gh not signed in, a
 *       failed push, and `gh pr create` failing with the branch left behind.
 *       Not asked: no outcome step at all.
 *   D4  a close that fails is retried (flushPendingCloud), and the retry still
 *       carries this mission's outcome.
 *
 * Nothing reaches a real remote or a real gh: remotes are paths under the
 * test's temp directory and the fake gh exits 97 without FAKE_GH_LOG.
 *
 * RED WITHOUT THE CHANGE: `draftPrOutcomeForPlane` / `draftPrOutcomeStep` are
 * not exported (D1, D2 fail on import of a missing name), and no step with
 * `stwin_type: "DraftPrOutcome"` is ever posted (every D3 asked case and D4
 * fail on "no outcome step").
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as draftPr from "../lib/draft-pr.js";
import * as run from "../lib/run.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, runWorker, mustHaveRun, cleanupTempDirs } from "./helpers/overnight.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
}

const PR_URL = "https://github.com/acme/app/pull/42";
const REASONS = [
  "not_passed", "no_receipt", "nothing_to_propose", "git_failed", "no_remote", "ambiguous_remote",
  "gh_missing", "gh_failed", "gh_not_authenticated", "detached_head", "on_mission_branch",
  "push_failed", "pr_create_failed", "error",
];

function need(name, mod, where) {
  assert.equal(typeof mod[name], "function", `${where} does not export ${name}`);
  return mod[name];
}

/* ── D1 / D2: the shape, from every path of openDraftPr ──────────────────── */

const HEAD = "b".repeat(40);
const BASE = "a".repeat(40);
const passReceipt = (over = {}) => ({
  mission: { local_id: "mi_ABC123", goal: "fix divide()", cloud_id: null },
  verdict: { word: "PASS", label: "PASS (participant-executed)", mission_status: "completed" },
  commits: { base: BASE, head: HEAD },
  ...over,
});
function fakes(answers = {}) {
  const answer = (tool) => (args) => {
    const key = Object.keys(answers).filter((k) => k.startsWith(`${tool} `) && `${tool} ${args.join(" ")}`.startsWith(k))
      .sort((a, b) => b.length - a.length)[0];
    return { status: 0, stdout: "", stderr: "", error: null, ...(key ? answers[key] : {}) };
  };
  return { git: answer("git"), gh: answer("gh") };
}
const HAPPY = {
  "git remote": { stdout: "origin\n" },
  "git rev-parse --abbrev-ref HEAD": { stdout: "main\n" },
  "gh pr create": { stdout: `${PR_URL}\n` },
};
const SECRET_REMOTE = "https://x-access-token:ghs_SECRETSECRETSECRET@github.com/acme/app.git";
const open = (answers, over = {}) => draftPr.openDraftPr({
  repo: "/nonexistent", optIn: true, receipt: passReceipt(), bodyFile: "/tmp/receipt.md", ...fakes(answers), ...over,
});

describe("D1 every outcome of openDraftPr maps to the closed shape the plane stores", () => {
  const CASES = [
    ["opened, github.com URL", () => open(HAPPY), { opened: true, url: PR_URL }],
    ["opened, a GitHub Enterprise URL — opened, address not vouched for", () => open({ ...HAPPY, "gh pr create": { stdout: "https://github.example/acme/app/pull/7\n" } }), { opened: true, url: null }],
    ["opened, gh printed no URL", () => open({ ...HAPPY, "gh pr create": { stdout: "done\n" } }), { opened: true, url: null }],
    ["no remote", () => open({ ...HAPPY, "git remote": { stdout: "" } }), { opened: false, reason: "no_remote" }],
    ["several remotes, none origin", () => open({ ...HAPPY, "git remote": { stdout: "a\nb\n" } }), { opened: false, reason: "ambiguous_remote" }],
    ["git cannot list remotes", () => open({ ...HAPPY, "git remote": { status: 128, stderr: "fatal" } }), { opened: false, reason: "git_failed" }],
    ["gh not installed", () => open({ ...HAPPY, "gh auth": { error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) } }), { opened: false, reason: "gh_missing" }],
    ["gh cannot be run", () => open({ ...HAPPY, "gh auth": { error: Object.assign(new Error("EACCES"), { code: "EACCES" }) } }), { opened: false, reason: "gh_failed" }],
    ["gh not authenticated", () => open({ ...HAPPY, "gh auth status": { status: 1, stderr: "You are not logged into any GitHub hosts" } }), { opened: false, reason: "gh_not_authenticated" }],
    ["detached HEAD", () => open({ ...HAPPY, "git rev-parse --abbrev-ref HEAD": { stdout: "HEAD\n" } }), { opened: false, reason: "detached_head" }],
    ["already on the mission branch", () => open({ ...HAPPY, "git rev-parse --abbrev-ref HEAD": { stdout: "morning/mi_abc123\n" } }), { opened: false, reason: "on_mission_branch" }],
    ["push failed", () => open({ ...HAPPY, "git push": { status: 1, stderr: `fatal: unable to access '${SECRET_REMOTE}'` } }), { opened: false, reason: "push_failed" }],
    ["gh pr create failed, branch left on the remote", () => open({ ...HAPPY, "gh pr create": { status: 1, stderr: "GraphQL: no permission" } }), { opened: false, reason: "pr_create_failed" }],
    ["the mission did not PASS", () => open(HAPPY, { receipt: passReceipt({ verdict: { word: "FAIL", label: "FAIL", mission_status: "failed" } }) }), { opened: false, reason: "not_passed" }],
    ["no receipt", () => open(HAPPY, { receipt: null }), { opened: false, reason: "no_receipt" }],
    ["no new commit", () => open(HAPPY, { receipt: passReceipt({ commits: { base: HEAD, head: HEAD } }) }), { opened: false, reason: "nothing_to_propose" }],
  ];
  for (const [what, make, want] of CASES) {
    it(what, () => {
      const forPlane = need("draftPrOutcomeForPlane", draftPr, "lib/draft-pr.js");
      assert.deepEqual(forPlane(make()), want);
    });
  }

  it("the gh pr create failure really did leave the branch pushed — the reason word is not a guess", () => {
    const d = open({ ...HAPPY, "gh pr create": { status: 1, stderr: "x" } });
    assert.equal(d.pushed, true);
    assert.equal(d.code, "pr_create_failed");
  });

  it("not asked, and nothing attempted, travel as nothing", () => {
    const forPlane = need("draftPrOutcomeForPlane", draftPr, "lib/draft-pr.js");
    assert.equal(forPlane(draftPr.openDraftPr({ optIn: false })), null);
    for (const d of [null, undefined, {}, { attempted: false }, "opened"]) assert.equal(forPlane(d), null, JSON.stringify(d));
  });

  it("a thrown attempt, or a code nobody named, is the word error — never a new word", () => {
    const forPlane = need("draftPrOutcomeForPlane", draftPr, "lib/draft-pr.js");
    assert.deepEqual(forPlane({ attempted: true, ok: false, code: "error", reason: "draft PR failed: boom" }), { opened: false, reason: "error" });
    assert.deepEqual(forPlane({ attempted: true, ok: false, code: "network_down" }), { opened: false, reason: "error" });
    assert.deepEqual(forPlane({ attempted: true, ok: false }), { opened: false, reason: "error" });
  });

  it("the vocabulary is the plane's, word for word", () => {
    assert.deepEqual([...draftPr.DRAFT_PR_OUTCOME_REASONS].sort(), [...REASONS].sort());
  });

  it("the URL pattern takes exactly a github.com PR address", () => {
    const re = draftPr.GITHUB_PR_URL;
    assert.ok(re instanceof RegExp, "lib/draft-pr.js does not export GITHUB_PR_URL");
    assert.ok(re.test(PR_URL));
    for (const bad of [
      "http://github.com/acme/app/pull/1", "https://github.com.evil.example/acme/app/pull/1",
      "https://github.com/acme/app/issues/1", "https://github.com/acme/app/pull/1?x=1",
      "https://github.com/acme/app/pull/1/", `${PR_URL}\n`, "javascript:alert(1)",
    ]) assert.equal(re.test(bad), false, bad);
  });
});

describe("D2 the step carries the shape and nothing else", () => {
  it("a refusal's step names the word — not gh's stderr, not the remote, not the branch", () => {
    const stepOf = need("draftPrOutcomeStep", run, "lib/run.js");
    const d = open({ ...HAPPY, "git push": { status: 1, stderr: `fatal: unable to access '${SECRET_REMOTE}'` } });
    assert.match(d.reason, /SECRETSECRET/, "HARNESS: the refusal sentence does carry the remote");
    const step = stepOf(draftPr.draftPrOutcomeForPlane(d));
    assert.deepEqual(step.payload, { stwin_type: "DraftPrOutcome", draft_pr_outcome: { opened: false, reason: "push_failed" } });
    assert.equal(step.kind, "note");
    assert.doesNotMatch(JSON.stringify(step), /SECRET|x-access-token|morning\/mi_/);
  });

  it("an opened PR's step carries the address", () => {
    const stepOf = need("draftPrOutcomeStep", run, "lib/run.js");
    const step = stepOf({ opened: true, url: PR_URL });
    assert.deepEqual(step.payload, { stwin_type: "DraftPrOutcome", draft_pr_outcome: { opened: true, url: PR_URL } });
    assert.equal(step.title, "Draft pull request opened");
  });
});

/* ── D3 / D4: the real worker ────────────────────────────────────────────── */

/**
 * The fake cloud behind a recording proxy that plays the plane's two new
 * parts: the claim carries `draft_pr` for a mission named in `draftFor`, and
 * a steps batch holding the marked outcome step is answered
 * `draft_pr_outcome_recorded: true`, as report/index.ts answers it. `failOnce`
 * names actions ("close", "outcome") to answer 503 the first time they are
 * seen for a mission. Every request body is recorded in order.
 */
async function recordingCloud(cloud, draftFor, failOnce) {
  const seen = [];
  const failed = new Set();
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", async () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* not ours */ }
      const hasOutcome = body.action === "steps" && Array.isArray(body.steps)
        && body.steps.some((s) => s?.payload?.stwin_type === "DraftPrOutcome");
      seen.push({ action: body.action, mission_id: body.mission_id || null, hasOutcome, body });
      const key = `${hasOutcome ? "outcome" : body.action}:${body.mission_id}`;
      const kind = hasOutcome ? "outcome" : body.action;
      if (failOnce.get(body.mission_id)?.includes(kind) && !failed.has(key)) {
        failed.add(key);
        res.setHeader("Connection", "close");
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "the plane is restarting — retry" }));
        return;
      }
      const upstream = await fetch(`http://127.0.0.1:${cloud.port}${req.url}`, {
        method: req.method,
        headers: { "content-type": "application/json", authorization: String(req.headers.authorization || "") },
        body: raw || undefined,
      });
      let text = await upstream.text();
      if (upstream.status === 200) {
        const j = JSON.parse(text);
        if (body.action === "claim" && j.mission_id && draftFor.has(j.mission_id)) j.draft_pr = draftFor.get(j.mission_id);
        if (hasOutcome) j.draft_pr_outcome_recorded = true;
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
    seen,
    close: () => new Promise((r) => server.close(r)),
  };
}

describe("D3 end to end: the outcome rides the steps path before the close", () => {
  let cloud;
  let proxy;
  let FAKE_BIN;
  const draftFor = new Map();
  const failOnce = new Map();

  before(async () => {
    cloud = await startFakeCloud();
    proxy = await recordingCloud(cloud, draftFor, failOnce);
    FAKE_BIN = scratch("prout-bin-");
    /* FAKE_GH_MODE: ok (prints a github.com PR URL), unauth (auth fails),
     * prfail (auth ok, pr create fails). Refuses to run without its log. */
    writeFileSync(join(FAKE_BIN, "gh"), `#!${process.execPath}
const fs = require("node:fs");
const log = process.env.FAKE_GH_LOG;
if (!log) { process.stderr.write("fake gh: no FAKE_GH_LOG\\n"); process.exit(97); }
const mode = process.env.FAKE_GH_MODE || "ok";
const args = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ args }) + "\\n");
if (args[0] === "auth") { if (mode === "unauth") { process.stderr.write("You are not logged into any GitHub hosts\\n"); process.exit(1); } process.exit(0); }
if (args[0] === "pr") {
  if (mode === "prfail") { process.stderr.write("GraphQL: Resource not accessible\\n"); process.exit(1); }
  process.stdout.write(${JSON.stringify(`${PR_URL}\n`)}); process.exit(0);
}
process.exit(2);
`);
    chmodSync(join(FAKE_BIN, "gh"), 0o755);
  });
  after(async () => {
    await proxy?.close();
    await cloud?.close();
  });

  function machine(name, remote) {
    const m = newFixtureMachine(name);
    let bare = null;
    if (remote === "bare") {
      bare = scratch(`prout-${name}-remote-`);
      git(bare, "init", "-q", "--bare", ".");
      git(m.repo, "remote", "add", "origin", bare);
    } else if (remote === "missing") {
      git(m.repo, "remote", "add", "origin", join(scratch(`prout-${name}-gone-`), "no-such-remote.git"));
    }
    const log = join(scratch(`prout-${name}-log-`), "gh.jsonl");
    return { ...m, bare, log };
  }
  const work = (m, ghMode = "ok") => runWorker(m, proxy, {
    env: { PATH: `${FAKE_BIN}:${process.env.PATH}`, FAKE_GH_LOG: m.log, FAKE_GH_MODE: ghMode },
  });
  const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname)");

  /** The mission's requests, in order, and the outcome step it sent. */
  function wire(id) {
    const mine = proxy.seen.filter((s) => s.mission_id === id);
    const outcomeAt = mine.findIndex((s) => s.hasOutcome);
    const closeAt = mine.findIndex((s) => s.action === "close");
    const req = outcomeAt >= 0 ? mine[outcomeAt].body : null;
    const step = req ? req.steps.find((s) => s?.payload?.stwin_type === "DraftPrOutcome") : null;
    return { mine, outcomeAt, closeAt, req, step, outcomes: mine.filter((s) => s.hasOutcome).length };
  }

  async function asked(id, remote, ghMode, want, extra = () => {}) {
    const m = machine(id, remote);
    cloud.addMission({ id, goal: "fix divide()" });
    draftFor.set(id, true);
    const r = await work(m, ghMode);
    mustHaveRun(r, assert);
    assert.equal(r.result?.ok, true, `HARNESS: the mission did not PASS: ${r.result?.error}\n${r.stderr.slice(-1500)}`);
    const w = wire(id);
    assert.ok(w.step, `no outcome step was posted for ${id}: ${JSON.stringify(w.mine.map((s) => s.action))}\n${r.stderr.slice(-1500)}`);
    assert.deepEqual(w.step.payload.draft_pr_outcome, want);
    assert.ok(w.closeAt > w.outcomeAt, `the outcome must go before the close (outcome #${w.outcomeAt}, close #${w.closeAt})`);
    assert.equal(typeof w.req.claim_token, "string", "the outcome step must carry the claim token");
    assert.ok(w.req.claim_token.length > 0);
    assert.equal(w.outcomes, 1, "posted exactly once");
    assert.equal(cloud.mission(id).status, "completed", "the close still landed");
    assert.match(r.stdout + r.stderr, /draft PR outcome ← recorded on the mission/);
    extra(m, r);
  }

  it("opened: {opened: true, url} — the address gh printed", async () => {
    await asked("m-prout-opened", "bare", "ok", { opened: true, url: PR_URL }, (m) => {
      assert.match(refs(m.bare), /^refs\/heads\/morning\//, "HARNESS: the branch was not pushed");
    });
  });

  it("no remote: {opened: false, reason: no_remote} — and gh was never run", async () => {
    await asked("m-prout-noremote", "none", "ok", { opened: false, reason: "no_remote" }, (m) => {
      assert.equal(existsSync(m.log), false, "gh may not be run when there is nowhere to push");
    });
  });

  it("gh not signed in: {opened: false, reason: gh_not_authenticated}", async () => {
    await asked("m-prout-unauth", "bare", "unauth", { opened: false, reason: "gh_not_authenticated" }, (m) => {
      assert.equal(refs(m.bare), "", "nothing pushed before gh is known to be signed in");
    });
  });

  it("the push failed: {opened: false, reason: push_failed}", async () => {
    await asked("m-prout-pushfail", "missing", "ok", { opened: false, reason: "push_failed" });
  });

  it("gh pr create failed: {opened: false, reason: pr_create_failed} — and the branch is on the remote", async () => {
    await asked("m-prout-prfail", "bare", "prfail", { opened: false, reason: "pr_create_failed" }, (m) => {
      assert.match(refs(m.bare), /^refs\/heads\/morning\//, "the reason says the branch was left on the remote");
    });
  });

  it("not asked: a PASS, a close, and no outcome step at all", async () => {
    const id = "m-prout-unasked";
    const m = machine(id, "bare");
    cloud.addMission({ id, goal: "fix divide()" });
    const r = await work(m);
    mustHaveRun(r, assert);
    assert.equal(r.result?.ok, true, `HARNESS: the mission did not PASS: ${r.result?.error}`);
    const w = wire(id);
    assert.ok(w.closeAt >= 0, "HARNESS: the mission never closed");
    assert.equal(w.outcomes, 0, "an outcome was reported for a mission that did not ask");
    assert.equal(existsSync(m.log), false, "gh may not be run when nobody asked");
  });

  it("D4 a failed close is retried, and the retry carries this mission's outcome", async () => {
    const id = "m-prout-retry";
    const m = machine(id, "none");
    cloud.addMission({ id, goal: "fix divide()" });
    draftFor.set(id, true);
    failOnce.set(id, ["outcome", "close"]);
    /* The retry may come from the same watch (its closing flush) or from the
     * next one; either is `flushPendingCloud` → `syncToCloud` again, in a
     * state where the first attempt's outcome and close both failed. */
    const first = await work(m);
    mustHaveRun(first, assert);
    assert.match(first.stderr, /cloud close failed: the plane is restarting/, `HARNESS: the first close was not refused\n${first.stderr.slice(-800)}`);
    if (cloud.mission(id).status !== "completed") {
      const second = await work(m);
      mustHaveRun(second, assert);
    }
    assert.equal(cloud.mission(id).status, "completed", "the retry did not close the mission");
    assert.equal(wire(id).mine.filter((s) => s.action === "close").length, 2, "HARNESS: expected one refused close and one retry");
    const w = wire(id);
    assert.equal(w.outcomes, 2, "the retry did not carry the outcome again");
    const retried = w.mine.filter((s) => s.hasOutcome)[1].body.steps.find((s) => s?.payload?.stwin_type === "DraftPrOutcome");
    assert.deepEqual(retried.payload.draft_pr_outcome, { opened: false, reason: "no_remote" });
    const lastOutcome = w.mine.lastIndexOf(w.mine.filter((s) => s.hasOutcome)[1]);
    const lastClose = w.mine.map((s) => s.action).lastIndexOf("close");
    assert.ok(lastClose > lastOutcome, "on the retry too, the outcome goes before the close");
  });
});

after(() => {
  cleanupTempDirs();
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});
