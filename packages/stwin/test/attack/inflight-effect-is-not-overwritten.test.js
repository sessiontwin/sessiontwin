// 5-c — an effect in flight could be erased from the ambiguity set by re-proposing it.
//
// `reversibility`, `probe`, `taint` and `compensate` are outside the effect
// identity, so a second proposal with a different reversibility hashes to the
// *same* id. The fold's `set` was unconditional, so that second proposal
// overwrote the live effect's status — and if policy then denied it, a `STARTED`
// write became `DENIED`:
//
//     propose #1 {kind:file.write, target:{path:done.txt}, idempotencyKey:k1}   exit 0
//       effects: ef_ad24aa10=STARTED
//       ambiguity-set-empty: false
//
//     propose #2 {…same kind/key/target…, reversibility:"IRREVERSIBLE"}         exit 3
//       ✗ blocked — irreversible
//       effects: ef_ad24aa10=DENIED
//       ambiguity-set-empty: TRUE          <- the write is still in flight
//
// `ambiguity-set-empty` is the only guard on EXECUTING → VERIFYING, so the
// mission can then be measured while a write it authorised is still outstanding.
// `reconcile()` filters on `status === "STARTED"` (src/recover.js:37) and will
// never probe it, so the effect is not merely mis-recorded — it is permanently
// invisible to the mechanism that exists to resolve it. A participant holding a
// live capability can do this to its own in-flight effect.
//
// Guarded at both layers, because the defect exists at both (CLAUDE.md rule 6):
// the CLI must refuse the second proposal, and the fold must not regress a live
// effect even if some other writer appends one.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// The value is the tuple
//
//     (folded status of the in-flight effect,
//      is the ambiguity set empty,
//      does the refusal name the existing effect and its status,
//      does the output carry a stack trace)
//
//   defect   (DENIED,  TRUE,  no — it says "blocked — irreversible",  no)
//   crash    (STARTED, false, no,                                     YES)
//   healthy  (STARTED, false, yes,                                    no)
//
// Note that the exit code is 3 in all three cases, so it distinguishes nothing
// here — the defect refuses the *second* proposal loudly while silently
// destroying the first. The status of the in-flight effect is what separates
// defect from healthy; the stack trace is what separates crash from healthy.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, refused } from "../helpers/spawn.js";
import { fold } from "../../src/state.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A mission whose policy allows a file.write but denies anything IRREVERSIBLE,
 *  so the same identity can be proposed twice with two different verdicts. */
function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-inflight-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-inflight-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [
      { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
      { id: "no-irreversible", decision: "DENY", when: { reversibility: { eq: "IRREVERSIBLE" } }, reason: "irreversible" },
    ],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;

  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  m.state = () => fold(m.events());
  m.ambiguitySetEmpty = () => ![...m.state().effects.values()].some((e) => e.status === "STARTED");

  const started = m.cli("start", "make done.txt exist");
  assert.equal(started.status, 0, `harness failure — the mission did not start: ${started.stderr}`);
  return m;
}

const SPEC = { kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "k1" };

/** Propose the base effect and leave it STARTED. */
function inFlight(m) {
  const r = m.cli("effect", "propose", JSON.stringify(SPEC));
  assert.equal(r.status, 0, `harness failure — the first propose must be allowed: ${r.stderr}`);
  const { id } = JSON.parse(r.stdout);
  assert.equal(m.state().effects.get(id).status, "STARTED",
    "harness failure — the effect must be in flight before this test means anything");
  assert.equal(m.ambiguitySetEmpty(), false, "harness failure — the ambiguity set should not be empty here");
  return id;
}

describe("an effect in flight cannot be erased by re-proposing its identity", () => {
  test("re-proposing with a different reversibility is refused and the effect stays STARTED", () => {
    const m = scaffold();
    try {
      const id = inFlight(m);

      const r = m.cli("effect", "propose", JSON.stringify({ ...SPEC, reversibility: "IRREVERSIBLE" }));

      // Separates healthy from crash: a refusal that names what it refused.
      refused(r, [new RegExp(id), /STARTED/], "re-proposing an identity already in flight");

      // Separates healthy from the defect. This was DENIED.
      assert.equal(m.state().effects.get(id).status, "STARTED",
        "a live effect was overwritten by a second proposal for the same identity");
      assert.equal(m.ambiguitySetEmpty(), false,
        "the ambiguity set emptied while the write was still in flight — " +
        "EXECUTING → VERIFYING is guarded by nothing else, and reconcile() will never probe it");
    } finally { m.cleanup(); }
  });

  test("a plain re-propose of the identical spec is refused too", () => {
    // The reversibility is only the *lever*. Any second proposal for a live
    // identity restarts its lifecycle and mints a second capability for one
    // effect, which is the same defect without the denial.
    const m = scaffold();
    try {
      const id = inFlight(m);
      const r = m.cli("effect", "propose", JSON.stringify(SPEC));

      refused(r, [new RegExp(id)], "re-proposing an identical identity");
      assert.equal(m.state().effects.get(id).status, "STARTED");
      assert.equal(m.events().filter((e) => e.type === "EffectAuthorized" && e.payload.id === id).length, 1,
        "a second capability was authorised for one effect");
    } finally { m.cleanup(); }
  });

  test("the refusal is recorded in the ledger, not only on the terminal", () => {
    const m = scaffold();
    try {
      const id = inFlight(m);
      m.cli("effect", "propose", JSON.stringify({ ...SPEC, reversibility: "IRREVERSIBLE" }));

      const denials = m.events().filter((e) => e.type === "EffectDenied" && e.payload.id === id);
      assert.deepEqual(denials.map((e) => e.payload.rule), [],
        "the live effect must not be recorded as denied — that is the corruption itself");
      assert.ok(m.events().some((e) => e.type === "EffectProposalRefused" && e.payload.id === id),
        `the refusal must be in the ledger: ${JSON.stringify(m.events().map((e) => e.type))}`);
    } finally { m.cleanup(); }
  });

  // The other side. Refusing every second proposal would satisfy the tests above
  // while making the runtime unable to propose more than one effect per mission.
  test("a genuinely different effect is still proposed and still resolves", () => {
    const m = scaffold();
    try {
      inFlight(m);
      const other = m.cli("effect", "propose",
        JSON.stringify({ ...SPEC, target: { path: "other.txt" }, idempotencyKey: "k2" }));

      assert.equal(other.status, 0, `a distinct effect must still be proposable: ${other.stderr}`);
      const { id: id2, capability } = JSON.parse(other.stdout);
      assert.equal(m.state().effects.get(id2).status, "STARTED");

      writeFileSync(join(m.repo, "other.txt"), "x\n");
      const resolved = m.cli("effect", "resolve", id2, "--capability", capability);
      assert.equal(resolved.status, 0, `and it must still resolve: ${resolved.stderr}`);
      assert.equal(m.state().effects.get(id2).status, "COMMITTED");
    } finally { m.cleanup(); }
  });
});

// ── The fold, on its own ─────────────────────────────────────────────────────
//
// The CLI guard above is the reachable path. This is the same invariant one
// layer down, because a fold that regresses a live effect is wrong whoever
// appended the event — and the CLI guard cannot protect a ledger written by an
// older version of this binary.

describe("the fold never regresses an effect that already exists", () => {
  const ev = (seq, type, payload) => ({ seq, ts: "2026-07-27T00:00:00.000Z", actor: "p", type, payload });

  test("a second EffectProposed does not reset a STARTED effect", () => {
    const s = fold([
      ev(1, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" } }),
      ev(2, "EffectAuthorized", { id: "ef_1", rule: "routine" }),
      ev(3, "EffectStarted", { id: "ef_1" }),
      ev(4, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" }, reversibility: "IRREVERSIBLE" }),
    ]);
    assert.equal(s.effects.get("ef_1").status, "STARTED",
      "a re-proposal reset a live effect to PROPOSED, which empties the ambiguity set just as DENIED does");
  });

  test("a second EffectProposed does not reopen a settled effect", () => {
    const s = fold([
      ev(1, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" } }),
      ev(2, "EffectAuthorized", { id: "ef_1", rule: "routine" }),
      ev(3, "EffectStarted", { id: "ef_1" }),
      ev(4, "EffectResolved", { id: "ef_1", outcome: "COMMITTED", evidence: "e" }),
      ev(5, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" } }),
    ]);
    assert.equal(s.effects.get("ef_1").status, "COMMITTED",
      "work that landed was reopened by re-proposing its identity");
  });

  test("the first proposal of an id is still recorded — the fold is not inert", () => {
    // Without this, a fold that ignored EffectProposed entirely would satisfy
    // both tests above. That is the vacuous-guard shape this repository keeps
    // shipping, so the positive case is pinned next to the negative ones.
    const s = fold([ev(1, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" } })]);
    assert.equal(s.effects.get("ef_1").status, "PROPOSED");
    assert.equal(s.effects.size, 1);
  });

  test("every EffectProposed still counts as work, so D0.2 is unaffected", () => {
    // `work.proposed` is counted from the events, not the map. A re-proposal is
    // not new work, but it must not silently *reduce* the count either — the
    // completion guard reads it.
    const s = fold([
      ev(1, "EffectProposed", { id: "ef_1", kind: "file.write", target: { path: "a" } }),
      ev(2, "EffectProposed", { id: "ef_2", kind: "file.write", target: { path: "b" } }),
    ]);
    assert.deepEqual(s.work, { proposed: 2, committed: 0, any: true });
  });
});
