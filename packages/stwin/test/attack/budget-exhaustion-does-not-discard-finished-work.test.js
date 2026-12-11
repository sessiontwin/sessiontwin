/**
 * THE BUDGET RAN OUT ON THE LAUNCH THAT FINISHED THE WORK, AND THE WORK WAS
 * THROWN AWAY.
 *
 * Same defect as the launch cap (see the-last-allowed-launch-was-never-graded),
 * in the branch right above it. Verification runs at the top of the NEXT
 * iteration, in the `this.launches > 0` block. The budget check sits ABOVE that
 * block and returns out of the loop — so a participant that satisfied the
 * contract on the launch that spent the last of the budget is abandoned with
 * its committed work never graded.
 *
 * Budget forbids another LAUNCH. It says nothing about work already on disk.
 * Grading at the ceiling launches nobody and costs one verification; refusing to
 * grade costs the night — and a night that did the work and reported ABANDONED
 * is the worst outcome an unattended run can produce.
 *
 * The fixture participant does not report cost, so the budget cannot be spent by
 * running it. This drives the exact timing deterministically instead: the moment
 * the first launch finishes, an exhausting BudgetConsumed is appended, so the
 * NEXT iteration's budget check fails — after the work is committed, before it
 * is graded.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "..", "fixtures", "participant.js");
const STWIN_BIN = join(HERE, "..", "..", "bin", "stwin.js");
const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const CONTRACT = {
  outcomes: [
    { id: "work-exists", run: "grep -q done work.txt" },
    { id: "no-marker", assert: "grep_count", path: ".", pattern: "BROKEN", max: 0 },
  ],
  invariants: [], maxRepairs: 2,
};
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
  { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
]};

function scaffold(mode = "good") {
  const repo = mkdtempSync(join(tmpdir(), "stwin-budget-"));
  made.push(repo);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_BUD", goal: "produce work.txt without the marker",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 10, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [FIXTURE], brief: "env",
      env: { STWIN_BIN, STWIN_FIXTURE_MODE: mode, STWIN_KEY_HOME: join(repo, ".keys") } },
  ]);
  return { repo, log, registry, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

/** Exhaust the budget exactly once, the moment the first launch finishes. */
function exhaustAfterFirstLaunch(s) {
  let spent = false;
  return (e) => {
    if (spent) return;
    if (e && e.action === "participant-finished") {
      spent = true;
      s.log.append("BudgetConsumed", { usd: 999, tokens: null, note: "test: exhaust after launch 1" });
    }
  };
}

describe("budget exhaustion at the ceiling still grades the finished work", () => {
  test("work done on the launch that spent the budget is verified, not discarded", async () => {
    const s = scaffold();
    const out = await new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
      pollMs: 25, stallMs: 3000, maxWaitMs: 800, stdio: "ignore", maxLaunches: 6,
      onEvent: exhaustAfterFirstLaunch(s),
    }).run();
    assert.equal(out.phase, "COMPLETED",
      `the contract was satisfied before the budget ran out and the mission ended ${out.phase}`);
  });

  test("and the ledger shows it was graded — VERIFYING was entered", async () => {
    const s = scaffold();
    await new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
      pollMs: 25, stallMs: 3000, maxWaitMs: 800, stdio: "ignore", maxLaunches: 6,
      onEvent: exhaustAfterFirstLaunch(s),
    }).run();
    const phases = s.log.read().filter((e) => e.type === "MissionPhaseChanged").map((e) => e.payload.to);
    assert.ok(phases.includes("VERIFYING"), `never graded: ${phases.join(" → ")}`);
  });
});

describe("budget is still a real limit", () => {
  test("budget exhausted after a launch that did NOT satisfy the contract still ABANDONS", async () => {
    // The case that separates "grade, complete if done" from "grade, complete
    // regardless": the work is graded at the ceiling and FAILS, so the mission
    // must abandon — not report COMPLETED on unfinished work.
    const s = scaffold("no-progress");
    const out = await new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
      pollMs: 25, stallMs: 3000, maxWaitMs: 800, stdio: "ignore", maxLaunches: 6,
      onEvent: exhaustAfterFirstLaunch(s),
    }).run();
    assert.equal(out.phase, "ABANDONED",
      "unfinished work graded at the budget ceiling must not be reported COMPLETED");
  });

  test("an exhausted budget with NO finished work still ABANDONS", async () => {
    // Exhaust before the first launch even starts: launches===0 at the check,
    // so there is nothing to grade and abandoning is correct.
    const s = scaffold();
    s.log.append("BudgetConsumed", { usd: 999, tokens: null, note: "test: exhausted from the start" });
    const out = await new Supervisor({
      log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
      pollMs: 25, stallMs: 3000, maxWaitMs: 800, stdio: "ignore", maxLaunches: 6,
    }).run();
    assert.equal(out.phase, "ABANDONED");
    assert.match(out.reason, /budget/, `abandon must name the budget: ${out.reason}`);
  });
})
