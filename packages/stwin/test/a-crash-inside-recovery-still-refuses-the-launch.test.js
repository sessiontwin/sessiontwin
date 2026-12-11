/**
 * A CRASH INSIDE RECOVERY STILL REFUSES THE LAUNCH (audit D7, second round).
 *
 * The first D7 fix reconciled a predecessor's effect when it was still
 * STARTED. An independent verifier then crashed the runtime at the OTHER points
 * of the same recovery and found four ways round it. Each test below is one of
 * them, reproduced red against the first fix (8c544a0) before this file's fix
 * was written:
 *
 *   C1  the supervisor dies INSIDE `reconcile()`, after
 *       `EffectResolved{UNKNOWN, via:"recovery-probe"}` and before
 *       `MissionQuarantined`. Nothing is STARTED any more, so the next run did
 *       not reconcile, RECOVERING → EXECUTING was legal, and it LAUNCHED over an
 *       effect it had already probed and could not account for — then
 *       abandoned. Also the narrower window after `MissionQuarantined` and
 *       before the phase change.
 *   C4  the next run meets a cancel or an exhausted budget, and ABANDONED the
 *       mission without ever probing the predecessor's in-flight effect.
 *   LP  the "predecessor" is not dead: its participant is still running. The
 *       first fix declared it dead and reconciled under it.
 *   CH  in-process, the first fix wrote `SupervisorDecision` and
 *       `ParticipantDied` onto the ledger BEFORE anything verified the chain.
 *
 * THE DISTINGUISHING OBSERVABLES (rule 4), per test:
 *   C1  whether participant 2's marker (written OUTSIDE the repo) exists, and
 *       the phase: QUARANTINED + absent (fixed) vs ABANDONED/launched (defect);
 *       and the count of `MissionQuarantined` — exactly one (E3).
 *   C4  the index of the recovery probe against the index of the ABANDONED
 *       phase change: present and before (fixed) vs absent (defect).
 *   LP  the CLI's exit code and whether any ParticipantDied / EffectResolved /
 *       launch was appended: 12 and none (fixed) vs a reconcile and a launch.
 *   CH  the ledger length across `run()`: unchanged (fixed) vs +2 (defect).
 *
 * Rule 8: the harness kills only its own children — `stwin run` by its handle,
 * the crashing supervisor by its own hand, and participants by the pid they
 * wrote for this test. Nothing is matched by pattern.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync, openSync, closeSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { hostname } from "node:os";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

import { Log, HOST_ID } from "../src/log.js";
import { fold } from "../src/state.js";
import { Supervisor } from "../src/supervise.js";
import { transition } from "../src/lifecycle.js";
import { ParticipantRegistry } from "../src/participant.js";
import { declareBudget } from "../src/budget.js";
import { requestCancel } from "../src/cancel.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

const at = (ev, pred) => ev.findIndex(pred);
const isLaunch = (e) => e.type === "SupervisorDecision" && e.payload.action === "launch";
const probeOf = (id) => (e) => e.type === "EffectResolved" && e.payload.id === id && e.payload.via === "recovery-probe";
const toPhase = (p) => (e) => e.type === "MissionPhaseChanged" && e.payload.to === p;
const count = (ev, type) => ev.filter((e) => e.type === type).length;
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };

// ── the CLI layer ──────────────────────────────────────────────────────────

function crashableMission(prefix, kind) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const keys = scratch(prefix + "keys-");
  const out = scratch(prefix + "out-");
  const g = (...a) => must("git", a, { cwd: dir }, { what: `git ${a[0]}` });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "d7-allow", decision: "ALLOW", when: { kind: { in: ["file.write", "shell.run"] } } }],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const ready = join(out, "p1-ready.json");
  const launched2 = join(out, "p2-ran");
  const spec = kind === "file.write"
    ? { kind: "file.write", target: { path: "work.txt" }, idempotencyKey: "d7-write" }
    : { kind: "shell.run", target: { command: "echo d7" }, idempotencyKey: "d7-shell" };

  const p1 = join(out, "p1.mjs");
  writeFileSync(p1, `
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, "effect", "propose", ${JSON.stringify(JSON.stringify(spec))}], { encoding: "utf8" });
let id = null;
try { id = JSON.parse(r.stdout.trim().split("\\n").pop()).id; } catch {}
${kind === "file.write" ? `writeFileSync("work.txt", "landed\\n");` : ""}
writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, id, status: r.status, stderr: r.stderr }));
setInterval(() => {}, 1000);
setTimeout(() => process.exit(0), 120000).unref?.();
`);
  const p2 = join(out, "p2.mjs");
  writeFileSync(p2, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(launched2)}, "ran\\n");\n`);

  const env = scrubbedStwinEnv({
    HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1", MORNING_HOME: join(home, ".morning"),
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1",
  });
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args],
    { cwd: dir, encoding: "utf8", env, timeout: 180000, stdio: ["ignore", "pipe", "pipe"] });
  const started = cli("start", "make done.txt", "--budget-wall", "8h");
  assert.equal(started.status, 0, `harness failure — stwin start exited ${started.status}: ${plain(started.stderr)}`);
  const events = () => readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8")
    .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const runArgs = (script) => ["run", "--failover", "script", "--script", script, "--max-launches", "1"];
  return { dir, out, env, cli, events, ready, launched2, p1, p2, runArgs };
}

/** SIGKILL `stwin run` mid-effect; kill its participant too unless `keepParticipant`. */
async function runAndKillMidEffect(m, { keepParticipant = false } = {}) {
  const logPath = join(m.out, "run1.log");
  const fd = openSync(logPath, "w");
  const child = spawn(process.execPath, [CLI, ...m.runArgs(m.p1)], { cwd: m.dir, env: m.env, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  let exit = null;
  const exited = new Promise((r) => child.on("exit", (code, signal) => { exit = { code, signal }; r(); }));
  for (let i = 0; i < 600 && !existsSync(m.ready) && !exit; i++) await sleep(100);
  const log1 = () => plain(readFileSync(logPath, "utf8"));
  assert.ok(existsSync(m.ready), `harness failure — participant 1 never reached mid-effect (run exit ${JSON.stringify(exit)}):\n${log1()}`);
  assert.equal(exit, null, `harness failure — stwin run ended on its own before the kill:\n${log1()}`);
  const p1 = JSON.parse(readFileSync(m.ready, "utf8"));
  assert.equal(p1.status, 0, `harness failure — effect propose exited ${p1.status}: ${p1.stderr}`);
  assert.ok(p1.id, "harness failure — effect propose printed no effect id");

  child.kill("SIGKILL");
  await exited;
  assert.equal(exit.signal, "SIGKILL", `harness failure — stwin run was not killed: ${JSON.stringify(exit)}`);
  if (!keepParticipant) await killParticipant(p1.pid);
  else assert.equal(gone(p1.pid), false, `harness failure — participant 1 (pid ${p1.pid}) died with its supervisor`);

  const s = fold(m.events());
  assert.equal(s.effects.get(p1.id)?.status, "STARTED", "harness failure — the effect is not in flight after the crash");
  assert.equal(s.participantAlive, true, "harness failure — the crash left no live lease");
  return p1;
}

async function killParticipant(pid) {
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
  for (let i = 0; i < 100 && !gone(pid); i++) await sleep(50);
  assert.ok(gone(pid), `harness failure — participant (pid ${pid}) survived its kill`);
}

/**
 * A supervisor process that dies by its own SIGKILL at the instant `after`
 * says — the C1 window, with a real process death rather than a thrown error.
 */
function crashSupervisorAt(m, after) {
  const script = join(m.out, `crash-${after}.mjs`);
  writeFileSync(script, `
import { join } from "node:path";
import { Log } from ${JSON.stringify(pathToFileURL(join(SRC, "log.js")).href)};
import { Supervisor } from ${JSON.stringify(pathToFileURL(join(SRC, "supervise.js")).href)};
import { ParticipantRegistry } from ${JSON.stringify(pathToFileURL(join(SRC, "participant.js")).href)};
const log = new Log(join(${JSON.stringify(m.dir)}, ".stwin"));
const raw = log.append.bind(log);
log.append = (type, payload, ...rest) => {
  const e = raw(type, payload, ...rest);
  const hit = ${JSON.stringify(after)} === "probe"
    ? type === "EffectResolved" && payload?.via === "recovery-probe"
    : type === "MissionQuarantined";
  if (hit) process.kill(process.pid, "SIGKILL");
  return e;
};
const sv = new Supervisor({
  log, repo: ${JSON.stringify(m.dir)}, stdio: "ignore", maxLaunches: 1,
  registry: new ParticipantRegistry([{ id: "script", command: "node", args: ["\${SCRIPT}"] }]),
  failover: ["script"], script: ${JSON.stringify(m.p2)},
});
const r = await sv.run();
console.log("SURVIVED " + JSON.stringify(r));
`);
  const r = spawnSync(process.execPath, [script], { cwd: m.dir, env: m.env, encoding: "utf8", timeout: 120000 });
  assert.equal(r.error, undefined, `harness failure — the crashing supervisor did not start: ${r.error?.message}`);
  assert.equal(r.signal, "SIGKILL",
    `harness failure — the supervisor never reached the crash point "${after}" (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
}

describe("D7 · the CLI after a crash INSIDE recovery", () => {
  test("C1: killed between the recovery probe and the quarantine — the next run quarantines, launches nobody", async () => {
    const m = crashableMission("stwin-d7c1-cli-", "shell.run");
    const p1 = await runAndKillMidEffect(m);
    crashSupervisorAt(m, "probe");

    // The crash landed where it was aimed: probed UNKNOWN, never quarantined.
    const mid = m.events();
    const s = fold(mid);
    assert.ok(at(mid, probeOf(p1.id)) >= 0, "harness failure — the crashing supervisor never probed");
    assert.equal(s.effects.get(p1.id).status, "UNKNOWN", "harness failure — the probe was expected to answer UNKNOWN");
    assert.equal(count(mid, "MissionQuarantined"), 0, "harness failure — the crash came after the quarantine");
    assert.equal(s.phase, "RECOVERING", `harness failure — expected the crash to leave RECOVERING, got ${s.phase}`);
    assert.equal(existsSync(m.launched2), false, "harness failure — the crashing supervisor launched");

    const before = mid.length;
    const r = m.cli(...m.runArgs(m.p2));
    const text = plain(r.stdout) + plain(r.stderr);
    assert.notEqual(r.status, null, `harness failure — the run was killed (${r.signal}):\n${text}`);
    assert.match(text, /supervising/, `harness failure — the run never reached the supervisor:\n${text}`);

    const ev = m.events().slice(before);
    assert.equal(existsSync(m.launched2), false,
      `a participant was launched over an effect the previous run had probed UNKNOWN:\n${text}`);
    assert.equal(at(ev, isLaunch), -1, "the ledger records a launch over an UNKNOWN effect");
    assert.equal(at(ev, toPhase("ABANDONED")), -1, `the mission was abandoned over an unanswered question:\n${text}`);
    assert.equal(r.status, 6, `expected exit 6 (a human has to answer), got ${r.status}:\n${text}`);
    assert.equal(fold(m.events()).phase, "QUARANTINED");
    assert.match(text, /Did this land\?/, `the refusal does not ask the question:\n${text}`);
    assert.equal(count(m.events(), "MissionQuarantined"), 1, "E3: exactly one interrupt");
  });

  test("LP: the predecessor's participant is still running — refused, exit 12, nothing reconciled; after it ends, reconciled", async () => {
    const m = crashableMission("stwin-d7lp-cli-", "file.write");
    const p1 = await runAndKillMidEffect(m, { keepParticipant: true });
    try {
      const before = m.events().length;
      const r = m.cli(...m.runArgs(m.p2));
      const text = plain(r.stdout) + plain(r.stderr);
      assert.notEqual(r.status, null, `harness failure — the run was killed (${r.signal}):\n${text}`);
      assert.match(text, /supervising/, `harness failure — the run never reached the supervisor:\n${text}`);

      const ev = m.events().slice(before);
      assert.equal(existsSync(m.launched2), false, `a second participant was launched beside a live one:\n${text}`);
      assert.equal(count(ev, "ParticipantDied"), 0, "a running participant was declared dead");
      assert.equal(at(ev, probeOf(p1.id)), -1, "the world was probed under a participant that is still writing to it");
      assert.equal(count(ev, "MissionPhaseChanged"), 0, `the phase moved: ${JSON.stringify(ev.filter((e) => e.type === "MissionPhaseChanged").map((e) => e.payload))}`);
      assert.equal(r.status, 12, `expected exit 12 (refused, mission untouched), got ${r.status}:\n${text}`);
      assert.match(text, new RegExp(`participant \\(pid ${p1.pid}\\)`), `the refusal does not name the live pid:\n${text}`);
      assert.match(text, /still running/, `the refusal does not say why:\n${text}`);
    } finally {
      await killParticipant(p1.pid);
    }

    // It ended. Now the same command reconciles, and only then launches.
    const before = m.events().length;
    const r = m.cli(...m.runArgs(m.p2));
    const text = plain(r.stdout) + plain(r.stderr);
    assert.ok(existsSync(m.launched2), `harness failure — the run after the participant ended launched nobody:\n${text}`);
    const ev = m.events().slice(before);
    const probe = at(ev, probeOf(p1.id));
    const launch = at(ev, isLaunch);
    assert.ok(probe >= 0 && launch >= 0 && probe < launch, `expected probe before launch, got probe ${probe} launch ${launch}`);
  });
});

// ── the supervisor layer, in-process ──────────────────────────────────────

function crashedLedger(prefix, effect, { budget = { usd: 50, wallClock: "1h" } } = {}) {
  const repo = scratch(prefix);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_D7b", goal: "make done.txt exist",
    contract: { outcomes: [{ id: "ok", run: "test -f done.txt" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    budget: declareBudget(budget),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());
  log.append("EffectProposed", effect);
  log.append("EffectAuthorized", { id: effect.id, rule: "d7" });
  log.append("EffectStarted", { id: effect.id });
  return { repo, log };
}

const SHELL = { id: "ef_d7b_shell", kind: "shell.run", target: { command: "echo d7" }, probe: { type: "none" }, reversibility: "IRREVERSIBLE" };
const WRITE = { id: "ef_d7b_write", kind: "file.write", target: { path: "work.txt" }, probe: { type: "file_exists", path: "work.txt" }, reversibility: "REVERSIBLE" };

function supervisorWith(log, repo, out) {
  const marker = join(out, "participant-ran");
  const script = join(out, "p.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
  const sv = new Supervisor({
    log, repo, stdio: "ignore", maxLaunches: 1,
    registry: new ParticipantRegistry([{ id: "script", command: "node", args: ["${SCRIPT}"] }]),
    failover: ["script"], script,
  });
  return { sv, marker };
}

/** Run a supervisor whose ledger "crashes" (throws) right after `hit` is appended. */
async function crashInProcess(m, hit) {
  const raw = m.log.append.bind(m.log);
  m.log.append = (type, payload, ...rest) => {
    const e = raw(type, payload, ...rest);
    if (hit(type, payload)) throw new Error("simulated crash");
    return e;
  };
  const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-crash-out-"));
  await assert.rejects(sv.run(), /simulated crash/, "harness failure — the supervisor never reached the crash point");
  delete m.log.append;
  assert.equal(existsSync(marker), false, "harness failure — the crashing supervisor launched");
  // A thrown crash runs `run()`'s finally and clears the supervisor marker; a
  // SIGKILL leaves one naming a dead pid. The CLI C1 test is the SIGKILL.
  return new Log(join(m.repo, ".stwin"));
}

describe("D7 · the supervisor after a crash inside recovery", () => {
  for (const [name, hit] of [
    ["between the recovery probe and MissionQuarantined", (t, p) => t === "EffectResolved" && p?.via === "recovery-probe"],
    ["between MissionQuarantined and the phase change", (t) => t === "MissionQuarantined"],
  ]) {
    test(`C1: crashed ${name} — the next run quarantines, once, and launches nobody`, async () => {
      const m = crashedLedger("stwin-d7b-c1-", SHELL);
      const log = await crashInProcess(m, hit);
      assert.equal(fold(log.read()).phase, "RECOVERING", "harness failure — the crash did not leave RECOVERING");
      assert.equal(fold(log.read()).effects.get(SHELL.id).status, "UNKNOWN", "harness failure — not probed");
      const before = log.read().length;

      const { sv, marker } = supervisorWith(log, m.repo, scratch("stwin-d7b-c1-out-"));
      const r = await sv.run();
      const ev = log.read().slice(before);
      assert.equal(existsSync(marker), false, `a participant ran over an effect probed UNKNOWN: ${JSON.stringify(r)}`);
      assert.equal(at(ev, isLaunch), -1, "the ledger records a launch over an UNKNOWN effect");
      assert.equal(r.phase, "QUARANTINED", `expected QUARANTINED, got ${JSON.stringify(r)}`);
      assert.equal(fold(log.read()).phase, "QUARANTINED");
      assert.equal(at(ev, toPhase("ABANDONED")), -1, "abandoned over an unanswered question");
      assert.equal(count(log.read(), "MissionQuarantined"), 1, "E3: exactly one interrupt, however many runs asked");
    });
  }

  test("C4: budget exhausted at restart — the in-flight effect is probed before the mission is abandoned", async () => {
    const m = crashedLedger("stwin-d7b-c4b-", WRITE, { budget: { usd: 50, wallClock: "300ms" } });
    writeFileSync(join(m.repo, "work.txt"), "landed\n");
    await sleep(400);
    const before = m.log.read().length;
    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-c4b-out-"));
    const r = await sv.run();
    const ev = m.log.read().slice(before);
    assert.equal(r.phase, "ABANDONED", `harness failure — expected the budget to abandon: ${JSON.stringify(r)}`);
    assert.equal(existsSync(marker), false, "harness failure — launched past an exhausted budget");
    const probe = at(ev, probeOf(WRITE.id));
    const abandoned = at(ev, toPhase("ABANDONED"));
    assert.ok(probe >= 0, "the mission was abandoned over an effect nobody probed");
    assert.ok(probe < abandoned, `the probe (${probe}) came after the abandonment (${abandoned})`);
    assert.equal(ev[probe].payload.outcome, "COMMITTED");
  });

  test("C4: budget exhausted at restart with an UNKNOWN effect — QUARANTINED, the question outranks the budget", async () => {
    const m = crashedLedger("stwin-d7b-c4u-", SHELL, { budget: { usd: 50, wallClock: "300ms" } });
    await sleep(400);
    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-c4u-out-"));
    const r = await sv.run();
    assert.equal(existsSync(marker), false, "launched past an exhausted budget");
    assert.equal(r.phase, "QUARANTINED", `expected QUARANTINED, got ${JSON.stringify(r)}`);
    assert.equal(at(m.log.read(), toPhase("ABANDONED")), -1, "abandoned over an unanswered question");
  });

  test("C4: a cancel at restart — the effect is probed, THEN the cancel is honoured", async () => {
    const m = crashedLedger("stwin-d7b-c4c-", SHELL);
    requestCancel(m.repo, { reason: "d7 test" });
    const before = m.log.read().length;
    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-c4c-out-"));
    const r = await sv.run();
    const ev = m.log.read().slice(before);
    assert.equal(existsSync(marker), false, "launched past a cancel");
    assert.equal(r.phase, "ABANDONED", `the cancel was not honoured: ${JSON.stringify(r)}`);
    assert.ok(r.cancelled, `harness failure — abandoned for another reason: ${JSON.stringify(r)}`);
    const probe = at(ev, probeOf(SHELL.id));
    assert.ok(probe >= 0, "cancelled over an effect nobody probed");
    assert.ok(probe < at(ev, toPhase("ABANDONED")), "the probe came after the abandonment");
    assert.ok(at(ev, (e) => e.type === "MissionQuarantined") >= 0, "the question was never put on the ledger");
  });

  test("LP: a marker naming a live participant — refused, phase unchanged, nothing written; after it ends, reconciled", async () => {
    const m = crashedLedger("stwin-d7b-lp-", WRITE);
    writeFileSync(join(m.repo, "work.txt"), "landed\n");
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      const path = join(m.repo, ".stwin", "supervisor.json");
      writeFileSync(path, JSON.stringify({ pid: 0, host: HOST_ID, token: "dead", participantPid: sleeper.pid }));
      // Measured AFTER construction: the constructor seals the toolchain
      // baseline, which is not this refusal's write.
      const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-lp-out-"));
      const before = m.log.read().length;
      const r = await sv.run();
      const ev = m.log.read().slice(before);
      assert.equal(existsSync(marker), false, `launched beside a live participant: ${JSON.stringify(r)}`);
      assert.equal(r.refused, true, `expected a refusal: ${JSON.stringify(r)}`);
      assert.equal(r.phase, "EXECUTING", "the phase moved");
      assert.match(r.reason, new RegExp(`pid ${sleeper.pid}`), "the refusal does not name the live pid");
      assert.deepEqual(ev.map((e) => e.type), [], "the refusal wrote to the ledger");
      assert.equal(JSON.parse(readFileSync(path, "utf8")).token, "dead", "a live predecessor's marker was overwritten");
    } finally {
      sleeper.kill("SIGKILL");
      for (let i = 0; i < 100 && !gone(sleeper.pid); i++) await sleep(50);
    }
    const before = m.log.read().length;
    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-lp2-out-"));
    await sv.run();
    const ev = m.log.read().slice(before);
    assert.ok(existsSync(marker), "harness failure — nothing launched once the participant ended");
    assert.ok(at(ev, probeOf(WRITE.id)) >= 0 && at(ev, probeOf(WRITE.id)) < at(ev, isLaunch), "not reconciled before the launch");
  });

  test("LP: a marker from another machine cannot be answered — refused; the same hostname on a new boot is not", async () => {
    const m = crashedLedger("stwin-d7b-host-", WRITE);
    writeFileSync(join(m.repo, "work.txt"), "landed\n");
    const path = join(m.repo, ".stwin", "supervisor.json");
    writeFileSync(path, JSON.stringify({ pid: 4242, host: "elsewhere.invalid#1", token: "x", participantPid: 4243 }));
    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-host-out-"));
    const r = await sv.run();
    assert.equal(r.refused, true, `a foreign marker was treated as dead: ${JSON.stringify(r)}`);
    assert.match(r.reason, /cannot be told/);
    assert.match(r.reason, /supervisor\.json/, "the refusal does not name the file to remove");
    assert.equal(existsSync(marker), false);

    writeFileSync(path, JSON.stringify({ pid: 4242, host: `${hostname()}#1`, token: "x", participantPid: 4243 }));
    const again = supervisorWith(m.log, m.repo, scratch("stwin-d7b-host2-out-"));
    const r2 = await again.sv.run();
    assert.ok(existsSync(again.marker), `a marker from an earlier boot of this host refused the run: ${JSON.stringify(r2)}`);
  });

  test("CH: a ledger whose chain does not verify gets no death and no decision written onto it", async () => {
    const m = crashedLedger("stwin-d7b-ch-", WRITE);
    const file = join(m.repo, ".stwin", "events.jsonl");
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const first = JSON.parse(lines[0]);
    first.payload.goal = "tampered";
    lines[0] = JSON.stringify(first);
    writeFileSync(file, lines.join("\n") + "\n");
    assert.equal(m.log.verifyChain().ok, false, "harness failure — the tamper did not break the chain");

    const { sv, marker } = supervisorWith(m.log, m.repo, scratch("stwin-d7b-ch-out-"));
    const before = readFileSync(file, "utf8");
    const r = await sv.run();
    assert.equal(existsSync(marker), false, `launched over a broken ledger: ${JSON.stringify(r)}`);
    assert.equal(readFileSync(file, "utf8"), before, "the supervisor wrote onto a ledger that does not verify");
    assert.equal(r.refused, true, `expected a refusal: ${JSON.stringify(r)}`);
    assert.match(r.reason, /broken at seq 1/, `the refusal does not name the break: ${r.reason}`);
  });
});
