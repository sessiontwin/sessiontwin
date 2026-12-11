/**
 * A LIVE MODEL FIXED THE BUG, COMMITTED IT, AND THE RUNTIME NEVER LOOKED.
 *
 * Measured 2026-08-25, `bash test/live.sh js`, a real Claude against a real
 * repository. The ledger:
 *
 *     launch 1  moved=true  → VerificationVerdict FAIL
 *     launch 2  moved=true  → VerificationVerdict FAIL
 *     launch 3  moved=true  → MissionPhaseChanged ABANDONED
 *
 *     PLANNED → EXECUTING → RECOVERING → EXECUTING → VERIFYING → REPAIRING →
 *     EXECUTING → RECOVERING → EXECUTING → VERIFYING → REPAIRING → EXECUTING →
 *     ABANDONED
 *
 * No VERIFYING before that last arrow. And `npm test` at the resulting HEAD:
 * `# tests 1 # pass 1`. The agent had made the fix AND repaired a broken test
 * script in the scaffold, committed both, exited 0 — and the mission is
 * recorded ABANDONED, reason "launch cap".
 *
 * WHY IT HAPPENS. Verification runs at the TOP of the next iteration, in the
 * `this.launches > 0` block, just before the next launch. Launches 1 and 2 were
 * graded by iterations 2 and 3. The cap check sits far above that block and
 * returns out of the loop, so iteration 4 abandoned before reaching it. The
 * cap therefore grades every launch except the last one — and the last one is
 * the likeliest to succeed, because each attempt builds on the one before.
 *
 * WHAT THE CAP IS FOR. It bounds how many times a participant may be LAUNCHED.
 * It is not a statement about the work already on disk. Reading it as one makes
 * the runtime destroy exactly the outcome it was run to produce, and report the
 * opposite to whoever reads the morning report.
 *
 * This is the four-verdicts rule again, in the most expensive place it can be
 * broken: a mission that was never graded is being reported as one that failed.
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

const CONTRACT = {
  outcomes: [
    { id: "work-exists", run: "grep -q done work.txt" },
    { id: "no-marker", assert: "grep_count", path: ".", pattern: "BROKEN", max: 0 },
  ],
  invariants: [],
  maxRepairs: 2,
};
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
  { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
]};

function scaffold(mode, contract = CONTRACT) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-cap-"));
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_CAP", goal: "produce work.txt without the marker",
    contract, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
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

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
  pollMs: 25, stallMs: 2000, maxWaitMs: 400, stdio: "ignore", ...over,
});

const phases = (s) => s.log.read().filter((e) => e.type === "MissionPhaseChanged").map((e) => e.payload.to);
const launches = (s) => s.log.read().filter((e) => e.type === "ParticipantLaunchResult").length;

describe("THE DEFECT — the cap graded every launch but the last", () => {
  test("work done on the FINAL allowed launch is verified, not thrown away", async () => {
    const s = scaffold("good");
    try {
      const out = await sup(s, { maxLaunches: 1 }).run();
      assert.equal(
        out.phase, "COMPLETED",
        `the participant satisfied the contract on its only allowed launch and the mission ended ${out.phase}`,
      );
    } finally { s.cleanup(); }
  });

  test("and the ledger shows it was actually graded, not just relabelled", async () => {
    const s = scaffold("good");
    try {
      await sup(s, { maxLaunches: 1 }).run();
      assert.ok(
        phases(s).includes("VERIFYING"),
        `the mission reached a terminal phase without ever entering VERIFYING: ${phases(s).join(" → ")}`,
      );
      assert.ok(s.log.read().some((e) => e.type === "VerificationVerdict"), "no verdict was ever produced");
    } finally { s.cleanup(); }
  });
});

describe("the cap is still a cap", () => {
  test("it does not buy an extra launch", async () => {
    const s = scaffold("good");
    try {
      await sup(s, { maxLaunches: 1 }).run();
      assert.equal(launches(s), 1, "verifying at the cap must not launch the participant again");
    } finally { s.cleanup(); }
  });

  test("a participant that never satisfies the contract still ABANDONS", async () => {
    const s = scaffold("no-progress");
    try {
      const out = await sup(s, { maxLaunches: 2 }).run();
      assert.equal(out.phase, "ABANDONED", "grading at the cap must not turn a real failure into a pass");
      assert.ok(launches(s) <= 2, `the cap was exceeded: ${launches(s)} launches`);
    } finally { s.cleanup(); }
  });

  test("an inert participant is stopped by the INERT limit, before the cap — and says so", async () => {
    /* Not a cap abandon at all, and asserting it was is how the first version
     * of this test was wrong. A participant that records nothing is refused by
     * a different, earlier rule, and the reason must name THAT mechanism —
     * otherwise the reader raises the launch cap and nothing changes. */
    const s = scaffold("no-progress");
    try {
      await sup(s, { maxLaunches: 6 }).run();
      const term = s.log.read().filter((e) => e.type === "MissionPhaseChanged").pop().payload;
      assert.equal(term.to, "ABANDONED");
      assert.match(
        term.reason || "",
        /without declaring an effect|moving HEAD/,
        `the reason names no mechanism: ${term.reason}`,
      );
    } finally { s.cleanup(); }
  });

  test("a cap abandon says what the verdict was, not only that a counter ran out", async () => {
    /* A participant that works every launch against a contract it can never
     * satisfy: each attempt verifies and FAILS, so the mission really does
     * reach the cap. "launch cap reached (2)" alone sends the reader to raise
     * the cap; the verdict is what tells them raising it would not help. */
    const UNSATISFIABLE = {
      outcomes: [{ id: "never", run: "test -f a-file-no-participant-writes.txt" }],
      invariants: [], maxRepairs: 4,
    };
    const s = scaffold("good", UNSATISFIABLE);
    try {
      const out = await sup(s, { maxLaunches: 2 }).run();
      assert.equal(out.phase, "ABANDONED");
      const term = s.log.read().filter((e) => e.type === "MissionPhaseChanged").pop().payload;
      assert.match(term.reason || "", /launch cap/, `the cap is not named: ${term.reason}`);
      assert.ok(
        (term.reason || "").length > "launch cap reached (2)".length,
        `the reason carries no verdict: ${term.reason}`,
      );
      assert.equal(launches(s), 2, `the cap was not respected: ${launches(s)} launches`);
    } finally { s.cleanup(); }
  });
});
