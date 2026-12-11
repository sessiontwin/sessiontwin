/**
 * A PRECONDITION REFUSAL IS NOT TERMINAL (D11).
 *
 * Measured on a stranger's first walk (open-source dossier, 2026-10-19):
 *
 *   stwin run                                   ✗ ABANDONED — no participant could be handed the mission   (exit 7)
 *   STWIN_ALLOW_SAME_UID_PARTICIPANT=1 … run    ✗ ABANDONED — terminal                                    (exit 7)
 *
 * Nothing had been launched, spent or touched. The mission was thrown away for a
 * fact about the machine that one environment variable fixes, and fixing it
 * bought nothing — the only way on was `stwin start` again.
 *
 * Now: a run that refuses BEFORE ANY LAUNCH because every participant was
 * skipped for a named, fixable reason exits non-zero (12) and leaves the
 * mission's phase exactly where it was. A re-run with the precondition met
 * launches the participant.
 *
 * THE DISTINGUISHING OBSERVABLES (rule 4):
 *   - the phase after the refused run: EXECUTING (fixed) vs ABANDONED (defect);
 *   - the exit code of the refused run: 12 (fixed) vs 7 (defect);
 *   - the marker the participant writes OUTSIDE the repository on the re-run:
 *     present (fixed) vs absent (defect — the re-run met a terminal mission).
 *
 * Two layers (rule 6): the supervisor's own return and ledger, in-process; and
 * the CLI end to end, through the isolation opt-in the plan names.
 *
 * CONTROL: a mission that has already launched in this run, and then runs out
 * of participants, still abandons — D11 is about a mission nothing has touched,
 * not a licence to never abandon. And a mission whose participant FAILS THE
 * COMPREHENSION GATE still abandons, alone or beside a precondition skip: D11
 * is about the machine, not about a participant the gate refused.
 *
 * `MORNING_HOME` in `cliMission()` is load-bearing, not a leftover (D15
 * allowlist, tools/release/private-patterns.json): the runtime reads that exact
 * name from its own environment and mkdirs + chmods it 0700 on launch
 * (`hardenRuntimeSecretDirs`). Measured 2026-10-20: with it renamed to a neutral
 * variable and an ambient `MORNING_HOME` outside the scratch tree, the re-run
 * created that directory — the harness reaching outside its own tree (rule 8).
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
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

// ── the supervisor layer ──────────────────────────────────────────────────

/** A real ledger, parked in EXECUTING, with nothing launched. */
function executingLedger() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-d11-sup-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_D11", goal: "make done.txt exist",
    contract: { outcomes: [{ id: "ok", run: "test -f done.txt" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());
  return { repo, log, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

/** A supervisor whose only participant is `script` with no --script: skipped by
 *  `launchable`, a precondition that `--script` fixes. */
function supervisorWithNoLaunchableParticipant(log, repo) {
  return new Supervisor({
    log, repo, stdio: "ignore", maxLaunches: 12,
    registry: new ParticipantRegistry([{ id: "script", command: "node", args: ["${SCRIPT}"] }]),
    failover: ["script"], script: undefined,
  });
}

const abandoned = (log) => log.read().some((e) => e.type === "MissionPhaseChanged" && e.payload.to === "ABANDONED");

describe("the supervisor does not abandon a mission over an unmet precondition", () => {
  test("refused before any launch → phase unchanged, refusal recorded, no ABANDONED", async () => {
    const m = executingLedger();
    try {
      const sv = supervisorWithNoLaunchableParticipant(m.log, m.repo);
      const out = await sv.run();
      // Prove the refusal path was reached, not some earlier exit.
      assert.equal(out.launches, 0, "harness failure — something was launched");
      assert.ok(out.skips?.some((s) => s.id === "script" && /--script|REPL|program/.test(s.reason)),
        `harness failure — this is not the launchable() precondition: ${JSON.stringify(out)}`);

      assert.equal(out.refused, true, `the run did not report a precondition refusal: ${JSON.stringify(out)}`);
      assert.equal(out.phase, "EXECUTING", `the refusal moved the phase to ${out.phase}`);
      assert.equal(fold(m.log.read()).phase, "EXECUTING", "the LEDGER's phase moved");
      assert.equal(abandoned(m.log), false, "a precondition refusal was recorded as * → ABANDONED");
      const refusal = m.log.read().find((e) => e.type === "SupervisorDecision" && e.payload.action === "refuse-precondition");
      assert.ok(refusal, "the refusal must be on the ledger, not only on the terminal");
      assert.match(refusal.payload.reason, /no participant could be handed the mission: script:/,
        "the ledger keeps the complete reason — evidence is not summarised");
    } finally { m.cleanup(); }
  });

  test("and the same mission proceeds once the precondition is met", async () => {
    const m = executingLedger();
    const out = mkdtempSync(join(tmpdir(), "stwin-d11-sup-out-"));
    const marker = join(out, "participant-ran");
    try {
      const first = await supervisorWithNoLaunchableParticipant(m.log, m.repo).run();
      assert.equal(first.refused, true, `harness failure — the first run did not refuse: ${JSON.stringify(first)}`);

      const script = join(out, "p.mjs");
      writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
      const sv = new Supervisor({
        log: m.log, repo: m.repo, stdio: "ignore", maxLaunches: 1,
        registry: new ParticipantRegistry([{ id: "script", command: "node", args: ["${SCRIPT}"] }]),
        failover: ["script"], script,
      });
      const second = await sv.run();
      assert.ok(second.launches >= 1, `the re-run did not launch anyone: ${JSON.stringify(second)}`);
      assert.ok(existsSync(marker), `the re-run did not launch the participant: ${JSON.stringify(second)}`);
    } finally { m.cleanup(); rmSync(out, { recursive: true, force: true }); }
  });

  test("CONTROL: after a launch in this run, running out of participants still abandons", async () => {
    const m = executingLedger();
    try {
      const sv = supervisorWithNoLaunchableParticipant(m.log, m.repo);
      // The supervisor has launched once already in this run. Nothing else
      // differs from the first test.
      sv.launches = 1;
      const out = await sv.run();
      assert.equal(out.phase, "ABANDONED", `a mission with a launch behind it was not abandoned: ${JSON.stringify(out)}`);
      assert.notEqual(out.refused, true, "a post-launch exhaustion was reported as a precondition refusal");
      assert.equal(abandoned(m.log), true, "the ledger does not record the abandon");
    } finally { m.cleanup(); }
  });

  // ── CONTROL: a comprehension-gate failure still abandons ────────────────
  //
  // D11 widened exactly one path: every participant SKIPPED for a fixable
  // reason, none refused by the gate, nothing launched. A gate failure is about
  // the participant, not the machine, and must still end the mission. These two
  // pin that the W2.7 change did not widen the non-terminal path to cover it.
  //
  // The gate's VERDICT is stubbed on the instance: today's `admit()` answers its
  // own questions with the answer key (src/supervise.js, `gradeGate(qs,
  // qs.map((q) => q.accept[0]))`), so no ledger can make it fail. What is under
  // test is `run()`'s routing of a failure, which is the code D11 touched.
  //
  // THE DISTINGUISHING OBSERVABLE: `out.phase` — ABANDONED (correct) vs
  // EXECUTING with `refused: true` (a gate failure routed to refuse-precondition).
  // Two shapes, because the two ways to widen the path differ: dropping the
  // `gateFailed.length === 0` term is only visible when a precondition skip
  // sits beside the gate failure (`lastSkips` is otherwise empty and the
  // fall-through abandons anyway); treating a gate failure AS a precondition is
  // visible with the gate-failing participant alone.

  /** A supervisor whose `gated` participant is launchable and fails the gate.
   *  Not `script`: the ledger already holds `script` with an acknowledged
   *  handover, and a participant already holding the lease is never re-admitted,
   *  so the gate would not be consulted at all (measured: it launched). */
  function supervisorWhoseGateFails(log, repo, out, extra = []) {
    const marker = join(out, "participant-ran");
    const script = join(out, "p.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
    const sv = new Supervisor({
      log, repo, stdio: "ignore", maxLaunches: 12,
      registry: new ParticipantRegistry([{ id: "gated", command: "node", args: ["${SCRIPT}"] }, ...extra]),
      failover: ["gated", ...extra.map((p) => p.id)], script,
    });
    const gated = [];
    sv.admit = (adapter) => { gated.push(adapter.id); return false; };
    return { sv, gated, marker };
  }

  const gateRefusalOnLedger = (log) => log.read().some((e) => e.type === "SupervisorDecision"
    && e.payload.action === "withhold-capability" && e.payload.reason === "comprehension gate failed"
    && e.payload.participant === "gated");
  const refusedPrecondition = (log) => log.read().some((e) => e.type === "SupervisorDecision"
    && e.payload.action === "refuse-precondition");

  test("CONTROL: the only participant fails the comprehension gate → still ABANDONED", async () => {
    const m = executingLedger();
    const out = mkdtempSync(join(tmpdir(), "stwin-d11-gate-"));
    try {
      const { sv, gated, marker } = supervisorWhoseGateFails(m.log, m.repo, out);
      const r = await sv.run();
      // Rule 5: the gate path was reached — the participant got past every
      // precondition and was refused by the gate, not skipped before it.
      assert.deepEqual(gated, ["gated"], `harness failure — the gate was not consulted: ${JSON.stringify(r)}`);
      assert.ok(gateRefusalOnLedger(m.log), `harness failure — no gate refusal on the ledger: ${JSON.stringify(r)}`);
      assert.equal(r.launches, 0, `harness failure — something was launched: ${JSON.stringify(r)}`);
      assert.ok(!existsSync(marker), "harness failure — the gate-refused participant ran");

      assert.equal(r.phase, "ABANDONED", `a comprehension-gate failure did not abandon: ${JSON.stringify(r)}`);
      assert.notEqual(r.refused, true, "a comprehension-gate failure was reported as a precondition refusal");
      assert.equal(fold(m.log.read()).phase, "ABANDONED", "the LEDGER's phase is not ABANDONED");
      assert.equal(abandoned(m.log), true, "the ledger does not record * → ABANDONED");
      assert.equal(refusedPrecondition(m.log), false, "a gate failure was recorded as refuse-precondition");
    } finally { m.cleanup(); rmSync(out, { recursive: true, force: true }); }
  });

  test("CONTROL: a gate failure beside a precondition skip → still ABANDONED, not refused", async () => {
    const m = executingLedger();
    const out = mkdtempSync(join(tmpdir(), "stwin-d11-gate-"));
    try {
      // The second participant is skipped for a named, fixable reason — the
      // exact shape D11 refuses on — so only the gate failure separates this
      // run from a precondition refusal.
      // `available()` reads `requires`, not `command`: a precondition named in
      // the participant's own declaration, exactly as a real adapter names it.
      const absent = { id: "absent", command: "stwin-d11-no-such-binary", requires: ["stwin-d11-no-such-binary"] };
      const { sv, gated, marker } = supervisorWhoseGateFails(m.log, m.repo, out, [absent]);
      const r = await sv.run();
      assert.deepEqual(gated, ["gated"], `harness failure — the gate was not consulted: ${JSON.stringify(r)}`);
      assert.ok(gateRefusalOnLedger(m.log), `harness failure — no gate refusal on the ledger: ${JSON.stringify(r)}`);
      assert.ok(r.skips?.some((s) => s.id === "absent" && /not on PATH/.test(s.reason)),
        `harness failure — the second participant was not skipped as a precondition: ${JSON.stringify(r)}`);
      assert.equal(r.launches, 0, `harness failure — something was launched: ${JSON.stringify(r)}`);
      assert.ok(!existsSync(marker), "harness failure — the gate-refused participant ran");

      assert.equal(r.phase, "ABANDONED", `a gate failure beside a precondition skip did not abandon: ${JSON.stringify(r)}`);
      assert.notEqual(r.refused, true, "a gate failure beside a precondition skip was reported as a precondition refusal");
      assert.equal(fold(m.log.read()).phase, "ABANDONED", "the LEDGER's phase is not ABANDONED");
      assert.equal(refusedPrecondition(m.log), false, "a gate failure was recorded as refuse-precondition");
    } finally { m.cleanup(); rmSync(out, { recursive: true, force: true }); }
  });
});

// ── the CLI layer, through the isolation opt-in ───────────────────────────

function cliMission(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const keys = scratch(prefix + "keys-");
  const outDir = scratch(prefix + "out-");
  const marker = join(outDir, "participant-ran");
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(dir, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  // The participant proves it ran by leaving a file OUTSIDE the repository.
  const script = join(outDir, "p.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran\\n");\n`);
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const base = { HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1", MORNING_HOME: join(home, ".morning") };
  // Without the opt-in: isolation is required (the production default) and no
  // participant user resolves, so every launch is refused before it starts.
  const blocked = scrubbedStwinEnv({
    ...base,
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "", STWIN_PARTICIPANT_SAME_UID: "",
    STWIN_PARTICIPANT_USER: "", STWIN_REQUIRE_PARTICIPANT_ISOLATION: "",
    STWIN_DEFAULT_PARTICIPANT_USER: "stwin-agent-that-does-not-exist",
  });
  // With it: the documented same-uid opt-in.
  const optedIn = scrubbedStwinEnv({
    ...base, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1",
  });
  const cli = (env, ...args) => spawnSync(process.execPath, [CLI, ...args],
    { cwd: dir, encoding: "utf8", env, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
  const started = cli(optedIn, "start", "make done.txt", "--budget-wall", "8h");
  assert.equal(started.status, 0, `harness failure — stwin start exited ${started.status}: ${plain(started.stderr)}`);

  const run = (env) => cli(env, "run", "--failover", "script", "--script", script, "--max-launches", "1");
  const events = () => readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8")
    .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { dir, marker, cli, run, events, blocked, optedIn };
}

describe("`stwin run` without the isolation opt-in does not end the mission", () => {
  test("refused run → exit 12, phase still EXECUTING; re-run with the opt-in → the participant launches", () => {
    const m = cliMission("stwin-d11-cli-");

    const first = m.run(m.blocked);
    const firstOut = plain(first.stdout) + plain(first.stderr);
    // Rule 5: the CLI ran, and this is the isolation refusal, not some other one.
    assert.notEqual(first.status, null, `harness failure — the run was killed (${first.signal}):\n${firstOut}`);
    assert.match(firstOut, /supervising/, `harness failure — the run never reached the supervisor:\n${firstOut}`);
    assert.match(firstOut, /isolation/i, `harness failure — this is not the isolation refusal:\n${firstOut}`);
    assert.ok(!existsSync(m.marker), `harness failure — the participant ran without the opt-in:\n${firstOut}`);

    assert.equal(first.status, 12, `a precondition refusal must exit 12, got ${first.status}:\n${firstOut}`);
    assert.match(firstOut, /refused before any launch — no participant could be handed the mission/, firstOut);
    assert.match(firstOut, /the mission is still EXECUTING — nothing was abandoned/, firstOut);
    assert.doesNotMatch(firstOut, /ABANDONED/, `the refused run still printed ABANDONED:\n${firstOut}`);
    assert.equal(fold(m.events()).phase, "EXECUTING", "the refused run moved the mission's phase");
    assert.equal(m.events().some((e) => e.type === "MissionPhaseChanged" && e.payload.to === "ABANDONED"), false,
      "the refused run recorded * → ABANDONED");

    const status = m.cli(m.optedIn, "status");
    assert.equal(status.status, 0, `harness failure — stwin status exited ${status.status}: ${plain(status.stderr)}`);
    assert.match(plain(status.stdout), /EXECUTING/, `stwin status does not show the mission live:\n${plain(status.stdout)}`);

    const again = m.run(m.optedIn);
    const againOut = plain(again.stdout) + plain(again.stderr);
    assert.notEqual(again.status, null, `harness failure — the re-run was killed (${again.signal}):\n${againOut}`);
    assert.doesNotMatch(againOut, /ABANDONED — terminal/, `the re-run met a terminal mission:\n${againOut}`);
    assert.ok(existsSync(m.marker), `with the opt-in, the re-run did not launch the participant:\n${againOut}`);
    assert.equal(m.events().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "launch").length, 1,
      "the re-run did not record exactly one launch");
  });
});
