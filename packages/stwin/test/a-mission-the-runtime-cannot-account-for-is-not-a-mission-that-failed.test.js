// SEVEN MISSIONS PASSED. FOUR WERE RECORDED AS THROWN AWAY.
//
// MEASURED 2026-09-18. Eight governed missions, a real model, this runtime
// pinned at a committed HEAD; ledgers kept at /tmp/n8/*/.stwin/events.jsonl.
// Seven reached a verdict. Every one of the seven was PASS, `judged:
// "deterministic"` — no model graded them. Four were recorded ABANDONED.
//
//     m3-paginate-offbyone   COMPLETED   PASS   0 UNKNOWN effects
//     m4-reject-empty-email  COMPLETED   PASS   0
//     m7-node-slug           COMPLETED   PASS   0
//     m1-token-expiry        ABANDONED   PASS   1  shell.run
//     m2-json-output         ABANDONED   PASS   1  shell.run
//     m5-retry-cap           ABANDONED   PASS   1  shell.run
//     m6-version-flag        ABANDONED   PASS   1  shell.run
//
// The split is 3/3 and 4/4 on one variable: whether the participant happened,
// once, to run a command the classifier names `shell.run`. From m1's ledger,
// seq numbers exact:
//
//     47  EffectResolved  ef_2800d591  UNKNOWN  via: "inline-probe"
//                         "no probe for shell.run: opaque by default"
//     84  VerificationVerdict  PASS
//     85  CompletionRejected   verdict PASS
//                         failedGuards: ["frontier-empty", "all-effects-resolved"]
//                         openFrontier: ["unknown-effect:ef_2800d591"]
//     87  MissionPhaseChanged  VERIFYING -> ABANDONED
//
// `stwin status` on that mission also said `human input consumed: none`. The
// runtime genuinely could not tell what one command had done — the one case its
// own start screen promises to wake them for — and instead of waking them it
// discarded correct, committed, independently verified work in silence.
//
// ── WHAT THIS FILE PINS, AND WHAT IT DELIBERATELY DOES NOT ──────────────────
//
// It does NOT pin that such a mission completes. It must not: an effect nobody
// can account for is exactly what `all-effects-resolved` exists to refuse, that
// guard is untouched, and every test below asserts there is no
// `MissionCompleted` event. What it pins is WHERE such a mission goes instead —
// QUARANTINED, the one state E3 (spec/decisions/E3.json) names as able to
// interrupt a human, carrying the verdict and the precise question.
//
// THE DISTINGUISHING OBSERVABLE (rule 4), stated before the code: the mission's
// final phase, plus the presence of a `MissionQuarantined` event naming the
// effect id. Broken: `ABANDONED` with no `MissionQuarantined`. Healthy:
// `QUARANTINED` with one. Both runs produce the same PASS verdict, the same
// `CompletionRejected`, and the same committed work on disk — so neither the
// verdict nor the commit can distinguish them, and only the phase can.
//
// Rule 13 — the gate is watched REFUSING, twice, in this same file: a mission
// with nothing unaccounted for still COMPLETES, and a failing mission with
// nothing unaccounted for still ABANDONS. Without those two, a mutation that
// simply removed `unknown-effect-present` from the new transition would pass.
//
// Rule 5 — every test here spawns real processes through the real CLI, so every
// one asserts the run actually happened (a verdict on the ledger, the work on
// disk) before asserting anything about the phase. "The participant never
// started" and "the participant ran and the runtime misjudged it" leave
// different ledgers, and only the second is this file's subject.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { Supervisor } from "../src/supervise.js";
import { ParticipantRegistry } from "../src/participant.js";
import { transition, check } from "../src/lifecycle.js";
import { declareBudget } from "../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STWIN_BIN = join(HERE, "..", "bin", "stwin.js");

const POLICY = {
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [
    { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write", "vcs.commit"] } } },
    // The rule the live missions actually matched. `shell.run` reaching the
    // participant ALLOWED is the precondition of this whole defect: a DENIED
    // shell.run is terminal and never blocks anything, which is why the three
    // missions that completed had denied ones and the four that did not had an
    // allowed one.
    { id: "contract-commands", decision: "ALLOW", when: { kind: { eq: "shell.run" } }, reason: "the contract's own commands" },
  ],
};

/**
 * A participant that does real work through the real CLI and, optionally, runs
 * exactly one bare `shell.run` that it resolves inline — no `verifyFile`, no
 * `verifyWith` — which is the proposal shape that resolves UNKNOWN.
 *
 * Written into the repository under test rather than into test/fixtures/, so
 * this file owns every byte of its own premise and no other suite's fixture can
 * change what this one measures.
 */
function participantScript(repo, { bareShellRun, body }) {
  const path = join(repo, "worker.mjs");
  writeFileSync(path, `
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const REPO = process.env.STWIN_REPO;
const BIN = ${JSON.stringify(STWIN_BIN)};
const st = (a) => { const r = spawnSync("node", [BIN, ...a], { cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO } }); return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() }; };
const git = (...a) => { const r = spawnSync("git", a, { cwd: REPO, encoding: "utf8" });
  if (r.status !== 0) { process.stderr.write("HARNESS FAILURE — git " + a[0] + " exited " + r.status + ": " + (r.stderr || "")); process.exit(70); } };

const w = st(["effect", "propose", JSON.stringify({ kind: "file.write", target: { path: "work.txt" },
  idempotencyKey: "w:1", reversibility: "REVERSIBLE",
  probe: { type: "file_contains", path: "work.txt", needle: "done" } })]);
if (w.code !== 0) { process.stderr.write("HARNESS FAILURE — propose file.write exited " + w.code + ": " + w.err); process.exit(70); }
const wj = JSON.parse(w.out);
writeFileSync(join(REPO, "work.txt"), ${JSON.stringify(body)});
git("add", "-A");
git("commit", "-q", "-m", "write work.txt\\n\\nStwin-Effect-Id: " + wj.id);
st(["effect", "resolve", wj.id, "--capability", wj.capability]);

if (${bareShellRun ? "true" : "false"}) {
  const s = st(["effect", "propose", JSON.stringify({ kind: "shell.run",
    target: { command: "echo check" }, idempotencyKey: "s:1", reversibility: "IRREVERSIBLE" })]);
  if (s.code !== 0) { process.stderr.write("HARNESS FAILURE — propose shell.run exited " + s.code + ": " + s.err); process.exit(70); }
  const sj = JSON.parse(s.out);
  const rr = st(["effect", "resolve", sj.id, "--capability", sj.capability]);
  if (rr.code !== 0) { process.stderr.write("HARNESS FAILURE — resolve shell.run exited " + rr.code + ": " + rr.err); process.exit(70); }
}
process.exit(0);
`);
  return path;
}

/** A real git repo with a real mission in EXECUTING, driven by a real CLI. */
function mission({ bareShellRun, body = "done", contractRun = "grep -q done work.txt" }) {
  const repo = scratch("stwin-unknown-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  const script = participantScript(repo, { bareShellRun, body });
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_UNKNOWN", goal: "write work.txt containing done",
    contract: { outcomes: [{ id: "work-exists", run: contractRun }], invariants: [], maxRepairs: 1 },
    policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([{
    id: "script", command: "node", args: [script], brief: "env",
    env: { STWIN_BIN, STWIN_KEY_HOME: join(repo, ".keys") },
  }]);
  return { repo, log, registry };
}

const runIt = async (m) => {
  const sv = new Supervisor({
    log: m.log, repo: m.repo, registry: m.registry, failover: ["script"],
    pollMs: 25, stallMs: 8000, maxLaunches: 2, maxWaitMs: 400, stdio: "ignore",
  });
  const out = await sv.run();
  return { out, events: m.log.read(), state: fold(m.log.read()) };
};

const typed = (events, type) => events.filter((e) => e.type === type);

/** Rule 5: prove the run HAPPENED before judging what it decided. A supervisor
 *  that could not launch anything leaves a ledger with no verdict at all, and
 *  that is a harness failure, not a product verdict. */
function assertTheRunHappened(r, repo) {
  const verdicts = typed(r.events, "VerificationVerdict");
  assert.ok(verdicts.length > 0,
    `HARNESS FAILURE — no VerificationVerdict on the ledger; the mission never reached VERIFYING (phase ${r.out.phase}, reason ${r.out.reason})`);
  assert.ok(existsSync(join(repo, "work.txt")),
    "HARNESS FAILURE — the participant never wrote work.txt, so nothing below is about the runtime's judgement");
  return verdicts;
}

describe("an effect the runtime cannot account for wakes a human instead of discarding the work", () => {
  test("a PASSING mission holding one unprobeable shell.run is QUARANTINED, not ABANDONED", async () => {
    const m = mission({ bareShellRun: true });
    const r = await runIt(m);
    const verdicts = assertTheRunHappened(r, m.repo);

    // The premise: the verdict really did pass, and one effect really is UNKNOWN.
    // Without both, the assertions below could go green for the wrong reason.
    assert.equal(verdicts.at(-1).payload.verdict, "PASS",
      "precondition: the independent verifier must have PASSED this contract");
    const unknown = [...r.state.effects.entries()].filter(([, e]) => e.status === "UNKNOWN");
    assert.equal(unknown.length, 1, "precondition: exactly one effect is unaccounted for");
    assert.equal(unknown[0][1].kind, "shell.run");

    // THE OBSERVABLE.
    assert.equal(r.out.phase, "QUARANTINED",
      `a mission whose contract PASSED and whose only obstacle is an effect nobody can account for must be quarantined, not thrown away (got ${r.out.phase}: ${r.out.reason})`);
    assert.equal(r.state.phase, "QUARANTINED");

    // Exactly one interrupt, naming the effect — E3's own words.
    const q = typed(r.events, "MissionQuarantined");
    assert.equal(q.length, 1, "E3: exactly one interrupt, not none and not two");
    assert.equal(q[0].payload.effect, unknown[0][0], "the interrupt must name the effect that caused it");
    assert.equal(q[0].payload.verdict, "PASS",
      "the interrupt must carry the verdict, or the user cannot tell whether there is work worth keeping");
    assert.match(q[0].payload.question, /cannot tell/);

    // And the half that must never move.
    assert.equal(typed(r.events, "MissionCompleted").length, 0,
      "an unaccounted-for effect must never produce a completion — all-effects-resolved is untouched");
  });

  test("the work is still on the ledger and still refused — quarantine is not a quiet pass", async () => {
    const m = mission({ bareShellRun: true });
    const r = await runIt(m);
    assertTheRunHappened(r, m.repo);

    const rejected = typed(r.events, "CompletionRejected");
    assert.equal(rejected.length, 1, "completion must still have been REFUSED before the quarantine");
    assert.ok(rejected[0].payload.failedGuards.includes("all-effects-resolved"),
      "the guard that refuses an unaccounted-for effect must still be the thing that refused");
    assert.deepEqual(rejected[0].payload.openFrontier.map((f) => f.split(":")[0]), ["unknown-effect"]);
    assert.equal(typed(r.events, "MissionCompleted").length, 0);
    // The phase is not ABANDONED and not COMPLETED: it is the one state that
    // means "a human has to look", and there is a way back out of it.
    assert.equal(r.state.phase, "QUARANTINED");
    assert.ok(check("QUARANTINED", "EXECUTING", { state: r.state, frontier: [], resolution: { author: "founder", answer: "it landed" } }).ok,
      "a quarantine a human cannot answer is an abandonment with a nicer name");
  });

  test("nothing is launched into a mission that is waiting on a human", async () => {
    // THE OBSERVABLE FOR THE SECOND HALF OF THE FIX, and it needed its own test.
    //
    // `attemptCompletion()` moves the phase; the supervisor loop has to STOP.
    // Measured 2026-09-18 by mutation: deleting the `if (outcome.quarantined)`
    // return in `run()` left every assertion in the test above green — the
    // mission still ended QUARANTINED, because `QUARANTINED` is terminal at the
    // top of the next iteration — while the loop first fell through and launched
    // a second participant into a mission that was already waiting on a human.
    // A guard nothing can see is not a guard (rule 11), so here is the thing
    // that sees it: the launch count. One with the fix, two without.
    //
    // It also matters for a second reason the count makes concrete: the second
    // launch is billed. Four of the seven measured missions would have paid for
    // a participant whose mission could not legally move.
    const m = mission({ bareShellRun: true });
    const r = await runIt(m);
    assertTheRunHappened(r, m.repo);
    assert.equal(r.state.phase, "QUARANTINED", "precondition: this mission must have quarantined");

    const launches = typed(r.events, "ParticipantLaunchResult");
    assert.equal(launches.length, 1,
      `a quarantined mission must not be handed to another participant — ${launches.length} launches recorded`);
    assert.equal(r.out.launches, 1);

    // And nothing at all happens after the interrupt except the phase change
    // that records it. An event stream that keeps moving past a quarantine is a
    // quarantine in name only.
    const qSeq = typed(r.events, "MissionQuarantined")[0].seq;
    const after = r.events.filter((e) => e.seq > qSeq).map((e) => e.type);
    assert.deepEqual(after, ["MissionPhaseChanged", "SupervisorDecision"],
      `only the phase change and its decision may follow the interrupt, got: ${after.join(", ")}`);
  });

  // ── RULE 13: THE GATE, WATCHED REFUSING. TWICE. ─────────────────────────────

  test("a mission with nothing unaccounted for still COMPLETES", async () => {
    const m = mission({ bareShellRun: false });
    const r = await runIt(m);
    assertTheRunHappened(r, m.repo);

    assert.equal(r.out.phase, "COMPLETED",
      `the ordinary success path must be untouched (got ${r.out.phase}: ${r.out.reason})`);
    assert.equal(typed(r.events, "MissionQuarantined").length, 0,
      "nothing was unaccounted for, so nothing may wake a human — E3 is the ONLY reason the user is woken");
    assert.equal(typed(r.events, "MissionCompleted").length, 1);
  });

  test("a FAILING mission with nothing unaccounted for still ABANDONS", async () => {
    // The contract asks for a word the participant never writes, so the verdict
    // FAILS on its merits and no effect is ever unaccounted for.
    const m = mission({ bareShellRun: false, body: "wrong", contractRun: "grep -q done work.txt" });
    const r = await runIt(m);
    const verdicts = assertTheRunHappened(r, m.repo);

    assert.equal(verdicts.at(-1).payload.verdict, "FAIL", "precondition: this contract must really fail");
    assert.equal(r.out.phase, "ABANDONED",
      `a mission that is simply wrong must still abandon — quarantine is for what cannot be MEASURED, not for what was measured and failed (got ${r.out.phase})`);
    assert.equal(typed(r.events, "MissionQuarantined").length, 0);
    assert.equal(typed(r.events, "MissionCompleted").length, 0);
  });

  test("the supervisor refuses to raise an interrupt it has no question for", () => {
    // MEASURED BY MUTATION, 2026-09-18: deleting BOTH emptiness guards inside
    // `quarantineOnUnknownEffect` — the `!unknown.length` early return and the
    // `check()` — left all six tests above green. Not because the guards do
    // nothing, but because no full-run test in this file can reach the call with
    // an empty UNKNOWN set: the passing mission returns `done` before it, and the
    // failing one is parked in REPAIRING and never re-enters VERIFYING. A check
    // no test can reach is the thing CLAUDE.md rule 11 is about, so it is
    // exercised here at its own layer instead (rule 6).
    //
    // The observable: `null`. Broken, it appends a `MissionQuarantined` naming
    // nothing and then throws GuardViolation out of the supervisor — waking a
    // human over an effect that does not exist, or ending the night with a
    // stack trace, depending on which half was removed.
    const m = mission({ bareShellRun: false });
    const ctx = () => ({ state: fold(m.log.read()), frontier: [] });
    transition(m.log, "EXECUTING", "VERIFYING", ctx(), "test");

    const sv = new Supervisor({ log: m.log, repo: m.repo, registry: m.registry, failover: ["script"], stdio: "ignore" });
    const before = m.log.read().length;
    assert.equal(sv.quarantineOnUnknownEffect({ verdict: "FAIL", results: [] }), null,
      "a mission with nothing unaccounted for has no question to wake anyone with");
    assert.equal(m.log.read().length, before,
      "and it must write nothing to the ledger while declining");
  });

  test("the transition itself refuses when no effect is unaccounted for", () => {
    // The unit half of the same claim, at the layer the guard lives at (rule 6):
    // the new door into QUARANTINED is not a door anything may walk through.
    const none = { state: { effects: new Map([["e1", { status: "COMMITTED", kind: "file.write" }]]) }, frontier: [] };
    const one = { state: { effects: new Map([["e1", { status: "UNKNOWN", kind: "shell.run" }]]) }, frontier: [] };
    assert.equal(check("VERIFYING", "QUARANTINED", none).ok, false,
      "a mission with every effect accounted for must not be able to reach the interrupting state");
    assert.deepEqual(check("VERIFYING", "QUARANTINED", none).violations, ["unknown-effect-present"]);
    assert.equal(check("VERIFYING", "QUARANTINED", one).ok, true);
  });
});
