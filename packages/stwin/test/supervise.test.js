// The supervisor is the difference between a runtime and "leave at 7PM".
// Every test here is a night that would otherwise have ended badly.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "./helpers/spawn.js";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { Supervisor } from "../src/supervise.js";
import { ParticipantRegistry, expand, UnknownParticipant, available, DEFAULT_ADAPTERS } from "../src/participant.js";
import { transition } from "../src/lifecycle.js";
import { declareBudget } from "../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_BIN = join(HERE, "..", "bin", "stwin.js");
const FIXTURE = join(HERE, "fixtures", "participant.js");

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
  { id: "gated-deploy", decision: "REQUIRE_APPROVAL", when: { kind: { eq: "deploy" } }, reason: "deploys need a human" },
  { id: "allow-mail", decision: "ALLOW", when: { kind: { eq: "email.send" } } },
]};

/**
 * A home of the test's own, for everything that resolves `~/.stwin/keys`.
 *
 * A mission mints a capability key and a sidecar (src/keys.js) and the Log
 * resolves `~/.stwin/keys/ledger-hmac` (src/log.js). `STWIN_KEY_HOME` cannot
 * fence that from here: the runtime strips it from an adapter's env
 * (src/participant-isolate.js, PARTICIPANT_FORBIDDEN_ENV and
 * RUNTIME_CONTROLLED_ENV), so it never reached the child, and every supervised
 * test wrote its key pair into the real `$HOME/.stwin/keys` of whoever ran the
 * suite. `HOME` is not on either list, so it survives the strip; the child's
 * `stwin` resolves both stores through it, and this process's Log is given the
 * same home so both sides sign the ledger with one key.
 * Measured by test/a-supervised-test-mints-no-key-in-home.test.js.
 */
function fenceHome(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

/** A real git repo with a real mission, in EXECUTING, ready to be supervised. */
function scaffold(mode, { decisionMs } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-sup-"));
  const home = fenceHome("stwin-sup-home-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"), { home });
  log.append("MissionCreated", {
    id: "mi_TEST", goal: "produce work.txt without the marker",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [FIXTURE], brief: "env",
      env: {
        STWIN_BIN, STWIN_FIXTURE_MODE: mode,
        // Not STWIN_KEY_HOME: the runtime strips that name from an adapter's
        // env, so it never reached the child. HOME survives the strip — see
        // fenceHome() above.
        HOME: home,
        // Per-participant, not per-process: an env var set on `process` is
        // shared by every test running concurrently, and the resulting failure
        // looks exactly like a product bug.
        ...(decisionMs ? { STWIN_DECISION_MS: String(decisionMs) } : {}),
      } },
  ]);
  return { repo, log, registry, cleanup: () => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  } };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
  pollMs: 25, stallMs: 2000, maxLaunches: 6, maxWaitMs: 400, stdio: "ignore", ...over,
});

describe("the participant registry keeps the runtime model-agnostic", () => {
  test("the defaults cover the harnesses people actually run", () => {
    const ids = new ParticipantRegistry().ids();
    for (const id of ["claude-code", "codex", "gemini-cli"]) assert.ok(ids.includes(id), `missing ${id}`);
  });

  test("failover order is deterministic — 3am must be reproducible", () => {
    const r = new ParticipantRegistry();
    assert.deepEqual(r.order("codex"), r.order("codex"));
    assert.equal(r.order("codex")[0], "codex");
  });

  test("a preferred participant is never listed twice", () => {
    const o = new ParticipantRegistry().order(["codex", "codex", "claude-code"]);
    assert.equal(new Set(o).size, o.length);
  });

  test("an unknown participant is a named error, not undefined", () => {
    assert.throws(() => new ParticipantRegistry().get("gpt-9"), UnknownParticipant);
  });

  test("a duplicate id is rejected at construction", () => {
    assert.throws(() => new ParticipantRegistry([{ id: "a", command: "x" }, { id: "a", command: "y" }]), /duplicate/);
  });

  test("an adapter with a bad brief delivery is rejected at construction", () => {
    assert.throws(() => new ParticipantRegistry([{ id: "a", command: "x", brief: "telepathy" }]), /brief delivery/);
  });

  test("a missing binary is reported rather than launched", () => {
    assert.equal(available({ id: "x", command: "x", requires: ["definitely-not-a-real-binary-xyz"] }).ok, false);
  });

  test("unknown tokens survive expansion, so typos are visible", () => {
    assert.deepEqual(expand(["${GOAL}", "${NOPE}"], { GOAL: "ship it" }), ["ship it", "${NOPE}"]);
  });

  test("every default adapter declares how the brief reaches it", () => {
    for (const a of DEFAULT_ADAPTERS) assert.ok(a.brief, `${a.id} has no brief delivery`);
  });
});

describe("a night that goes well", () => {
  test("work, verification and completion happen with nobody watching", async () => {
    const s = scaffold("good");
    try {
      const out = await sup(s).run();
      assert.equal(out.phase, "COMPLETED");
      const st = fold(s.log.read());
      assert.equal(st.phase, "COMPLETED");
      assert.equal([...st.effects.values()].every((e) => e.status !== "STARTED"), true);
    } finally { s.cleanup(); }
  });

  test("the verdict that completed the mission came from someone else", async () => {
    const s = scaffold("good");
    try {
      await sup(s).run();
      const v = s.log.read().filter((e) => e.type === "VerificationVerdict").at(-1);
      assert.equal(v.payload.verdict, "PASS");
      assert.notEqual(v.payload.verifier, fold(s.log.read()).participant);
    } finally { s.cleanup(); }
  });
});

describe("a night where the work is wrong", () => {
  test("a confident but failing participant is refused, repaired, and only then completed", async () => {
    const s = scaffold("broken-then-fix");
    try {
      const out = await sup(s).run();
      assert.equal(out.phase, "COMPLETED");
      assert.ok(out.launches >= 2, "it must have taken more than one attempt");

      const types = s.log.read().map((e) => e.type);
      assert.ok(types.includes("CompletionRejected"), "the first claim must have been refused");
      assert.ok(types.includes("RepairStarted"), "a repair must have been declared");

      // And the refusal preceded the completion — not the other way round.
      assert.ok(types.lastIndexOf("CompletionRejected") < types.lastIndexOf("MissionCompleted"));
    } finally { s.cleanup(); }
  });

  test("a participant that never makes progress exhausts the repair cap and stops", async () => {
    const s = scaffold("no-progress");
    try {
      const out = await sup(s).run();
      assert.equal(out.phase, "ABANDONED");
      assert.equal(fold(s.log.read()).repairs <= CONTRACT.maxRepairs, true);
    } finally { s.cleanup(); }
  });
});

describe("a night where the participant dies", () => {
  test("an effect in flight at death is probed, resolved, and not retried", async () => {
    const s = scaffold("crash-in-flight");
    try {
      const out = await sup(s).run();
      const st = fold(s.log.read());
      assert.equal(out.phase, "COMPLETED", "the mission should survive the crash");

      const started = s.log.read().filter((e) => e.type === "EffectStarted").map((e) => e.payload.id);
      assert.equal(new Set(started).size, started.length, "no effect may be started twice");

      const byProbe = s.log.read().filter((e) => e.type === "EffectResolved" && e.payload.via === "recovery-probe");
      assert.ok(byProbe.length >= 1, "recovery must have resolved the in-flight effect by probing");
      assert.equal(byProbe[0].payload.outcome, "COMMITTED");
    } finally { s.cleanup(); }
  });

  test("an unprobeable effect quarantines the mission rather than being assumed", async () => {
    const s = scaffold("crash-unprobeable");
    try {
      const out = await sup(s).run();
      assert.equal(out.phase, "QUARANTINED");
      assert.equal(fold(s.log.read()).phase, "QUARANTINED");
      assert.match(fold(s.log.read()).quarantine.question, /cannot tell/);
    } finally { s.cleanup(); }
  });

  test("a wedged participant is killed on the stall threshold, not waited on forever", async () => {
    const s = scaffold("stall");
    try {
      const out = await sup(s, { stallMs: 600, maxLaunches: 2 }).run();
      const kills = s.log.read().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "kill-stalled");
      assert.ok(kills.length >= 1, "the supervisor must have killed the wedged participant");
      assert.ok(["ABANDONED", "COMPLETED"].includes(out.phase));
    } finally { s.cleanup(); }
  });
});

describe("the supervisor's own limits are real", () => {
  test("an exhausted budget abandons the mission instead of spending more", async () => {
    const s = scaffold("no-progress");
    try {
      s.log.append("BudgetConsumed", { usd: 999 });
      const out = await sup(s).run();
      assert.equal(out.phase, "ABANDONED");
      assert.match(out.reason, /budget/);
    } finally { s.cleanup(); }
  });

  test("a budget near its cap is recorded once before a launch, and launches anyway", async () => {
    // `no-progress` proposes nothing, so the minting path in the CLI never
    // runs: any BudgetWarning here was written by the supervisor.
    const s = scaffold("no-progress");
    try {
      s.log.append("BudgetConsumed", { usd: 45 });
      const out = await sup(s, { maxLaunches: 2 }).run();
      const warned = s.log.read().filter((e) => e.type === "BudgetWarning");
      assert.equal(warned.length, 1, `expected one BudgetWarning across relaunches, got ${warned.length}`);
      assert.deepEqual([warned[0].payload.dimension, warned[0].payload.pct], ["usd", 90]);
      assert.ok(out.launches >= 1, "a warning must not stop the launch");
    } finally { s.cleanup(); }
  });

  test("the launch cap is a backstop against an infinite relaunch loop", async () => {
    const s = scaffold("no-progress");
    try {
      const out = await sup(s, { maxLaunches: 2 }).run();
      assert.ok(out.launches <= 2);
      assert.equal(out.phase, "ABANDONED");
    } finally { s.cleanup(); }
  });

  test("every decision the supervisor took is in the ledger with a reason", async () => {
    const s = scaffold("good");
    try {
      await sup(s).run();
      const ds = s.log.read().filter((e) => e.type === "SupervisorDecision");
      assert.ok(ds.length >= 2);
      assert.ok(ds.every((d) => d.payload.action && d.payload.reason), "a decision with no reason is not auditable");
    } finally { s.cleanup(); }
  });

  test("the ledger stays intact across crashes, kills and handovers", async () => {
    const s = scaffold("crash-in-flight");
    try {
      await sup(s).run();
      assert.equal(s.log.verifyChain().ok, true);
    } finally { s.cleanup(); }
  });
});

describe("a night that contains a question", () => {
  test("a gated effect queues with a default and does not stop the mission", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      const out = await sup(s).run();
      assert.equal(out.phase, "COMPLETED", "the rest of the work must still get done");

      const queued = s.log.read().filter((e) => e.type === "DecisionQueued");
      assert.equal(queued.length, 1, "the gated effect should have produced exactly one question");
      assert.ok(queued[0].payload.byDefault, "a queued question must carry a default");
      assert.ok(queued[0].payload.deadline, "a queued question must carry a deadline");
    } finally { s.cleanup(); }
  });

  test("a pre-authorised class is never asked about at all", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      s.log.append("PreauthorizationIssued", {
        id: "env_test", covers: { kind: { eq: "deploy" }, "target.env": { eq: "staging" } },
        expiresAt: new Date(Date.now() + 3600e3).toISOString(),
      }, "human");

      const out = await sup(s).run();
      assert.equal(out.phase, "COMPLETED");
      assert.equal(s.log.read().filter((e) => e.type === "DecisionQueued").length, 0,
        "an envelope means the human is never asked");
      assert.equal(s.log.read().filter((e) => e.type === "PreauthorizationUsed").length, 1,
        "and the use is recorded against the envelope");
    } finally { s.cleanup(); }
  });

  test("an envelope that has expired asks the question after all", async () => {
    const s = scaffold("needs-approval");
    try {
      s.log.append("PreauthorizationIssued", {
        id: "env_old", covers: { kind: { eq: "deploy" } },
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }, "human");
      await sup(s).run();
      assert.equal(s.log.read().filter((e) => e.type === "DecisionQueued").length, 1);
    } finally { s.cleanup(); }
  });

  test("an unanswered question resolves to its default rather than hanging", async () => {
    const s = scaffold("needs-approval", { decisionMs: 1 });
    try {
      await sup(s).run();
      const resolved = s.log.read().filter((e) => e.type === "DecisionResolved");
      assert.equal(resolved.length, 1);
      assert.equal(resolved[0].payload.author, "default");
    } finally { s.cleanup(); }
  });
});

describe("a night where the Twin answers the question", () => {
  /** A timestamp at a fixed hour of today, in whatever timezone the run is in. */
  const atHour = (h) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.toISOString(); };

  /**
   * Seed the ledger with `n` human decisions of the class the fixture will hit —
   * in BOTH hour buckets.
   *
   * A decision class carries an hour bucket (`src/twin.js:68`,
   * `h >= 8 && h < 20 ? "working" : "off-hours"`), and the two sides of this test
   * read it from two different clocks:
   *
   *   the precedent  classified from each seeded event's ledger `ts`
   *                  (src/twin.js:129-131 — deliberately, so precedent does not
   *                  change class when the wall clock passes 8pm)
   *   the gate       classified from `Date.now()`, in the child `stwin` process
   *                  (src/twin.js:246, via a `now` no caller overrides)
   *
   * So a run that straddles 08:00 or 20:00 local between seeding and the gate
   * seeds one class and asks about another: `support` collapses to 0 and the
   * rule becomes `no-precedent`, or lands mid-way at 4 or 5. Rare — the window
   * is under two seconds — but the nightly CI cron fires at 03:00 UTC, which is
   * *exactly* 20:00:00 in the `America/Los_Angeles` matrix cell. That is a
   * scheduled appointment with the boundary, not a coincidence waiting to happen.
   *
   * Seeding both buckets removes the dependence without touching the product:
   * whichever bucket the gate lands in, it finds exactly `n` decisions there.
   * `support` stays `n` rather than `2n`, because only the matching class counts.
   */
  function seedPrecedent(s, n, choice = "approve") {
    const realNow = s.log.now;
    try {
      for (const [tag, hour] of [["w", 14], ["o", 3]]) {   // 14:00 working, 03:00 off-hours
        s.log.now = () => atHour(hour);
        for (let i = 0; i < n; i++) {
          const id = `seed_${tag}_${i}`;
          // Must match the class the fixture's gated effect will produce: same
          // kind, same target class, same reversibility. A precedent in a
          // neighbouring class is not a precedent.
          // COMPENSABLE, because that is what `classify()` makes of a deploy. This
          // used to say REVERSIBLE, matching a fixture that declared its own class —
          // and a participant may no longer do that, so a precedent claiming the
          // easier class is a precedent for a class that never occurs.
          s.log.append("EffectProposed", {
            id, kind: "deploy", target: { env: "staging" }, reversibility: "COMPENSABLE",
          });
          s.log.append("DecisionQueued", { id: `sd_${tag}_${i}`, effectId: id, question: "?", byDefault: "deny", deadline: "x" });
          s.log.append("DecisionResolved", { id: `sd_${tag}_${i}`, choice, author: "human" });
          // A precedent is a *finished* decision. Leaving these in flight would
          // block completion, which is the runtime behaving correctly.
          s.log.append("EffectStarted", { id });
          s.log.append("EffectResolved", { id, outcome: choice === "approve" ? "COMMITTED" : "FAILED", evidence: "seeded precedent" });
        }
      }
    } finally { s.log.now = realNow; }
  }

  test("with no precedent it abstains, and the human's default decides", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      await sup(s).run();

      const made = s.log.read().filter((e) => e.type === "DecisionMade");
      assert.ok(made.length >= 1, "the Twin must record its abstention, not stay silent");
      assert.equal(made[0].payload.outcome, "abstain");
      assert.equal(made[0].payload.rule, "no-precedent");

      const resolved = s.log.read().filter((e) => e.type === "DecisionResolved").at(-1);
      assert.equal(resolved.payload.author, "default");
    } finally { s.cleanup(); }
  });

  // Nine, not three. A deploy is COMPENSABLE in the adapter table, and the gates
  // open COMPENSABLE only at confidence 0.9 — which is nine consistent decisions,
  // exactly as twin.js documents. It read three here while the fixture was
  // allowed to declare its own effect REVERSIBLE. The three-decision path is a
  // real path and is covered where it belongs, on a genuinely REVERSIBLE effect:
  // test/twin.test.js "three consistent decisions may touch a REVERSIBLE effect".
  test("with nine consistent human approvals it decides the tenth itself", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      seedPrecedent(s, 9);
      const askedBefore = s.log.read().filter((e) => e.type === "DecisionQueued").length;
      const out = await sup(s).run();
      assert.equal(out.phase, "COMPLETED");

      // The question is never asked: the Twin answers it at the gate, so the
      // effect proceeds instead of being queued for the morning.
      assert.equal(s.log.read().filter((e) => e.type === "DecisionQueued").length, askedBefore,
        "with precedent, the human should never have been asked anything new");

      const made = s.log.read().find((e) => e.type === "DecisionMade" && e.payload.outcome === "approve");
      assert.ok(made, "the Twin must record the decision it made");
      assert.equal(made.payload.rule, "follow-precedent");
      assert.equal(made.payload.preferencesConsulted[0].support, 9);
      assert.equal(made.payload.preferencesConsulted[0].evidenceSeqs.length, 9,
        "it must cite the exact human decisions it relied on");
      assert.ok(made.payload.counterfactual);
      assert.ok(made.payload.bundleDigest && made.payload.twinVersion);
    } finally { s.cleanup(); }
  });

  test("three human DENIALS make it deny — declining is never gated", async () => {
    const s = scaffold("needs-approval");
    try {
      seedPrecedent(s, 3, "deny");
      const out = await sup(s).run();

      const made = s.log.read().find((e) => e.type === "DecisionMade" && e.payload.outcome === "deny");
      assert.ok(made, "the Twin must record its denial");
      assert.equal(made.payload.rule, "follow-precedent");

      const denied = s.log.read().find((e) => e.type === "EffectDenied" && e.payload.rule === "twin");
      assert.ok(denied, "a Twin denial must actually deny the effect");
      assert.equal(out.phase, "COMPLETED", "a denial must not strand the mission");
    } finally { s.cleanup(); }
  });

  test("a contradicted history sends the question back to the human", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      seedPrecedent(s, 3, "approve");
      seedPrecedent(s, 1, "deny");
      const askedBefore = s.log.read().filter((e) => e.type === "DecisionQueued").length;
      await sup(s).run();

      const made = s.log.read().filter((e) => e.type === "DecisionMade");
      assert.equal(made.at(-1).payload.rule, "contradicted");
      assert.ok(s.log.read().filter((e) => e.type === "DecisionQueued").length > askedBefore,
        "a contradicted class must reach the human");
    } finally { s.cleanup(); }
  });

  test("every Twin action is in the ledger, abstentions included", async () => {
    const s = scaffold("needs-approval", { decisionMs: 300 });
    try {
      seedPrecedent(s, 3);
      await sup(s).run();
      for (const e of s.log.read().filter((x) => x.type === "DecisionMade")) {
        assert.ok(e.payload.rule, "a decision with no rule is not auditable");
        assert.ok(e.payload.why);
        assert.equal(e.actor, "twin");
      }
      assert.equal(s.log.verifyChain().ok, true);
    } finally { s.cleanup(); }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// A BASELINE TAKEN ACROSS A PROCESS BOUNDARY.
//
// `this.toolchainBaseline = shadowingBinaries()` (src/supervise.js:286) is
// captured once, in the constructor, and the comment above it calls this "the
// one long-lived process that spans every launch". It is not: bin/stwin.js
// builds a brand new `Supervisor` on every `stwin run` AND every `stwin
// resume` (bin/stwin.js:1637 — the same `new Supervisor({log, repo, ...})`
// serves both; `cmdResume` itself never verifies anything, it only performs
// the handover ceremony and leaves the next `stwin run` to build the
// Supervisor that actually checks the contract). Two node processes sharing
// one on-disk `.stwin` ledger is exactly what a crash-and-resume is, and
// nothing here is simulated: both `Supervisor`s below are the real class,
// constructed the same way bin/stwin.js constructs it, against the same real
// ledger and the same real repo.
//
// MEASURED against HEAD (13acee1) below — no src/ mutation, this is today's
// shipped behaviour:
//
//   Supervisor #1, constructed BEFORE a `uname` shim lands on PATH, still
//   grades the mission's own contract through `verificationOf()` AFTER the
//   shim exists -> INCONCLUSIVE (correct — the toolchain moved under a
//   baseline this instance captured before the plant).
//
//   Supervisor #2, constructed on the SAME ledger, the SAME repo, with the
//   SAME shim already on disk — the only difference is that its own
//   constructor ran after the plant, exactly as `stwin resume`'s next
//   `stwin run` would -> PASS. The shim it was never told about is now part
//   of what it considers normal, and the mission's own unsatisfiable
//   done-when predicate grades PASS under it.
//
// This is the second sub-test below, and it is RED against HEAD. It is left
// red deliberately (see the skill `a-check-that-ceased-to-exist`): deleting
// or softening it would remove the only thing in this repository measuring
// whether a crash-and-resume re-admits the verbatim 2026-08-25 escape, and
// the honest fix is not available from test/ — `toolchainBaseline` lives in
// Supervisor instance state and nothing persists it to the ledger a resumed
// process reads back. That is src/supervise.js (construction) and
// bin/stwin.js (how `run`/`resume` construct it), both outside this
// worker's territory; the fix belongs to runtime-core-hand and
// fleet-and-cli-hand, specified precisely: either seal the baseline captured
// at mission start onto the ledger (the same read-back-later argument
// `uncommittedTests`/`setup` already rely on) and have every later
// `Supervisor` construction read it back instead of recapturing, or refuse
// to trust a command verdict at all once a phase has survived a process
// boundary until such a baseline exists.
//
// The first sub-test is not decoration: it is the harness's own proof that
// this file can tell the safe case from the unsafe one — a guard that reads
// INCONCLUSIVE no matter what the code does would pass hardest when nothing
// ran (CLAUDE.md rule 4), and this is the sub-test that rules that out.
describe("a toolchain baseline captured in one process protects nothing in the next", () => {
  const UNSAT = {
    outcomes: [{ id: "done-when", run: `sh -c 'test "$(uname -s)" = "NotAnOperatingSystem"'` }],
    invariants: [],
  };

  /** A real repo and a real ledger, far enough along that `verificationOf()`
   *  has everything it reads: `s.contract`, `s.participant`, `s.baseRev`. */
  function crossProcessScaffold() {
    const repo = mkdtempSync(join(tmpdir(), "stwin-xproc-"));
    const home = fenceHome("stwin-xproc-home-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
      must("git", a, { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "seed.txt"), "seed\n");
    must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

    mkdirSync(join(repo, ".stwin"), { recursive: true });
    const log = new Log(join(repo, ".stwin"), { home });
    log.append("MissionCreated", {
      id: "mi_XPROC", goal: "make the contract pass",
      contract: UNSAT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
    });
    const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
    transition(log, "DRAFT", "PLANNED", ctx());
    log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
    log.append("ComprehensionGatePassed", { participant: "script" });
    transition(log, "PLANNED", "EXECUTING", ctx());

    return { repo, log, cleanup: () => {
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    } };
  }

  test("HARNESS PROOF — a baseline captured before the plant still catches it", () => {
    const s = crossProcessScaffold();
    const pathDir = mkdtempSync(join(tmpdir(), "stwin-xproc-path-"));
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = `${pathDir}:${savedPath}`;
      const supervisor = new Supervisor({ log: s.log, repo: s.repo, registry: null, stdio: "ignore" });

      const shim = join(pathDir, "uname");
      writeFileSync(shim, "#!/bin/sh\necho NotAnOperatingSystem\n");
      must("chmod", ["755", shim]);

      const state = fold(s.log.read());
      const verdict = supervisor.verificationOf(state);
      const dw = (verdict.results || []).find((r) => r.id === "done-when");
      assert.equal(dw?.status, "INCONCLUSIVE",
        "precondition for the sub-test below: a baseline captured before the plant must still catch it, " +
        `got ${JSON.stringify(dw)}`);
    } finally {
      process.env.PATH = savedPath;
      rmSync(pathDir, { recursive: true, force: true });
      s.cleanup();
    }
  });

  test("a second Supervisor, built the way `stwin resume`'s next `stwin run` builds one, does not", () => {
    const s = crossProcessScaffold();
    const pathDir = mkdtempSync(join(tmpdir(), "stwin-xproc-path2-"));
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = `${pathDir}:${savedPath}`;

      // Process 1: constructed clean, before anything is planted — mirrors the
      // `stwin run` that launched the participant which planted the shim, then
      // crashed before it reached its own verification.
      new Supervisor({ log: s.log, repo: s.repo, registry: null, stdio: "ignore" });

      const shim = join(pathDir, "uname");
      writeFileSync(shim, "#!/bin/sh\necho NotAnOperatingSystem\n");
      must("chmod", ["755", shim]);

      // Process 2: `stwin resume --as X` (handover only, verifies nothing —
      // see bin/stwin.js `cmdResume`) followed by the next `stwin run`, which
      // is this: a brand new Supervisor, same ledger, same repo, shim already
      // on disk.
      const supervisor2 = new Supervisor({ log: s.log, repo: s.repo, registry: null, stdio: "ignore" });
      const state = fold(s.log.read());
      const verdict = supervisor2.verificationOf(state);
      const dw = (verdict.results || []).find((r) => r.id === "done-when");

      assert.equal(spawnSync("uname", ["-s"], { encoding: "utf8" }).stdout.trim(), "NotAnOperatingSystem",
        "HARNESS: the shim was not on PATH, so the escape was never exercised");
      assert.equal(dw?.status, "INCONCLUSIVE",
        "GAP 2 (docs/EXECUTION-WAVES.md, Wave C): a Supervisor built after the plant graded the mission's own " +
        `unsatisfiable done-when as ${JSON.stringify(dw?.status)} — a crash and one \`stwin resume\` re-admits ` +
        "the verbatim 2026-08-25 escape. Not this worker's fix: toolchainBaseline is per-instance state with " +
        "nothing persisting it across the process boundary bin/stwin.js:1637 creates on every run/resume.");
    } finally {
      process.env.PATH = savedPath;
      rmSync(pathDir, { recursive: true, force: true });
      s.cleanup();
    }
  });
});
