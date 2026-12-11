/**
 * A CRASHED SUPERVISOR RECONCILES BEFORE IT RELAUNCHES (audit D7).
 *
 * `stwin run` reconciled a dead participant's in-flight effects only when
 * `this.launches > 0` — i.e. only for a participant THIS supervisor process had
 * launched. A supervisor is a process too. When it dies (SIGKILL, power loss,
 * a laptop lid) together with its participant, the ledger holds an effect that
 * STARTED and never resolved, and the next `stwin run` is a fresh process with
 * `launches === 0`. It skipped the block, found the lease still marked alive
 * under the same participant id, did not even re-admit, and launched a new
 * participant into a world it had not looked at — the code's own promise,
 * "Resolve that before anyone else is allowed to touch it", unkept on exactly
 * the crash it was written for.
 *
 * THE DISTINGUISHING OBSERVABLES (rule 4):
 *   - in the ledger the second run writes, the seq of the effect's
 *     `EffectResolved{via:"recovery-probe"}` against the seq of that run's first
 *     `SupervisorDecision{action:"launch"}`: probe BEFORE launch (fixed) vs
 *     probe absent, or after the launch (defect);
 *   - when the probe can only answer UNKNOWN: the second run's exit code (6,
 *     "a human has to answer this") and the marker its participant would write
 *     OUTSIDE the repository — absent (fixed) vs present (defect: launched over
 *     an effect nobody can account for). The phase is QUARANTINED, never
 *     ABANDONED: the refusal is a question, not a verdict on the mission.
 *
 * Two layers (rule 6): the CLI end to end, with a REAL SIGKILL of the
 * `stwin run` process mid-mission (the audit could only simulate this); and the
 * supervisor in-process, so the guard sits where the defect lives.
 *
 * Rule 8: the harness kills only its own child (`stwin run`, by its handle) and
 * that child's participant, by the pid the participant wrote for this test.
 * Nothing is matched by pattern.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync, openSync, closeSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { Supervisor } from "../src/supervise.js";
import { transition } from "../src/lifecycle.js";
import { ParticipantRegistry } from "../src/participant.js";
import { declareBudget } from "../src/budget.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

/** Index of the first event in `ev` matching `pred`, or -1. */
const at = (ev, pred) => ev.findIndex(pred);
const isLaunch = (e) => e.type === "SupervisorDecision" && e.payload.action === "launch";
const probeOf = (id) => (e) => e.type === "EffectResolved" && e.payload.id === id && e.payload.via === "recovery-probe";
const abandonedIn = (ev) => ev.some((e) => e.type === "MissionPhaseChanged" && e.payload.to === "ABANDONED");

// ── the CLI layer: a real SIGKILL of `stwin run` ──────────────────────────

/**
 * A mission whose first `stwin run` will be killed while its participant holds
 * an effect STARTED and unresolved. `kind` picks what the recovery probe can
 * answer: `file.write` (the file is on disk → COMMITTED) or `shell.run`
 * (opaque → UNKNOWN).
 */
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

  // Participant 1: propose (→ EffectStarted, fsync'd by the runtime), perform
  // the effect, tell the harness it is mid-effect, then hang until killed. The
  // pid it writes is the one the harness kills — its own grandchild, by pid.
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
  // Participant 2: proves it was launched by leaving a file OUTSIDE the repo.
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

const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };

/** Run `stwin run` with participant 1, and SIGKILL it once the effect is in flight. */
async function runAndKillMidEffect(m) {
  const logPath = join(m.out, "run1.log");
  const fd = openSync(logPath, "w");
  const child = spawn(process.execPath, [CLI, ...m.runArgs(m.p1)], { cwd: m.dir, env: m.env, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  let exit = null;
  const exited = new Promise((r) => child.on("exit", (code, signal) => { exit = { code, signal }; r(); }));
  for (let i = 0; i < 600 && !existsSync(m.ready) && !exit; i++) await sleep(100);
  const log1 = () => plain(readFileSync(logPath, "utf8"));
  // Rule 5: the participant ran, under THIS supervisor, and its effect started.
  assert.ok(existsSync(m.ready), `harness failure — participant 1 never reached mid-effect (run exit ${JSON.stringify(exit)}):\n${log1()}`);
  assert.equal(exit, null, `harness failure — stwin run ended on its own before the kill:\n${log1()}`);
  const p1 = JSON.parse(readFileSync(m.ready, "utf8"));
  assert.equal(p1.status, 0, `harness failure — effect propose exited ${p1.status}: ${p1.stderr}`);
  assert.ok(p1.id, "harness failure — effect propose printed no effect id");

  child.kill("SIGKILL");                     // our child, by its handle
  await exited;
  assert.equal(exit.signal, "SIGKILL", `harness failure — stwin run was not killed: ${JSON.stringify(exit)}`);
  try { process.kill(p1.pid, "SIGKILL"); } catch { /* already gone */ }   // its participant, by the pid it wrote
  for (let i = 0; i < 100 && !gone(p1.pid); i++) await sleep(50);
  assert.ok(gone(p1.pid), `harness failure — participant 1 (pid ${p1.pid}) survived its kill`);

  const s = fold(m.events());
  const ef = s.effects.get(p1.id);
  assert.equal(ef?.status, "STARTED", `harness failure — the effect is not in flight after the crash: ${ef?.status}`);
  assert.equal(s.participantAlive, true, "harness failure — the crash left no live lease (this is not the D7 shape)");
  return p1.id;
}

describe("D7 · `stwin run` after a supervisor crash", () => {
  test("probes the in-flight effect BEFORE it launches anyone", async () => {
    const m = crashableMission("stwin-d7-cli-ok-", "file.write");
    const id = await runAndKillMidEffect(m);
    const before = m.events().length;

    const r = m.cli(...m.runArgs(m.p2));
    const text = plain(r.stdout) + plain(r.stderr);
    assert.notEqual(r.status, null, `harness failure — the second run was killed (${r.signal}):\n${text}`);
    assert.match(text, /supervising/, `harness failure — the second run never reached the supervisor:\n${text}`);
    assert.ok(existsSync(m.launched2), `harness failure — the second run launched no participant:\n${text}`);

    const ev = m.events().slice(before);
    const probe = at(ev, probeOf(id));
    const launch = at(ev, isLaunch);
    assert.ok(launch >= 0, `harness failure — no launch decision in the second run:\n${text}`);
    assert.ok(probe >= 0, `the second run never reconciled effect ${id} — it launched over an effect that was in flight when the supervisor died`);
    assert.ok(probe < launch,
      `the recovery probe (event ${probe}) came AFTER the launch (event ${launch}) — a participant touched the world before it was reconciled`);
    assert.equal(ev[probe].payload.outcome, "COMMITTED", `the probe misread a landed write: ${JSON.stringify(ev[probe].payload)}`);
  });

  test("refuses to launch while the probe can only answer UNKNOWN — exit 6, QUARANTINED, not ABANDONED", async () => {
    const m = crashableMission("stwin-d7-cli-unk-", "shell.run");
    const id = await runAndKillMidEffect(m);
    const before = m.events().length;

    const r = m.cli(...m.runArgs(m.p2));
    const text = plain(r.stdout) + plain(r.stderr);
    assert.notEqual(r.status, null, `harness failure — the second run was killed (${r.signal}):\n${text}`);
    assert.match(text, /supervising/, `harness failure — the second run never reached the supervisor:\n${text}`);

    const ev = m.events().slice(before);
    const probe = at(ev, probeOf(id));
    assert.ok(probe >= 0, `the second run never probed effect ${id}:\n${text}`);
    assert.equal(ev[probe].payload.outcome, "UNKNOWN", `harness failure — shell.run was expected to be unprobeable: ${JSON.stringify(ev[probe].payload)}`);

    assert.ok(!existsSync(m.launched2), `a participant was launched over an effect nobody can account for:\n${text}`);
    assert.equal(at(ev, isLaunch), -1, "the ledger records a launch over an UNKNOWN effect");
    assert.equal(r.status, 6, `a refusal over an UNKNOWN effect must exit 6, got ${r.status}:\n${text}`);
    assert.match(text, /QUARANTINED/, `the refusal does not say the mission is waiting on a human:\n${text}`);
    assert.match(text, /Did this land\?/, `the refusal does not name the question:\n${text}`);
    assert.equal(fold(m.events()).phase, "QUARANTINED", "the mission is not QUARANTINED");
    assert.equal(abandonedIn(ev), false, "a refusal over an UNKNOWN effect abandoned the mission");

    // And a THIRD run still refuses: the question has not been answered.
    const again = m.cli(...m.runArgs(m.p2));
    assert.notEqual(again.status, null, `harness failure — the third run was killed (${again.signal})`);
    assert.equal(again.status, 6, `the third run did not refuse: ${again.status}\n${plain(again.stdout)}`);
    assert.ok(!existsSync(m.launched2), "the third run launched over the unanswered question");
  });
});

// ── the supervisor layer, in-process ──────────────────────────────────────

/**
 * The ledger a crashed supervisor leaves: EXECUTING, the lease still marked
 * alive (nothing recorded the death — the recorder died too), and one effect
 * STARTED with no resolution.
 */
function crashedLedger(prefix, effect) {
  const repo = scratch(prefix);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_D7", goal: "make done.txt exist",
    contract: { outcomes: [{ id: "ok", run: "test -f done.txt" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    budget: declareBudget({ usd: 50, wallClock: "1h" }),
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

describe("D7 · the supervisor reconciles a predecessor's in-flight effect before its first launch", () => {
  test("a probeable effect is resolved, and only then is a participant launched", async () => {
    const m = crashedLedger("stwin-d7-sup-ok-", {
      id: "ef_d7_write", kind: "file.write", target: { path: "work.txt" },
      probe: { type: "file_exists", path: "work.txt" }, reversibility: "REVERSIBLE",
    });
    writeFileSync(join(m.repo, "work.txt"), "landed\n");
    const out = scratch("stwin-d7-sup-ok-out-");
    const before = m.log.read().length;
    assert.equal(fold(m.log.read()).effects.get("ef_d7_write").status, "STARTED", "harness failure — the effect is not in flight");

    const { sv, marker } = supervisorWith(m.log, m.repo, out);
    const r = await sv.run();
    assert.ok(existsSync(marker), `harness failure — no participant was launched: ${JSON.stringify(r)}`);

    const ev = m.log.read().slice(before);
    const probe = at(ev, probeOf("ef_d7_write"));
    const launch = at(ev, isLaunch);
    assert.ok(launch >= 0, `harness failure — no launch decision: ${JSON.stringify(r)}`);
    assert.ok(probe >= 0, "the supervisor launched without ever reconciling the in-flight effect");
    assert.ok(probe < launch, `the recovery probe (event ${probe}) came after the launch (event ${launch})`);
    assert.equal(ev[probe].payload.outcome, "COMMITTED");
    // The death the crash could not record is recorded, by the supervisor, and
    // before the probe: RECOVERING is only legal over a dead participant.
    const died = at(ev, (e) => e.type === "ParticipantDied");
    assert.ok(died >= 0 && died < probe, "the predecessor's death was not recorded before the probe");
    assert.equal(ev[died].payload.clean, false, "an unrecorded end is a crash, not a clean handover");
  });

  test("an UNKNOWN probe stops the run before any launch — QUARANTINED, not ABANDONED", async () => {
    const m = crashedLedger("stwin-d7-sup-unk-", {
      id: "ef_d7_shell", kind: "shell.run", target: { command: "echo d7" },
      probe: { type: "none" }, reversibility: "IRREVERSIBLE",
    });
    const out = scratch("stwin-d7-sup-unk-out-");
    const before = m.log.read().length;

    const { sv, marker } = supervisorWith(m.log, m.repo, out);
    const r = await sv.run();
    const ev = m.log.read().slice(before);
    assert.ok(at(ev, probeOf("ef_d7_shell")) >= 0, `the in-flight effect was never probed: ${JSON.stringify(r)}`);

    assert.equal(r.launches, 0, `a participant was launched over an UNKNOWN effect: ${JSON.stringify(r)}`);
    assert.ok(!existsSync(marker), "a participant ran over an UNKNOWN effect");
    assert.equal(at(ev, isLaunch), -1, "the ledger records a launch over an UNKNOWN effect");
    assert.equal(r.phase, "QUARANTINED", `expected QUARANTINED, got ${JSON.stringify(r)}`);
    assert.equal(fold(m.log.read()).phase, "QUARANTINED");
    assert.equal(abandonedIn(ev), false, "a refusal over an UNKNOWN effect abandoned the mission");
  });

  test("CONTROL: a live lease with nothing in flight is not declared dead", async () => {
    // `stwin start` acquires a lease, so `participantAlive` with no STARTED
    // effect is the ORDINARY first `stwin run`. Reconciling there would put
    // every first run through RECOVERING and record a crash that never happened.
    const m = crashedLedger("stwin-d7-sup-ctl-", {
      id: "ef_d7_done", kind: "file.write", target: { path: "work.txt" },
      probe: { type: "file_exists", path: "work.txt" }, reversibility: "REVERSIBLE",
    });
    writeFileSync(join(m.repo, "work.txt"), "landed\n");
    m.log.append("EffectResolved", { id: "ef_d7_done", outcome: "COMMITTED", evidence: "test", via: "inline-probe" });
    const out = scratch("stwin-d7-sup-ctl-out-");
    const before = m.log.read().length;

    const { sv, marker } = supervisorWith(m.log, m.repo, out);
    const r = await sv.run();
    assert.ok(existsSync(marker), `harness failure — no participant was launched: ${JSON.stringify(r)}`);
    const ev = m.log.read().slice(before);
    const launch = at(ev, isLaunch);
    const preLaunch = ev.slice(0, launch);
    assert.equal(preLaunch.some((e) => e.type === "ParticipantDied"), false,
      "a live lease with nothing in flight was declared dead before the first launch");
    assert.equal(preLaunch.some((e) => e.type === "MissionPhaseChanged" && e.payload.to === "RECOVERING"), false,
      "an ordinary first run was put through RECOVERING");
  });
});
