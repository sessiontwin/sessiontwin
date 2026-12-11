/**
 * A MISSION WITH NO BAR DOES NOT INHERIT THE LAST MISSION'S CONTRACT.
 *
 * MEASURED ON THE LIVE PLANE, 2026-09-30 (mission b9d57f2b). The founder's chat
 * sent a mission with "I'll judge it myself — nothing automatic", so the plane
 * mission carried `done_when: null`. The repository (`sessiontwin-demo`) still
 * held the untracked `contract.json` the PREVIOUS claimed mission had written:
 * one typed `grep-q` outcome, `provenance: "remote"`, about a different goal.
 * `ensureInit` keeps an existing contract when no done-when is requested, so
 * the new mission was about to be graded by the old mission's predicate. That
 * predicate was already true, `stwin start` refused "this contract is already
 * satisfied — the mission is misspecified", the watch released the lease, and
 * the mission was claimed again, and again (claim_count 2 and rising) without
 * ever reaching a participant. The repository's own `npm test` was red — the
 * very failure the mission had been sent to fix.
 *
 * WHY NO SUITE SAW IT. The harness drives `watchOnce` with `demo: true` (a
 * scripted participant), and `runMission` forced `stwin init --force` for
 * EVERY demo run, claimed or not. So in the harness a stale contract was
 * always overwritten, while in production it was always kept: the proof path
 * and the customer path prepared the contract differently. A claimed mission's
 * contract is now prepared the same way whatever the participant is, which is
 * also why case (c) below is red on the old code — the harness used to
 * overwrite an operator's own contract that production respects.
 *
 * THE RULES THIS PINS
 *   (a) a claimed mission with no bar, on a repo holding a contract a previous
 *       CLAIMED mission wrote (a typed outcome, or a remote provenance — marks
 *       only the worker writes), gets the bar `stwin init` infers from the
 *       repository — its own `npm test` — not the old predicate.
 *   (b) the same on a green repository: the old predicate does not refuse the
 *       mission. `stwin init` infers `npm test`, finds it green, and writes its
 *       work-plus-regression shape (src/init.js `synthesizeWork`, 2026-09-17),
 *       so the mission launches with the repo's tests as the regression half.
 *   (c) a contract an operator wrote locally carries no such mark and is
 *       respected exactly as before.
 *   (d) a claimed mission whose start IS refused as already satisfied — the
 *       operator's own contract already passes, or a typed done-when that is
 *       already true — is closed FAILED on the plane with the reason, once.
 *       It is not released back to the queue to be claimed again forever.
 *
 * Every case runs the production claim path in a real child process — the
 * same `watchOnce` → `runMission` → `stwin` chain as the incident — against
 * the fake cloud, with a scripted participant (`MORNING_DEMO_PARTICIPANT`).
 */
import { it, before, beforeEach, afterEach, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { runWorker, mustHaveRun, ledger, tempDir, cleanupTempDirs, writeParticipant } from "./helpers/overnight.mjs";
import { stwinBin } from "../lib/stwin.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_JS = pathToFileURL(join(HERE, "..", "lib", "stwin.js")).href;

/** The previous mission's own test — its typed done-when greps for this name. */
const PREV_TEST = "toCents keeps whole amounts whole";
const PREV_TYPED = Object.freeze({ verifier: "grep-q", path: "test/cents.test.js", pattern: PREV_TEST });

const RUNNER = `const { tests } = await import("./cents.test.js");
let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("ok - " + name); }
  catch (err) { failed += 1; console.log("not ok - " + name + ": " + err.message); }
}
console.log((tests.length - failed) + "/" + tests.length + " passed");
process.exit(failed ? 1 : 0);
`;

/** 1.15 * 100 is 114.99999999999999 in a double, so `Math.floor` says 114. */
const CENTS_BROKEN = "export function toCents(amount) {\n  return Math.floor(amount * 100);\n}\n";
const HALF_CENT_TEST = `  ["toCents rounds a half cent", () => assert.equal(toCents(1.15), 115)],`;

function git(repo, ...args) {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

/** A repository shaped like sessiontwin-demo: its own `npm test`, one module, its tests. Green. */
function makeMachine(name) {
  const home = tempDir(`inherit-${name}-home-`);
  const repo = tempDir(`inherit-${name}-repo-`);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "inherit@test.invalid");
  git(repo, "config", "user.name", "Inherit Test");
  writeFileSync(join(repo, "package.json"), JSON.stringify({
    name: `cents-${name}`, version: "1.0.0", private: true, type: "module", scripts: { test: "node test/run.js" },
  }, null, 2) + "\n");
  mkdirSync(join(repo, "src"));
  mkdirSync(join(repo, "test"));
  writeFileSync(join(repo, "src", "cents.js"), CENTS_BROKEN);
  writeFileSync(join(repo, "test", "run.js"), RUNNER);
  writeFileSync(join(repo, "test", "cents.test.js"), `import assert from "node:assert/strict";
import { toCents } from "../src/cents.js";

export const tests = [
  ["toCents counts cents", () => assert.equal(toCents(2), 200)],
];
`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "cents module");
  return { name, home, repo };
}

/** The founder's bug report, committed: a test that is red at HEAD. */
function commitRedTest(machine) {
  const p = join(machine.repo, "test", "cents.test.js");
  writeFileSync(p, readFileSync(p, "utf8").replace("\n];\n", `\n${HALF_CENT_TEST}\n];\n`));
  git(machine.repo, "add", "-A");
  git(machine.repo, "commit", "-q", "-m", "bug: toCents(1.15) is 114");
}

/** Somebody else fixed it: the repository is green again at HEAD. */
function commitFix(machine) {
  const p = join(machine.repo, "src", "cents.js");
  writeFileSync(p, readFileSync(p, "utf8").replace("Math.floor", "Math.round"));
  git(machine.repo, "add", "-A");
  git(machine.repo, "commit", "-q", "-m", "fix toCents");
}

/**
 * A scripted employee that applies `edits` — `{rel, append?}` or
 * `{rel, from, to}` — each committed through the governed effect path, then
 * exits 0. `skipIf` makes it idempotent across a re-launch.
 */
function participantBody(edits, { skipIf = null } = {}) {
  return `
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stwinBin } from ${JSON.stringify(STWIN_JS)};
setTimeout(() => process.exit(9), 90_000).unref();
const REPO = process.env.STWIN_REPO || process.cwd();
const SKIP = ${JSON.stringify(skipIf)};
if (SKIP && readFileSync(join(REPO, SKIP.rel), "utf8").includes(SKIP.has)) {
  console.log("employee: already done — nothing to do");
  process.exit(0);
}
function stwin(args) {
  const r = spawnSync(process.execPath, [stwinBin(), ...args], { cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO } });
  if (r.status !== 0) { process.stdout.write(r.stdout || ""); process.stderr.write(r.stderr || ""); process.exit(r.status ?? 1); }
  return (r.stdout || "").trim();
}
let n = 0;
for (const e of ${JSON.stringify(edits)}) {
  n += 1;
  const key = "edit-" + n + ":" + e.rel;
  const { id, capability } = JSON.parse(stwin(["effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: e.rel }, idempotencyKey: key, reversibility: "REVERSIBLE",
  })]));
  const p = join(REPO, e.rel);
  const before = readFileSync(p, "utf8");
  const after = e.append !== undefined ? before.replace("\\n];\\n", "\\n" + e.append + "\\n];\\n") : before.replace(e.from, e.to);
  if (after === before) { console.log("employee: edit " + key + " changed nothing"); process.exit(4); }
  writeFileSync(p, after);
  execFileSync("git", ["add", e.rel], { cwd: REPO });
  execFileSync("git", ["commit", "-q", "-m", "employee: " + key + "\\n\\nStwin-Effect-Id: " + id], { cwd: REPO });
  stwin(["effect", "resolve", id, "--capability", capability]);
}
console.log("employee: " + n + " edit(s) committed");
process.exit(0);
`;
}

/** Does the repository's own test runner pass at its current HEAD? */
function repoTestsPass(repo) {
  const r = spawnSync(process.execPath, ["test/run.js"], { cwd: repo, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}

function readContract(machine) {
  try { return JSON.parse(readFileSync(join(machine.repo, "contract.json"), "utf8")); } catch { return null; }
}

function missionCreated(machine) {
  return ledger(machine).find((e) => e.type === "MissionCreated")?.data ?? null;
}

function verdicts(machine) {
  return ledger(machine).filter((e) => e.type === "VerificationVerdict").map((e) => e.data);
}

/** New leases handed out (a claim with no token that the cloud answered 200). */
function leasesMinted(cloud) {
  return cloud.calls("claim").filter((c) => c.code === 200 && !c.claim_token).length;
}

function explain(run, machine) {
  return `\nexit=${run.code}\nstdout:\n${run.stdout.slice(-4000)}\nstderr:\n${run.stderr.slice(-4000)}`
    + `\nledger types: ${ledger(machine).map((e) => e.type).join(", ")}`
    + `\ncontract.json: ${JSON.stringify(readContract(machine))}`;
}

/** Outcomes only a claimed mission writes: a typed predicate, or a remote provenance. */
function claimMarked(o) {
  return Boolean(o?.typed) || o?.provenance === "remote";
}

/**
 * The previous claimed mission, run for real: a typed `grep-q` done-when, an
 * employee that adds the test it names, verified PASS. What it leaves behind
 * is the incident's state — an untracked `contract.json` holding one typed,
 * remote outcome that is already true — produced by the product, not written
 * by this test.
 */
async function runPreviousMission(machine, cloud, scripts) {
  const script = writeParticipant(scripts, `prev-${machine.name}`, participantBody(
    [{ rel: "test/cents.test.js", append: `  [${JSON.stringify(PREV_TEST)}, () => assert.equal(toCents(3), 300)],` }],
    { skipIf: { rel: "test/cents.test.js", has: PREV_TEST } },
  ));
  cloud.addMission({ id: `m-prev-${machine.name}`, goal: "add a test that whole amounts stay whole", doneWhen: { ...PREV_TYPED } });
  const run = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
  mustHaveRun(run, assert, "previous mission's worker");
  const prev = cloud.mission(`m-prev-${machine.name}`);
  assert.equal(prev.status, "completed", `HARNESS FAILURE: the previous mission did not complete${explain(run, machine)}`);

  const left = readContract(machine);
  assert.ok(left && Array.isArray(left.outcomes), `HARNESS FAILURE: the previous mission left no contract.json${explain(run, machine)}`);
  assert.equal(left.outcomes[0]?.id, "done-when");
  assert.deepEqual(left.outcomes[0]?.typed, { ...PREV_TYPED }, "HARNESS FAILURE: the stale contract is not the previous mission's typed predicate");
  assert.equal(left.outcomes[0]?.provenance, "remote");
  const tracked = spawnSync("git", ["ls-files", "--error-unmatch", "contract.json"], { cwd: machine.repo }).status === 0;
  assert.equal(tracked, false, "HARNESS FAILURE: the incident's contract.json was untracked");
  return left;
}

describe("a claimed mission with no bar, after a claimed mission with a typed one", () => {
  let cloud;
  let scripts;
  before(() => { scripts = tempDir("inherit-participants-"); });
  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  it("(a) repo tests red at base → the mission launches, graded by the repo's own npm test, not the old grep", async () => {
    const machine = makeMachine("red");
    await runPreviousMission(machine, cloud, scripts);
    commitRedTest(machine);
    assert.equal(repoTestsPass(machine.repo).ok, false, "HARNESS FAILURE: the repo's tests must be red before the mission");

    const script = writeParticipant(scripts, "fix-to-cents", participantBody(
      [{ rel: "src/cents.js", from: "Math.floor", to: "Math.round" }],
      { skipIf: { rel: "src/cents.js", has: "Math.round" } },
    ));
    cloud.addMission({ id: "m-red", goal: "fix toCents rounding a half cent", doneWhen: null });
    const leasesBefore = leasesMinted(cloud);

    const run = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(run, assert);

    const created = missionCreated(machine);
    assert.ok(created, `the mission never started — refused on the previous mission's contract?${explain(run, machine)}`);
    const outcomes = created.contract.outcomes;
    assert.equal(outcomes.some(claimMarked), false,
      `the previous mission's predicate grades this one: ${JSON.stringify(outcomes)}`);
    assert.equal(outcomes.some((o) => typeof o.run === "string" && o.run.includes(PREV_TEST)), false, "the old grep is not in the contract");
    assert.ok(outcomes.some((o) => o.run === "npm test"), `the repo's own npm test is not the bar: ${JSON.stringify(outcomes)}`);

    // The work happened, the repo's tests are green, and the verdict that says so ran them.
    assert.equal(repoTestsPass(machine.repo).ok, true, `HARNESS FAILURE: the employee's fix did not land${explain(run, machine)}`);
    const m = cloud.mission("m-red");
    assert.equal(m.status, "completed", `a correct fix under the repo's own tests must complete${explain(run, machine)}`);
    assert.equal(m.verdicts.length >= 1 && m.verdicts.every((v) => v.passed === true), true, JSON.stringify(m.verdicts));
    const pass = verdicts(machine).find((v) => v.verdict === "PASS");
    assert.ok(pass, `no PASS on the ledger${explain(run, machine)}`);
    const npm = outcomes.find((o) => o.run === "npm test");
    assert.equal(pass.results.find((r) => r.id === npm.id)?.status, "PASS", JSON.stringify(pass.results));
    assert.equal(leasesMinted(cloud) - leasesBefore, 1, "claimed once");
  });

  it("(b) repo tests green at base → the old grep does not refuse it; npm test is the regression half and the mission launches", async () => {
    const machine = makeMachine("green");
    await runPreviousMission(machine, cloud, scripts);
    assert.equal(repoTestsPass(machine.repo).ok, true, "HARNESS FAILURE: the repo's tests must be green before the mission");

    const script = writeParticipant(scripts, "add-half-cent", participantBody([
      { rel: "src/cents.js", from: "Math.floor", to: "Math.round" },
      { rel: "test/cents.test.js", append: HALF_CENT_TEST },
    ], { skipIf: { rel: "src/cents.js", has: "Math.round" } }));
    cloud.addMission({ id: "m-green", goal: "make toCents round a half cent, with a test", doneWhen: null });

    const run = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(run, assert);
    assert.doesNotMatch(`${run.stdout}${run.stderr}`, new RegExp(PREV_TEST), "the previous mission's grep was run for this mission");

    const created = missionCreated(machine);
    assert.ok(created, `the mission never started — refused on the previous mission's contract?${explain(run, machine)}`);
    const outcomes = created.contract.outcomes;
    assert.equal(outcomes.some(claimMarked), false, `the previous mission's predicate grades this one: ${JSON.stringify(outcomes)}`);
    assert.ok(outcomes.some((o) => o.run === "npm test"), `the repo's own npm test is not in the bar: ${JSON.stringify(outcomes)}`);
    // What `stwin init` writes for ANY no-bar mission on a green repository.
    assert.equal(created.contract.synthesized, "work-plus-regression", JSON.stringify(created.contract));
    assert.ok(outcomes.some((o) => o.id === "work" && o.assert === "changes_under"), JSON.stringify(outcomes));

    const m = cloud.mission("m-green");
    assert.equal(m.status, "completed", `${explain(run, machine)}`);
    assert.equal(m.verdicts.every((v) => v.passed === true), true, JSON.stringify(m.verdicts));
  });
});

describe("a contract the operator wrote on this machine", () => {
  let cloud;
  let scripts;
  before(() => { scripts = tempDir("inherit-participants-"); });
  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  /** The operator, at their own terminal: `stwin init --done-when "node test/run.js"`. */
  function operatorInit(machine) {
    const r = spawnSync(process.execPath, [stwinBin(), "init", "--done-when", "node test/run.js"], {
      cwd: machine.repo, encoding: "utf8", env: { ...process.env, STWIN_REPO: machine.repo, STWIN_CONTRACT_PROVENANCE: "" },
    });
    assert.equal(r.status, 0, `HARNESS FAILURE: the operator's stwin init refused\n${r.stdout}${r.stderr}`);
    const c = readContract(machine);
    assert.ok(c.outcomes.some((o) => o.id === "done-when" && o.run === "node test/run.js"), JSON.stringify(c));
    assert.equal(c.outcomes.some(claimMarked), false, "HARNESS FAILURE: an operator's contract carries no claim mark");
    return c;
  }

  it("(c) unchanged: a claimed mission with no bar is graded by the operator's own contract", async () => {
    const machine = makeMachine("operator");
    commitRedTest(machine);
    const operator = operatorInit(machine);

    const script = writeParticipant(scripts, "operator-fix", participantBody(
      [{ rel: "src/cents.js", from: "Math.floor", to: "Math.round" }],
      { skipIf: { rel: "src/cents.js", has: "Math.round" } },
    ));
    cloud.addMission({ id: "m-operator", goal: "fix toCents rounding a half cent", doneWhen: null });
    const run = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(run, assert);

    const created = missionCreated(machine);
    assert.ok(created, `no MissionCreated on the ledger${explain(run, machine)}`);
    assert.deepEqual(created.contract.outcomes.map((o) => [o.id, o.run]), operator.outcomes.map((o) => [o.id, o.run]),
      "the operator's own contract was replaced");
    const m = cloud.mission("m-operator");
    assert.equal(m.status, "completed", `${explain(run, machine)}`);
  });

  it("(d) the operator's contract already passes → closed FAILED with the reason, once — not claimed again", async () => {
    const machine = makeMachine("operator-met");
    commitRedTest(machine);
    operatorInit(machine);
    commitFix(machine); // somebody fixed it; the operator's predicate is now true at HEAD
    assert.equal(repoTestsPass(machine.repo).ok, true, "HARNESS FAILURE: green after the fix");

    const script = writeParticipant(scripts, "never-launched", participantBody([]));
    cloud.addMission({ id: "m-met", goal: "fix toCents rounding a half cent", doneWhen: null });
    const first = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(first, assert);

    assert.equal(missionCreated(machine), null, `a mission whose bar is already met must not launch${explain(first, machine)}`);
    const m = cloud.mission("m-met");
    assert.equal(m.status, "failed", `the refusal must end the mission on the plane, not release it${explain(first, machine)}`);
    assert.equal(m.lease_holder, null);
    assert.equal(m.verdicts.some((v) => v.passed === true), false);
    assert.match(m.verdicts.map((v) => v.summary).join(" "), /already satisfied/, "the plane says why");
    assert.equal(first.result?.retry, false, JSON.stringify(first.result));

    const second = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(second, assert);
    assert.equal(leasesMinted(cloud), 1, `the refused mission was claimed again: ${JSON.stringify(cloud.calls("claim"))}`);
    assert.equal(cloud.mission("m-met").status, "failed");
  });
});

describe("a claimed typed done-when that is already true", () => {
  let cloud;
  let scripts;
  before(() => { scripts = tempDir("inherit-participants-"); });
  beforeEach(async () => { cloud = await startFakeCloud(); });
  afterEach(async () => { await cloud.close(); });
  after(() => cleanupTempDirs());

  it("(d) init refuses it as already satisfied → closed FAILED with the reason, once — not claimed again", async () => {
    const machine = makeMachine("typed-met");
    assert.equal(existsSync(join(machine.repo, "contract.json")), false);
    const script = writeParticipant(scripts, "never-launched-typed", participantBody([]));
    cloud.addMission({
      id: "m-typed-met",
      goal: "add a test that counts cents",
      doneWhen: { verifier: "grep-q", path: "test/cents.test.js", pattern: "toCents counts cents" },
    });
    const first = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(first, assert);

    assert.equal(missionCreated(machine), null, `${explain(first, machine)}`);
    const m = cloud.mission("m-typed-met");
    assert.equal(m.status, "failed", `the refusal must end the mission on the plane, not release it${explain(first, machine)}`);
    assert.match(m.verdicts.map((v) => v.summary).join(" "), /already satisfied/, "the plane says why");

    const second = await runWorker(machine, cloud, { env: { MORNING_DEMO_PARTICIPANT: script }, timeoutMs: 300_000 });
    mustHaveRun(second, assert);
    assert.equal(leasesMinted(cloud), 1, `the refused mission was claimed again: ${JSON.stringify(cloud.calls("claim"))}`);
  });
});

describe("which outcomes a claimed mission wrote", () => {
  after(() => cleanupTempDirs());

  it("a typed predicate or a remote provenance is the worker's mark; an operator's or an inferred outcome carries neither", async () => {
    const { claimWrittenOutcomes } = await import("../lib/run.js");
    const repo = tempDir("inherit-marks-");
    const put = (contract) => writeFileSync(join(repo, "contract.json"), typeof contract === "string" ? contract : JSON.stringify(contract));

    // The incident's own file: typed AND remote.
    put(JSON.parse(readFileSync(new URL("./fixtures/stale-claimed-contract.json", import.meta.url), "utf8")));
    assert.deepEqual(claimWrittenOutcomes(repo), ["done-when"]);

    // Each mark alone is enough.
    put({ outcomes: [{ id: "done-when", run: "x", typed: { verifier: "grep-q", path: "a", pattern: "b" } }] });
    assert.deepEqual(claimWrittenOutcomes(repo), ["done-when"], "a typed outcome with no provenance");
    put({ outcomes: [{ id: "done-when", run: "npm test", provenance: "remote" }, { id: "repo-tests", run: "npm test", baseline: "PASS" }] });
    assert.deepEqual(claimWrittenOutcomes(repo), ["done-when"], "a vocabulary done-when, remote");
    put({ outcomes: [{ id: "tests", run: "npm test" }], invariants: [{ id: "inv", assert: "no_changes_under", paths: ["x/"], provenance: "cloud" }] });
    assert.deepEqual(claimWrittenOutcomes(repo), ["inv"], "a remote invariant");

    // What an operator, stwin's inference, or an allowlisted command writes.
    put({ outcomes: [
      { id: "tests", run: "npm test" },
      { id: "done-when", run: "node test/run.js" },
      { id: "a", run: "true", provenance: "local" },
      { id: "b", run: "true", provenance: "operator" },
      { id: "c", run: "true", provenance: " Inferred " },
      { id: "d", run: "true", provenance: "cli" },
    ] });
    assert.deepEqual(claimWrittenOutcomes(repo), []);

    // Unreadable: left alone, for `stwin start` to refuse on its own terms.
    put("{ not json");
    assert.deepEqual(claimWrittenOutcomes(repo), []);
  });
});
