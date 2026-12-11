/**
 * THE GAP, MEASURED: docs/ACCEPTANCE-23.md row 15 — `self_critique_path` and
 * `self_critique_digest` were carried by 0 of 43 rows, because
 * `lib/cloud.js`'s `selfCritiqueEvidence` has always been a reader only.
 * `lib/self-critique.js`'s `writeSelfCritique` is the first writer, and it is
 * deterministic on purpose: NOW.md says the Verdict, the status words, and
 * every ledger fact are never a model's, and this plane pays for no model —
 * so the first document describing a mission's own work cannot be a model's
 * opinion of it. Every line below traces to the contract, the ledger, or a
 * `git diff --name-only`, never to a judgment.
 *
 * FIVE THINGS THIS FILE PROVES:
 *   1. Given a realistic ledger + contract, the document has all four
 *      sections and the exact header naming that no model was consulted.
 *   2. An outcome the participant never ran (as a `test.run`/`build.run`
 *      effect) appears under "Not checked"; one it did run does not.
 *   3. With no measurable cost window, the Cost section reads "not measured"
 *      — never a fabricated `0`.
 *   4. The wire: `syncToCloud` → `verifyEvidence` → `cloudVerify` carries
 *      `self_critique_path` and a `self_critique_digest` matching the bytes
 *      actually on disk. (Reuses the fake-cloud harness shape from
 *      `test/the-measured-38-event-ledger-lands-on-the-wire.test.js`.)
 *   5. Honest display: no digit immediately followed by `%`, and none of the
 *      words excellent/good/great/poor/healthy/confident anywhere in the
 *      document.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log } from "stwin";
import { readLocalEvents } from "../lib/ledger.js";
import { writeSelfCritique } from "../lib/self-critique.js";

const dirs = [];

function gitRepoWithOneMissionCommit() {
  const repo = mkdtempSync(join(tmpdir(), "morning-self-critique-repo-"));
  dirs.push(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  execFileSync("git", ["config", "user.name", "Self Critique Test"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "before\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repo });
  const baseRev = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

  writeFileSync(join(repo, "src.js"), "changed\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "mission commit"], { cwd: repo });

  return { repo, baseRev };
}

const CONTRACT = {
  version: 1,
  outcomes: [
    { id: "tests-pass", run: "npm test" },
    { id: "build-ok", run: "npm run build" },
  ],
  invariants: [
    { id: "protected-paths", assert: "no_changes_under", paths: ["node_modules/"] },
  ],
  maxRepairs: 3,
};

/** A realistic ledger: MissionCreated, a run test.run actually executed, a
 * shell.run queued for a human and a separate one denied, a repair, and one
 * BudgetConsumed event — everything `writeSelfCritique` reads. */
function realisticLedger(repo, baseRev) {
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "m-critique",
    goal: "make the failing test pass",
    contract: CONTRACT,
    policy: {},
    budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
    baseRev,
  });
  log.append("EffectProposed", {
    id: "e_test", kind: "test.run", target: { command: "npm test" },
    idempotencyKey: "k-test", reversibility: "PURE",
  });
  log.append("EffectResolved", { id: "e_test", outcome: "SETTLED", evidence: { ok: true } });
  log.append("EffectProposed", {
    id: "e_commit", kind: "vcs.commit", target: { command: "git commit -m 'mission commit'" },
    idempotencyKey: "k-commit", reversibility: "REVERSIBLE",
  });
  log.append("EffectResolved", { id: "e_commit", outcome: "SETTLED", evidence: { ok: true } });
  log.append("EffectProposed", {
    id: "e_shell_q", kind: "shell.run", target: { command: "curl -s https://example.com" },
    idempotencyKey: "k-shell-q", reversibility: "IRREVERSIBLE",
  });
  log.append("DecisionQueued", {
    id: "dec_1", effectId: "e_shell_q", question: "allow shell.run: curl -s https://example.com ?",
    options: ["approve", "deny"], byDefault: "deny",
    deadline: new Date(Date.now() + 3600_000).toISOString(), reason: "shell.run is IRREVERSIBLE",
  });
  log.append("EffectProposed", {
    id: "e_shell_d", kind: "shell.run", target: { command: "rm -rf /tmp/whatever" },
    idempotencyKey: "k-shell-d", reversibility: "IRREVERSIBLE",
  });
  log.append("EffectDenied", { id: "e_shell_d", rule: "no-destructive-shell", reason: "denied by policy" });
  log.append("RepairStarted", { strategy: "retry" });
  log.append("BudgetConsumed", { usd: 0.05, tokens: { input: 1000, output: 200 } });
  log.append("MissionPhaseChanged", { to: "COMPLETED" });
  return repo;
}

function writeAndRead(repo) {
  const events = readLocalEvents(repo);
  const result = writeSelfCritique(repo, { events, snapshot: null });
  assert.ok(result, "writeSelfCritique returned null");
  const body = readFileSync(result.absPath, "utf8");
  return { result, body, events };
}

function section(body, header, nextHeader) {
  const start = body.indexOf(header);
  assert.ok(start >= 0, `missing section "${header}"`);
  const from = start + header.length;
  const end = nextHeader ? body.indexOf(nextHeader, from) : body.length;
  return body.slice(from, end >= 0 ? end : body.length);
}

describe("a self-critique document derived from the ledger", () => {
  it("1. all four sections and the exact 'no model was consulted' header", () => {
    const { repo, baseRev } = gitRepoWithOneMissionCommit();
    realisticLedger(repo, baseRev);
    const { body } = writeAndRead(repo);

    const firstLine = body.split("\n")[0];
    assert.match(firstLine, /^derived from the ledger by morning .+; no model was consulted$/);

    assert.match(body, /## Asked/);
    assert.match(body, /## Done/);
    assert.match(body, /## Not checked by the worker/);
    assert.match(body, /## Cost/);

    // Asked carries the goal and both contract outcomes/invariants verbatim.
    assert.match(body, /goal: make the failing test pass/);
    assert.match(body, /npm test/);
    assert.match(body, /npm run build/);
    assert.match(body, /protected-paths/);

    // Done carries the effect tally and the repair count.
    assert.match(body, /test\.run: 1/);
    assert.match(body, /vcs\.commit: 1/);
    assert.match(body, /shell\.run: 2 proposed \(1 queued, 1 refused\)/);
    assert.match(body, /repairs: 1 of 3 attempts used/);
    assert.match(body, /src\.js/);

    assert.match(body, /verification is the verifier's, not this document's\./);
  });

  it("2. an unrun outcome appears under Not checked; a run one does not", () => {
    const { repo, baseRev } = gitRepoWithOneMissionCommit();
    realisticLedger(repo, baseRev);
    const { body } = writeAndRead(repo);

    const notChecked = section(body, "## Not checked by the worker", "## Cost");
    assert.match(notChecked, /build-ok/, "build-ok (npm run build) was never run — must be listed");
    assert.match(notChecked, /npm run build/);
    assert.doesNotMatch(notChecked, /tests-pass/, "tests-pass (npm test) WAS run — must not be listed");
  });

  it("3. no measurable cost window reads 'not measured', never 0", () => {
    const { repo, baseRev } = gitRepoWithOneMissionCommit();
    realisticLedger(repo, baseRev);
    const events = readLocalEvents(repo);
    // Only the single MissionCreated event — fewer than two timestamps, and
    // no BudgetConsumed at all, so attemptCostEvidence has nothing to report.
    const onlyMissionCreated = events.slice(0, 1);
    const result = writeSelfCritique(repo, { events: onlyMissionCreated, snapshot: null });
    assert.ok(result);
    const body = readFileSync(result.absPath, "utf8");
    const cost = section(body, "## Cost", null).trim();
    assert.equal(cost, "not measured");
    assert.doesNotMatch(body, /usd: 0\b/);
    assert.doesNotMatch(body, /wall_seconds: 0\b/);
  });

  it("5. honest display: no digit-percent, no judging adjective", () => {
    const { repo, baseRev } = gitRepoWithOneMissionCommit();
    realisticLedger(repo, baseRev);
    const { body } = writeAndRead(repo);

    assert.doesNotMatch(body, /\d%/);
    for (const word of ["excellent", "good", "great", "poor", "healthy", "confident"]) {
      assert.doesNotMatch(body.toLowerCase(), new RegExp(`\\b${word}\\b`), `document must not contain "${word}"`);
    }
  });
});

describe("4. the wire carries self_critique_path and a real digest", () => {
  let home;
  let savedHome;
  let server;
  const seen = [];
  let syncToCloud;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-self-critique-home-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";

    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += d; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
        seen.push(body);
        res.setHeader("Connection", "close");
        const binding = body.local_head && typeof body.local_head === "object" ? "bound" : "absent";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          mission_id: body.mission_id,
          status: body.status || (body.passed ? "completed" : "failed"),
          ledger_binding: binding,
          verdict_id: "v-critique",
          passed: true,
          attempt: 1,
        }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
      workspace_id: "ws-critique",
      api_base: `http://127.0.0.1:${port}/api/functions`,
      credential_store: "file",
    })}\n`, { mode: 0o600 });
    writeFileSync(join(home, ".morning", "cli.token.ws-critique"), "stwin_critique\n", { mode: 0o600 });

    const cloud = await import(`../lib/cloud.js?t=critique-${Date.now()}`);
    cloud.saveCloudConfig({
      token: "stwin_critique",
      workspace_id: "ws-critique",
      api_base: `http://127.0.0.1:${port}/api/functions`,
    });
    const run = await import(`../lib/run.js?t=critique-${Date.now()}`);
    syncToCloud = run.syncToCloud;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    delete process.env.MORNING_CREDENTIAL_STORE;
    rmSync(home, { recursive: true, force: true });
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  beforeEach(() => { seen.length = 0; });

  it("self_critique_path/self_critique_digest land on the verify body and match the bytes on disk", { timeout: 120000 }, async () => {
    const { repo, baseRev } = gitRepoWithOneMissionCommit();
    realisticLedger(repo, baseRev);

    const r = await syncToCloud(repo, "m-critique", 99, "cli://claude-code", null, {
      evidenceFromIndex: 0,
    });
    assert.equal(r.ok, true, r.error);

    const verify = seen.find((b) => b.mission_id === "m-critique" && !("action" in b));
    assert.ok(verify, `no verify body reached the server. Posted bodies: ${JSON.stringify(seen)}`);
    assert.equal(verify.self_critique_path, ".sessiontwin/self-critique.md");
    assert.ok(verify.self_critique_digest, "self_critique_digest missing from the wire");

    const bytes = readFileSync(join(repo, ".sessiontwin", "self-critique.md"));
    const expected = createHash("sha256").update(bytes).digest("hex");
    assert.equal(verify.self_critique_digest, expected);
  });
});
