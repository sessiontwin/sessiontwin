// Finding 24-a — guard violations wrote nothing to the ledger.
//
// The README's claim is that every refusal names the guard that refused it, in the
// ledger, forever. That was true of `CompletionRejected` and `EffectDenied` and of
// nothing else in the state machine: `transition()` computed the verdict, threw
// `GuardViolation`, and died without appending. So the strongest evidence this
// runtime produces — a guard refusing to advance a mission — existed only on
// whoever's terminal was attached at the time.
//
// Reproduced with a contract of `run: "false"` (always fails, so `complete` always
// rejects into REPAIRING) and two repairs declaring the *same* strategy:
//
//     ✗ repair refused — distinct-strategy
//     RepairStarted events (each increments s.repairs): 2
//     REPAIRING -> EXECUTING transitions (repairs that actually ran): 1
//     any event naming distinct-strategy as FAILED: NO
//
// Two defects in one finding, and both are here:
//
//   (a) the refusal left no trace at all;
//   (b) `RepairStarted` was appended *before* the transition that rejects it, so a
//       refused repair was still charged. Three refusals exhaust a cap of three
//       with one repair actually run — the mission is out of headroom for work it
//       never did.
//
// The guard for (a) goes in `transition()` rather than at each call site, for the
// same reason as 6-a: a list of patched callers is this repository's own defect
// class. Every current and future caller records its refusals by construction.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A mission whose contract can never pass, so `complete` always rejects and the
 *  mission lands in REPAIRING — the one state from which a repair can be declared. */
function repairing() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-refusal-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-refusal-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "false", expect: { exit: 0 } }],
    independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys };
  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  must("node", [CLI, "start", "ship it"], { cwd: repo, env }, { what: "stwin start" });
  // `complete` is refused (exit 5) and moves the mission to REPAIRING.
  m.cli("complete");
  return m;
}

/** Every event that names a guard as having failed, whatever the event is called.
 *  Deliberately not keyed to one event type: the claim is that the refusal is
 *  recorded and names the guard, not that it is spelled a particular way. */
const refusalsNaming = (events, guard) =>
  events.filter((e) => (e.payload?.violations ?? []).includes(guard)
    || (e.payload?.guards ?? []).some((g) => g.guard === guard && g.ok === false));

const countOf = (events, type) => events.filter((e) => e.type === type).length;
const repairsRun = (events) =>
  events.filter((e) => e.type === "MissionPhaseChanged"
    && e.payload.from === "REPAIRING" && e.payload.to === "EXECUTING").length;

describe("a refusal names the guard that refused it, in the ledger", () => {
  test("a refused transition is recorded, not just printed", () => {
    const m = repairing();
    try {
      // One legitimate repair, so `lastStrategy` is set and the next identical one
      // must be refused by `distinct-strategy`.
      const ok = m.cli("repair", "--strategy", "widen the parser");
      assert.equal(ok.status, 0, `harness failure — the first repair must be allowed: ${ok.stderr}`);
      m.cli("complete");                              // back to REPAIRING

      const before = m.events().length;
      const refused = m.cli("repair", "--strategy", "widen the parser");

      assert.notEqual(refused.status, 0,
        "harness failure — an identical strategy must be refused, or this test proves nothing");
      assert.match(refused.stdout + refused.stderr, /distinct-strategy/,
        "harness failure — the refusal must name the guard on stderr too");

      const after = m.events();
      assert.ok(after.length > before,
        `the refusal appended nothing: the ledger is ${after.length} events before and after, so the only record of it was on a terminal`);
      assert.equal(refusalsNaming(after, "distinct-strategy").length, 1,
        `no event in the ledger names distinct-strategy as the guard that refused: ${JSON.stringify(after.slice(before).map((e) => e.type))}`);
    } finally { m.cleanup(); }
  });

  test("a refused repair is not charged against the repair cap", () => {
    const m = repairing();
    try {
      const ok = m.cli("repair", "--strategy", "widen the parser");
      assert.equal(ok.status, 0, `harness failure — the first repair must be allowed: ${ok.stderr}`);
      m.cli("complete");

      m.cli("repair", "--strategy", "widen the parser");   // refused
      m.cli("repair", "--strategy", "widen the parser");   // refused again

      const events = m.events();
      // The distinguishing observable: RepairStarted is what increments
      // `s.repairs` (src/state.js:143), so it must never outnumber the repairs
      // that actually happened.
      assert.equal(countOf(events, "RepairStarted"), repairsRun(events),
        `${countOf(events, "RepairStarted")} repairs charged against ${repairsRun(events)} that ran — refused repairs are eating the cap`);
      assert.equal(countOf(events, "RepairStarted"), 1,
        "exactly one repair was allowed, so exactly one may be charged");
    } finally { m.cleanup(); }
  });

  test("a repair that IS allowed is still recorded and still charged", () => {
    // The other side. Never appending RepairStarted would satisfy both tests above
    // while destroying the repair cap entirely — a mission could then repair
    // forever.
    const m = repairing();
    try {
      const ok = m.cli("repair", "--strategy", "widen the parser");
      assert.equal(ok.status, 0, `the legitimate repair must succeed: ${ok.stderr}`);

      const events = m.events();
      assert.equal(countOf(events, "RepairStarted"), 1,
        "an allowed repair must be recorded, or the cap counts nothing");
      assert.equal(repairsRun(events), 1,
        "and it must have actually moved REPAIRING -> EXECUTING");
      const rs = events.find((e) => e.type === "RepairStarted");
      assert.equal(rs.payload.strategy, "widen the parser",
        "and the ledger must say what was tried");
    } finally { m.cleanup(); }
  });

  test("the refusal event does not disturb the fold", () => {
    // A new event type is only safe if every reader ignores what it does not know.
    // `status` folds the whole ledger, so it is the cheapest proof that the added
    // event is inert to existing readers — and it exercises 6-a's integrity gate
    // over a ledger containing the new type.
    const m = repairing();
    try {
      m.cli("repair", "--strategy", "widen the parser");
      m.cli("complete");
      m.cli("repair", "--strategy", "widen the parser");   // refused → appends

      const st = m.cli("status");
      assert.equal(st.status, 0, `status must still read a ledger holding a refusal event: ${st.stderr}`);
      assert.match(st.stdout, /intact/, "and the chain must still verify over it");
    } finally { m.cleanup(); }
  });
});
