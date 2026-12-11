// The fencing token was recorded, checked, and presented by nobody.
//
// `append()` has taken an optional `{ fencingToken }` and thrown `StaleWriter`
// on a stale one since the beginning. `test/concurrency.test.js` exercised it
// by passing tokens by hand. No production call site ever did — so the
// split-brain refusal was a mechanism that worked perfectly and was wired to
// nothing, which is this repository's named defect class (CLAUDE.md), recorded
// against itself in STATE.md: "no production call site presents a token; only
// its own tests do. This one has no early-warning test."
//
// This is that test. Every assertion here drives the real CLI: if the wiring is
// removed and only the mechanism remains, these go red and `test/concurrency`
// stays green.
//
// The zombie is real, not simulated. A participant is launched under lease
// generation N, the mission is handed to a successor (N+1), and then the first
// participant's CLI — still holding N in its environment, exactly as `launch()`
// gave it — tries to write.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { Log } from "../../src/log.js";
import { launch, ParticipantRegistry } from "../../src/participant.js";
import { Supervisor } from "../../src/supervise.js";
import { transition } from "../../src/lifecycle.js";
import { fold } from "../../src/state.js";
import { declareBudget } from "../../src/budget.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

const EXIT_SUPERSEDED = 9;

function scaffold() {
  const repo = scratch("stwin-fence-");
  const keyHome = scratch("stwin-fence-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keyHome, { recursive: true, force: true }); } };
}

/** Run the CLI the way `launch()` runs it: same env shape, token included. */
function cli(s, args, extraEnv = {}) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo,
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome, ...extraEnv },
  }, `stwin ${args.slice(0, 2).join(" ")}`);
}

const events = (s) =>
  readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

/** The frontier the ledger itself reports, read the way the runtime reads it. */
const frontierOf = (s) =>
  events(s).filter((e) => e.type === "LeaseAcquired").map((e) => e.payload.fencingToken).pop() ?? 0;

const proposal = (key) => JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: key });

describe("a writer from a superseded lease generation is refused by the ledger", () => {
  test("the zombie's proposal is refused, and the ledger is exactly as long as before", () => {
    const s = scaffold();
    try {
      assert.equal(cli(s, ["start", "do a thing"]).status, 0, "harness failure — mission did not start");
      const gen1 = frontierOf(s);
      assert.equal(gen1, 1, "harness failure — the first lease should be generation 1");

      // The work is handed to someone else. The first participant is not told.
      assert.equal(cli(s, ["resume", "--as", "gpt-5-codex"]).status, 0, "harness failure — resume did not run");
      const gen2 = frontierOf(s);
      assert.ok(gen2 > gen1, `harness failure — resume did not advance the lease (${gen1} -> ${gen2})`);

      const before = events(s).length;
      const zombie = cli(s, ["effect", "propose", proposal("z1")], { STWIN_FENCING_TOKEN: String(gen1) });

      // The distinguishing observable, stated so a healthy run cannot be
      // mistaken for a broken one: the refusal exit code, AND a ledger that did
      // not grow. A refusal that still appended would be the defect wearing a
      // polite message.
      assert.equal(zombie.status, EXIT_SUPERSEDED,
        `a superseded writer must be refused with ${EXIT_SUPERSEDED}, got ${zombie.status}: ${zombie.stderr}`);
      assert.match(zombie.stderr, /lease generation/i);
      assert.equal(events(s).length, before, "the refused write must leave the ledger untouched");
    } finally { s.cleanup(); }
  });

  test("the current generation's writer is not refused — the guard discriminates", () => {
    // The anti-vacuity control. Without it, a CLI that refused *everything*
    // would pass the test above and look like a working fence.
    const s = scaffold();
    try {
      assert.equal(cli(s, ["start", "do a thing"]).status, 0, "harness failure — mission did not start");
      const gen = frontierOf(s);
      const live = cli(s, ["effect", "propose", proposal("ok1")], { STWIN_FENCING_TOKEN: String(gen) });
      assert.equal(live.status, 0, `the holder of the current lease must be able to write: ${live.stderr}`);
      assert.ok(events(s).some((e) => e.type === "EffectProposed"), "the allowed write must be in the ledger");
    } finally { s.cleanup(); }
  });

  test("a malformed token refuses loudly instead of quietly meaning 'no token'", () => {
    // R11's shape, and the reason this fix is not one line. `Number("")` is 0,
    // `Number("x")` is NaN, and `NaN < anything` is false — so a broken token
    // would have sailed through the comparison and the fence would not have
    // failed, it would have ceased to exist.
    const s = scaffold();
    try {
      assert.equal(cli(s, ["start", "do a thing"]).status, 0, "harness failure — mission did not start");
      for (const bad of ["x", "0", "-1", "1.5", "NaN"]) {
        const before = events(s).length;
        const r = cli(s, ["effect", "propose", proposal(`bad-${bad}`)], { STWIN_FENCING_TOKEN: bad });
        assert.notEqual(r.status, 0, `STWIN_FENCING_TOKEN=${bad} must not be treated as a valid lease`);
        assert.equal(events(s).length, before, `STWIN_FENCING_TOKEN=${bad} must not write`);
      }
    } finally { s.cleanup(); }
  });

  test("a human shell with no token is unaffected, because only launch() sets one", () => {
    // Fencing is for processes the supervisor started. An operator answering a
    // question at 3am holds no lease and must not be locked out of their own
    // mission by a mechanism designed to protect it.
    const s = scaffold();
    try {
      assert.equal(cli(s, ["start", "do a thing"]).status, 0, "harness failure — mission did not start");
      assert.equal(cli(s, ["resume", "--as", "gpt-5-codex"]).status, 0, "harness failure — resume did not run");
      const human = cli(s, ["effect", "propose", proposal("h1")]);
      assert.equal(human.status, 0, `an unfenced human write must still work: ${human.stderr}`);
    } finally { s.cleanup(); }
  });

  test("append() refuses a token that is not a number, at its own layer", () => {
    // Found by mutating this fix, not by reasoning about it: deleting the
    // `Number.isFinite` half of append()'s check left every test above green,
    // because the CLI rejects a malformed token earlier. Two layers, two guards
    // (R6) — a caller that is not the CLI (the supervisor, a future SDK) must
    // not be able to disable the fence by presenting rubbish.
    const dir = scratch("stwin-fence-unit-");
    try {
      const log = new Log(dir);
      log.append("LeaseAcquired", { participant: "a", fencingToken: 1 });
      log.append("LeaseAcquired", { participant: "b", fencingToken: 2 });
      const before = log.read().length;
      for (const bad of [NaN, "2", null, Infinity, {}]) {
        assert.throws(() => log.append("SupervisorDecision", { action: "x" }, "runtime", { fencingToken: bad }),
          /StaleWriter|stale/i, `a ${String(bad)} token must be refused, not compared`);
      }
      assert.equal(log.read().length, before, "no refused write may reach the ledger");
      // …and a real token still works, so the guard is not simply "refuse all".
      log.append("SupervisorDecision", { action: "ok" }, "runtime", { fencingToken: 2 });
      assert.equal(log.read().length, before + 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the supervisor hands its lease generation to the participant it launches", () => {
    // Also found by mutation: deleting the STWIN_FENCING_TOKEN line from
    // launch() broke nothing. The transport is the wire — without it every
    // participant writes unfenced and the whole mechanism is decorative again.
    const dir = scratch("stwin-fence-launch-");
    try {
      const out = join(dir, "seen.txt");
      const script = join(dir, "spy.js");
      writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(out)}, String(process.env.STWIN_FENCING_TOKEN));`);
      const adapter = { id: "script", command: process.execPath, args: ["${SCRIPT}"], brief: "env" };
      const { child } = launch(adapter, { repo: dir, missionId: "mi_x", briefText: "", goal: "g", script, fencingToken: 7, stdio: "ignore" });
      // Wait for CONTENT, not for existence.
      //
      // `writeFileSync` creates the file and then fills it, so `existsSync` goes
      // true while the file is still 0 bytes. Under load the reader won that
      // race and the test read `""` — observed inside `npm run product-check`
      // on 2026-08-02, immediately after P3's live-model mission, while five
      // consecutive standalone runs and a run under artificial CPU load were all
      // green.
      //
      // It cried wolf rather than hiding a defect: if `launch()` stopped passing
      // the variable the spy would write the string "undefined", never "". But a
      // harness whose failures get explained away is worse than none (rule 10),
      // and the next real failure here would have been dismissed as "that flaky
      // fencing test".
      const code = spawnSync(process.execPath, ["-e", `
        const { execFileSync } = require("node:child_process");
        const fs = require("node:fs");
        // wait for the spy to finish WRITING, without reaching outside our own tree
        let n = 0;
        while (n++ < 200) {
          try { if (fs.statSync(${JSON.stringify(out)}).size > 0) break; } catch {}
          execFileSync("sleep", ["0.05"]);
        }
      `]);
      assert.equal(code.status, 0, "harness failure — could not wait for the participant");
      child.kill("SIGKILL");

      // Three cases, and they are three different values:
      //   "7"          the token was transported            (healthy)
      //   "undefined"  launch() did not pass it              (the defect)
      //   ""           the spy never wrote                   (HARNESS failure)
      const seen = readFileSync(out, "utf8");
      assert.notEqual(seen, "",
        "harness failure — the spy produced no output, so this run says nothing about the token");
      assert.equal(seen, "7",
        "the participant must inherit the generation it was admitted under");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the wiring is at the funnel, so every writing command is covered at once", () => {
    // Verify at the layer the defect lives at (R6). The defect was not "one
    // command forgot the token" — it was that no command had one. openLog() is
    // the single funnel every writing command already passes through for the
    // chain check; the fence rides the same path, so a command written next
    // year is fenced on the day it is written rather than the day someone
    // remembers to fence it.
    const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    const funnel = src.slice(src.indexOf("function openLog("), src.indexOf("function die("));
    assert.match(funnel, /STWIN_FENCING_TOKEN|presentedFencingToken/,
      "openLog() must be where the token is presented — per-command wiring is how this defect happened");
    assert.match(funnel, /log\.append\s*=/, "the funnel must actually bind the fenced append");
  });
});

describe("a superseded SUPERVISOR cannot still drive the mission", () => {
  // F1 fenced the participant: `launch()` exports STWIN_FENCING_TOKEN and
  // `openLog()` presents it, so every CLI write is fenced at the funnel.
  //
  // The supervisor was not. It builds its own `Log` directly, and while
  // `this.append()` passes the token explicitly, `transition(this.log, …)` calls
  // `log.append` with no token at all (src/lifecycle.js:212). So a superseded
  // supervisor — one whose lease has been taken by a successor — could still
  // append `MissionPhaseChanged` and drive the mission's phase.
  //
  // THREE-CASE OBSERVABLE — the value is (ledger length, error name):
  //   healthy      current generation -> length GROWS, no error
  //   superseded   stale generation   -> length UNCHANGED, StaleWriter naming both gens
  //   crashed      unwritable log     -> length UNCHANGED, but a DIFFERENT error
  // Superseded and crashed both leave the length alone, so the error identity is
  // what separates them — asserting only "it did not grow" would be vacuous.

  test("a stale supervisor's phase transition is refused by the ledger", () => {
    const repo = scratch("stwin-supfence-");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", { id: "mi_F", goal: "g",
      contract: { outcomes: [{ id: "ok", run: "true" }], invariants: [], maxRepairs: 2 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 10, wallClock: "1h" }) });
    log.append("LeaseAcquired", { participant: "a", fencingToken: 1 });
    log.append("LeaseAcquired", { participant: "b", fencingToken: 2 });   // b supersedes a

    // A REAL Supervisor: the fence is installed by the constructor, so
    // `Object.create(Supervisor.prototype)` would test a supervisor that never
    // existed and pass against an unfixed build. Found by watching this test
    // stay red after the fix landed.
    const stale = new Supervisor({ log, repo, registry: new ParticipantRegistry(), stdio: "ignore" });
    stale.fencingToken = 1;   // it still believes it holds generation 1

    // Sampled AFTER construction, deliberately. The Supervisor constructor now
    // seals the mission's toolchain baseline on the ledger, so sampling before it
    // put that one legitimate write inside the window and this test read it as the
    // stale writer extending the ledger. The invariant was never broken — the proxy
    // was measuring the wrong span. This window brackets transition(), which is the
    // call the test is actually about.
    const before = log.read().length;

    let err = null;
    try {
      transition(stale.log, "DRAFT", "PLANNED",
        { state: fold(log.read()), frontier: [] }, "supervisor");
    } catch (e) { err = e; }

    const after = log.read().length;
    assert.equal(after, before,
      `a superseded supervisor extended the ledger by ${after - before} event(s)`);
    assert.ok(err, "the refusal must be raised, not silently swallowed");
    assert.equal(err.name, "StaleWriter",
      `expected StaleWriter (the superseded case), got ${err.name}: ${err.message}`);
  });

  test("the CURRENT supervisor's transition still works — the guard discriminates", () => {
    const repo = scratch("stwin-supfence-ok-");
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", { id: "mi_G", goal: "g",
      contract: { outcomes: [{ id: "ok", run: "true" }], invariants: [], maxRepairs: 2 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 10, wallClock: "1h" }) });
    log.append("LeaseAcquired", { participant: "a", fencingToken: 1 });

    const live = new Supervisor({ log, repo, registry: new ParticipantRegistry(), stdio: "ignore" });
    live.fencingToken = 1;

    const before = log.read().length;
    transition(live.log, "DRAFT", "PLANNED", { state: fold(log.read()), frontier: [] }, "supervisor");
    assert.equal(log.read().length, before + 1, "the current generation must still be able to write");
  });
});

describe("the lease itself cannot be taken back by a stale generation", () => {
  // O6a was recorded as "the first launch is unfenced". Investigated and found
  // NOT REPRODUCIBLE as a control defect: a supervisor genuinely has no
  // generation to present before `admit()` mints one, and the writes it can make
  // in that window are informational (`SupervisorDecision`) — they cannot
  // advance a phase, mint a capability, or move an effect.
  //
  // What actually protects the control path is this: `append()` refuses a
  // `LeaseAcquired` whose payload generation is <= the current head
  // (src/log.js:213). That is the real guard, it had no direct test, and it is
  // the reason O6a is a non-issue. Pinned here so "unfenced pre-lease writes"
  // cannot quietly become "anyone can seize the lease".
  //
  // THREE-CASE OBSERVABLE — (ledger length, error name):
  //   fresh generation  -> length GROWS, no error
  //   stale or equal    -> length UNCHANGED, StaleWriter
  //   crashed           -> length UNCHANGED, a different error
  function seeded(prefix) {
    const repo = scratch(prefix);
    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", { id: "mi_L", goal: "g",
      contract: { outcomes: [{ id: "ok", run: "true" }], invariants: [], maxRepairs: 2 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      budget: declareBudget({ usd: 10, wallClock: "1h" }) });
    log.append("LeaseAcquired", { participant: "a", fencingToken: 1 });
    log.append("LeaseAcquired", { participant: "b", fencingToken: 2 });
    return log;
  }

  test("a stale generation cannot reacquire the lease", () => {
    const log = seeded("stwin-lease-stale-");
    const before = log.read().length;
    let err = null;
    try { log.append("LeaseAcquired", { participant: "a", fencingToken: 1 }); } catch (e) { err = e; }
    assert.equal(log.read().length, before, "a stale supervisor seized the lease");
    assert.equal(err?.name, "StaleWriter", `expected StaleWriter, got ${err?.name}: ${err?.message}`);
  });

  test("an EQUAL generation cannot either — two supervisors must not share one lease", () => {
    // `<` instead of `<=` would let a second supervisor claim the same
    // generation and both believe they hold it.
    const log = seeded("stwin-lease-equal-");
    const before = log.read().length;
    let err = null;
    try { log.append("LeaseAcquired", { participant: "c", fencingToken: 2 }); } catch (e) { err = e; }
    assert.equal(log.read().length, before);
    assert.equal(err?.name, "StaleWriter");
  });

  test("a fresh generation still takes it — the guard discriminates", () => {
    const log = seeded("stwin-lease-fresh-");
    const before = log.read().length;
    log.append("LeaseAcquired", { participant: "c", fencingToken: 3 });
    assert.equal(log.read().length, before + 1, "a legitimate successor must be able to take over");
  });
});
