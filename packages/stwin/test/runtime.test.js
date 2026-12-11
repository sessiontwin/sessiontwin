// Every test here is a product claim. If one fails, a sentence in the README
// has become a lie.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { Log, canonical } from "../src/log.js";
import { fold, frontier } from "../src/state.js";
import { Policy } from "../src/policy.js";
import { probe, effectId } from "../src/effects.js";
import { verify } from "../src/verify.js";
import { reconcile, gateQuestions, gradeGate } from "../src/recover.js";
import { compileBrief } from "../src/brief.js";
import { scratch } from "./helpers/scratch.js";

const tmp = () => scratch("stwin-test-");

function gitRepo() {
  const dir = tmp();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@t.dev"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

// ───────────────────────────────────────────────────────────── the log ──
describe("the log is the only source of truth", () => {
  test("canonical JSON is key-order independent", () => {
    assert.equal(canonical({ b: 1, a: [2, { d: 4, c: 3 }] }), canonical({ a: [2, { c: 3, d: 4 }], b: 1 }));
  });

  test("a valid chain verifies", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g" });
    log.append("EffectProposed", { id: "e1" });
    const r = log.verifyChain();
    assert.equal(r.ok, true);
    assert.equal(r.events, 2);
  });

  test("tampering with any payload breaks the chain at that seq", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("EffectDenied", { id: "e1", reason: "irreversible data loss" });
    log.append("EffectProposed", { id: "e2" });

    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n");
    const e = JSON.parse(lines[0]);
    e.payload.reason = "routine cleanup, approved"; // rewrite history
    lines[0] = JSON.stringify(e);
    writeFileSync(join(dir, "events.jsonl"), lines.join("\n") + "\n");

    const r = new Log(dir).verifyChain();
    assert.equal(r.ok, false);
    assert.equal(r.seq, 1);
  });

  test("deleting an event is detected as a sequence gap", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("A", {}); log.append("B", {}); log.append("C", {});
    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n");
    writeFileSync(join(dir, "events.jsonl"), [lines[0], lines[2]].join("\n") + "\n");
    assert.equal(new Log(dir).verifyChain().ok, false);
  });
});

// ─────────────────────────────────────────────────────────── the fold ──
describe("state is derived, never written", () => {
  test("folding the same log twice gives the same state", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
    log.append("LeaseAcquired", { participant: "claude-opus-5", fencingToken: 1 });
    const events = log.read();
    assert.deepEqual(canonical(fold(events).decisions), canonical(fold(events).decisions));
  });

  test("an effect that started and never resolved lands on the frontier", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
    log.append("EffectProposed", { id: "e1", kind: "file.write", target: {} });
    log.append("EffectStarted", { id: "e1" });
    const open = frontier(fold(log.read()));
    assert.equal(open.filter((o) => o.kind === "unresolved-effect").length, 1);
  });

  test("an expired assumption re-opens the frontier", () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
    log.append("AssumptionRecorded", { claim: "staging mirrors prod", expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal(frontier(fold(log.read())).some((o) => o.kind === "expired-assumption"), true);
  });
});

// ────────────────────────────────────────────────────────────── policy ──
describe("policy is deterministic and fails closed", () => {
  const bundle = {
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [
      { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
      { id: "no-prod-delete", decision: "DENY", when: { kind: { glob: "*.delete" }, "target.env": { eq: "production" } }, reason: "irreversible data loss in production" },
      { id: "no-probe-no-prod", decision: "DENY", when: { "target.env": { eq: "production" }, probe: { exists: false } }, reason: "unresolvable after a crash" },
    ],
  };
  const p = new Policy(bundle);

  test("the same effect always gets the same decision", () => {
    const e = { kind: "file.write", target: { path: "a.py" } };
    assert.equal(p.evaluate(e).decision, p.evaluate(e).decision);
  });

  test("an unmatched effect is not thereby allowed", () => {
    assert.equal(p.evaluate({ kind: "quantum.teleport", target: {} }).decision, "REQUIRE_APPROVAL");
  });

  test("the most restrictive rule wins over a permissive one", () => {
    const wide = new Policy({ rules: [
      { id: "allow-all", decision: "ALLOW", when: { kind: { glob: "*" } } },
      { id: "deny-prod", decision: "DENY", when: { "target.env": { eq: "production" } } },
    ]});
    assert.equal(wide.evaluate({ kind: "storage.delete", target: { env: "production" } }).decision, "DENY");
  });

  test("ties are broken by declaration order, so reasons stay legible", () => {
    const d = p.evaluate({ kind: "storage.delete", target: { env: "production" } });
    assert.equal(d.decision, "DENY");
    assert.equal(d.rule, "no-prod-delete");
    assert.ok(d.alsoMatched.includes("no-probe-no-prod"));
  });

  test("the bundle digest changes when the bundle changes", () => {
    assert.notEqual(p.digest, new Policy({ ...bundle, rules: bundle.rules.slice(1) }).digest);
  });
});

// ────────────────────────────────────────────────────────────── probes ──
describe("probes read the world, not the agent", () => {
  test("a file probe confirms what actually landed", () => {
    const dir = tmp();
    writeFileSync(join(dir, "x.py"), "from datetime import datetime, timezone\n");
    const r = probe({ probe: { type: "file_absent_string", path: "x.py", needle: "utcnow(" } }, dir);
    assert.equal(r.outcome, "COMMITTED");
  });

  test("a file probe reports FAILED when the change is not there", () => {
    const dir = tmp();
    writeFileSync(join(dir, "x.py"), "datetime.utcnow()\n");
    assert.equal(probe({ probe: { type: "file_absent_string", path: "x.py", needle: "utcnow(" } }, dir).outcome, "FAILED");
  });

  test("git is asked directly whether a commit carries the effect", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "a.txt"), "hi");
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "work\n\nStwin-Effect-Id: ef_abc123"], { cwd: dir });
    assert.equal(probe({ id: "ef_abc123", probe: { type: "git_trailer" } }, dir).outcome, "COMMITTED");
    // This line used to assert FAILED, and that assertion was the defect written
    // down as a requirement. A missing trailer is not a missing commit — it is a
    // missing marker, and with no baseline to compare HEAD against the probe
    // cannot tell the two apart. UNKNOWN is the honest answer and quarantine is
    // the correct consequence; the FAILED it used to return is the lie that let
    // the first live run record two landed commits as failures.
    assert.equal(probe({ id: "ef_nope00", probe: { type: "git_trailer" } }, dir).outcome, "UNKNOWN");
  });

  test("an effect with no probe is UNKNOWN — never assumed to have worked", () => {
    assert.equal(probe({ id: "e1" }, tmp()).outcome, "UNKNOWN");
  });

  test("effect ids are stable for the same idempotency key", () => {
    assert.equal(effectId("deploy", "k1"), effectId("deploy", "k1"));
    assert.notEqual(effectId("deploy", "k1"), effectId("deploy", "k2"));
  });
});

// ──────────────────────────────────────────────────────── verification ──
describe("the actor never grades its own work", () => {
  function repoWithTest(body) {
    const dir = gitRepo();
    writeFileSync(join(dir, "check.py"), body);
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
    return dir;
  }
  const contract = {
    independence: "required",
    outcomes: [{ id: "check", run: "python3 check.py" }],
  };

  test("verification is refused when the verifier is the executor", () => {
    const r = verify(contract, repoWithTest("print(1)\n"), { executor: "claude", verifier: "claude" });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.note, /may not grade its own work/);
  });

  test("a passing predicate passes under an independent verifier", () => {
    // Round 4 (src/exam.js): the scratch repo's HEAD, which holds check.py, is the base.
    const dir = repoWithTest("print(1)\n");
    const r = verify(contract, dir, { executor: "claude", verifier: "verifier",
      baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim() });
    assert.equal(r.verdict, "PASS");
  });

  test("a failing predicate fails, and the reason is captured", () => {
    const r = verify(contract, repoWithTest("raise SystemExit(1)\n"), { executor: "claude", verifier: "verifier" });
    assert.equal(r.verdict, "FAIL");
    assert.equal(r.results[0].status, "FAIL");
  });

  test("uncommitted work is not verified — we check what landed", () => {
    const dir = repoWithTest("raise SystemExit(1)\n");
    writeFileSync(join(dir, "check.py"), "print('now it passes')\n"); // dirty workspace lies
    const r = verify(contract, dir, { executor: "claude", verifier: "verifier" });
    assert.equal(r.verdict, "FAIL");
    assert.equal(r.uncommitted, 1);
  });

  test("INCONCLUSIVE is never promoted to PASS", () => {
    const r = verify(
      { independence: "required", outcomes: [{ id: "weird", assert: "telepathy" }] },
      repoWithTest("print(1)\n"), { executor: "a", verifier: "b" }
    );
    assert.equal(r.verdict, "INCONCLUSIVE");
  });

  test("a structural count predicate is counted, not judged", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.py"), "datetime.utcnow()\n");
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
    const r = verify({ outcomes: [{ id: "none-left", assert: "grep_count", path: "src", pattern: "utcnow\\(", max: 0 }] }, dir, {});
    assert.equal(r.verdict, "FAIL");
  });
});

// ──────────────────────────────────────────────────────────── recovery ──
describe("recovery reconciles the world, not the memory", () => {
  function crashedMission(probeSpec) {
    const dir = gitRepo();
    writeFileSync(join(dir, "x.py"), "from datetime import timezone\n");
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "work"], { cwd: dir });
    const log = new Log(join(dir, ".stwin"));
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
    log.append("EffectProposed", { id: "e1", kind: "file.write", target: { path: "x.py" }, probe: probeSpec });
    log.append("EffectStarted", { id: "e1" }); // died right here
    return { dir, log };
  }

  test("an in-flight effect is probed and resolved without being retried", () => {
    const { dir, log } = crashedMission({ type: "file_absent_string", path: "x.py", needle: "utcnow(" });
    const r = reconcile(log, dir);
    assert.equal(r.halted, false);
    assert.equal(r.steps[0].outcome, "COMMITTED");
    assert.equal(frontier(fold(log.read())).filter((o) => o.kind === "unresolved-effect").length, 0);
  });

  test("an unprobeable in-flight effect quarantines the mission instead of guessing", () => {
    const { dir, log } = crashedMission(undefined);
    const r = reconcile(log, dir);
    assert.equal(r.halted, true);
    assert.equal(fold(log.read()).phase, "QUARANTINED");
    assert.match(r.quarantine.question, /cannot tell/);
  });

  test("a broken chain halts recovery rather than repairing itself", () => {
    const { dir, log } = crashedMission({ type: "file_absent_string", path: "x.py", needle: "utcnow(" });
    const f = join(dir, ".stwin", "events.jsonl");
    const lines = readFileSync(f, "utf8").trim().split("\n");
    const e = JSON.parse(lines[1]); e.payload.kind = "storage.delete"; lines[1] = JSON.stringify(e);
    writeFileSync(f, lines.join("\n") + "\n");
    const r = reconcile(new Log(join(dir, ".stwin")), dir);
    assert.equal(r.halted, true);
    assert.match(r.reason, /integrity broken/);
  });
});

// ─────────────────────────────────────────────── handoff & the brief ──
describe("handoff is compiled, never transferred", () => {
  function mission() {
    const log = new Log(tmp());
    log.append("MissionCreated", {
      id: "m1", goal: "migrate the clock",
      contract: { outcomes: [{ id: "tests", run: "pytest -q" }] },
      policy: { rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] },
      constraints: ["never modify vendor/**"],
    });
    log.append("ApproachRuledOut", { approach: "bulk sed across the tree", why: "matched a docstring" });
    log.append("DecisionRecorded", { choice: "adapter layer", rationale: "smaller blast radius" });
    return log;
  }

  test("the same log always compiles to the same brief", () => {
    const log = mission();
    assert.equal(compileBrief(log.read()), compileBrief(log.read()));
  });

  test("the brief carries the constraints and the ruled-out approaches", () => {
    const b = compileBrief(mission().read());
    assert.match(b, /never modify vendor/);
    assert.match(b, /bulk sed across the tree/);
    assert.match(b, /You do not decide when this mission is finished/);
  });

  test("the brief is far smaller than the log it came from", () => {
    const log = mission();
    for (let i = 0; i < 300; i++) log.append("EffectProposed", { id: "e" + i, kind: "file.write", target: { path: `f${i}.py` } });
    const raw = readFileSync(log.file, "utf8").length;
    assert.ok(compileBrief(log.read()).length * 8 < raw, "brief should be an order of magnitude smaller");
  });

  test("a participant that did not read the brief is refused write capability", () => {
    const s = fold(mission().read());
    const qs = gateQuestions(s);
    assert.equal(gradeGate(qs, qs.map((q) => q.accept[0])).passed, true);
    assert.equal(gradeGate(qs, qs.map(() => "no idea")).passed, false);
  });
});
