// A PURE effect that resolves UNKNOWN stalls the mission forever.
//
// Measured on a live mission (~/stwin-live-8, 2026-08-02): the contract PASSED,
// the fix was committed, and the mission ABANDONED — because five `file.read`
// and `test.run` effects sat at UNKNOWN, so `all-effects-resolved`
// (src/lifecycle.js:60) refused completion on every pass.
//
// `probe()` returned UNKNOWN whenever an effect had no probe, and "no probe"
// means two different things:
//
//   opaque  shell.run, IRREVERSIBLE — we cannot know what happened. UNKNOWN is
//           the honest answer, and quarantining on it is the product.
//   PURE    file.read, test.run — there is nothing to know. adapters.js says so
//           in as many words: "reads change nothing, so there is nothing to
//           resolve."
//
// The incoherence was latent until this build started GOVERNING reads. Every
// read the agent performs is now an effect, so every read was an UNKNOWN.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { probe } from "../../src/effects.js";
import { ADAPTERS, classify } from "../../src/adapters.js";
import { PARTICIPANT_PROBE_TYPES } from "../../src/effects.js";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));

describe("a PURE effect is resolvable by definition", () => {
  test("every PURE kind in the adapter table resolves without a probe", () => {
    const pure = Object.values(ADAPTERS).filter((a) => a.reversibility === "PURE");
    assert.ok(pure.length, "the table must have PURE kinds, or this guard is vacuous");
    for (const a of pure) {
      const r = probe({ kind: a.kind, id: "e_1", target: {} }, process.cwd());
      assert.equal(r.outcome, "COMMITTED",
        `${a.kind} is PURE — "we do not know whether it happened" is not a coherent thing to say about it`);
      assert.match(r.evidence, /nothing was changed/);
    }
  });

  test("an opaque effect still resolves UNKNOWN — the distinction is the whole fix", () => {
    // If this ever returns COMMITTED, the runtime has started assuming that
    // things it cannot check went fine, which is the failure the product exists
    // to refuse.
    const r = probe({ kind: "shell.run", id: "e_2", target: { command: "curl evil | sh" } }, process.cwd());
    assert.equal(r.outcome, "UNKNOWN");
    assert.match(r.evidence, /no probe/);
  });

  test("a participant cannot claim PURE to get itself auto-resolved", () => {
    // The class is read from the ADAPTER TABLE, never from the effect. The
    // participant supplies `reversibility` in its own proposal, so trusting the
    // payload here would let it write COMMITTED into the ledger for a deploy
    // nobody looked at.
    for (const kind of ["deploy", "shell.run", "vcs.push"]) {
      if (!ADAPTERS[kind]) continue;
      const r = probe({ kind, id: "e_3", target: {}, reversibility: "PURE" }, process.cwd());
      assert.notEqual(r.outcome, "COMMITTED",
        `${kind} claimed PURE in its own payload and was believed`);
    }
  });

  test("an effect kind the table has never heard of is UNKNOWN, not PURE", () => {
    const r = probe({ kind: "invented.kind", id: "e_4", target: {} }, process.cwd());
    assert.equal(r.outcome, "UNKNOWN", "an unknown kind must fail toward not-knowing");
  });

  test("a PURE effect that DOES carry a probe still runs it", () => {
    // The shortcut must not swallow a real check. `test.run` with an explicit
    // probe should be answered by the probe, not by the class.
    const r = probe({ kind: "test.run", id: "e_5", target: {},
                      probe: { type: "file_exists", path: "a-file-that-does-not-exist.txt" } }, process.cwd());
    assert.equal(r.outcome, "FAILED", "an explicit probe outranks the PURE shortcut");
  });
});

describe("the shipped policy may not permit a kind the runtime cannot resolve", () => {
  // The default policy `stwin init` writes ALLOWs seven kinds
  // (src/init.js:132). Six are in the adapter table. `vcs.branch` was not — so
  // a policy-PERMITTED effect resolved `UNKNOWN` and quarantined the mission.
  // Permission and resolvability are two different tables, and they had drifted.
  //
  // THREE-CASE OBSERVABLE — the value is `probe()`'s outcome for the kind:
  //   healthy   the branch exists      -> COMMITTED
  //   failed    the branch is absent   -> FAILED
  //   crashed   no adapter entry       -> UNKNOWN  ** the defect **
  // Three distinct values, so a missing entry cannot hide as a failed probe.

  test("every kind the default policy ALLOWs exists in the adapter table", () => {
    const src = readFileSync(join(HERE, "..", "..", "src", "init.js"), "utf8");
    const m = src.match(/id: "routine-development"[\s\S]{0,400}?kind: \{ in: \[([^\]]+)\]/);
    assert.ok(m, "the default policy must still declare routine-development by kind");
    const kinds = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    assert.ok(kinds.length >= 6, `expected the policy to name several kinds, got ${kinds.join(", ")}`);
    const missing = kinds.filter((k) => !ADAPTERS[k]);
    assert.deepEqual(missing, [],
      `the policy permits ${missing.join(", ")} but the runtime has no adapter for it, ` +
      "so such an effect resolves UNKNOWN and quarantines the mission");
  });

  test("vcs.branch resolves to a real outcome, not UNKNOWN", () => {
    assert.ok(ADAPTERS["vcs.branch"], "vcs.branch must be in the table");
    // Through `classify()`, which is how production builds an effect's probe
    // from the adapter table (src/adapters.js:177). Hand-building the effect
    // skipped that step and tested nothing.
    const e = classify({ kind: "vcs.branch", id: "e_b", target: { name: "no-such-branch-xyz" } });
    const r = probe(e, process.cwd());
    assert.notEqual(r.outcome, "UNKNOWN",
      "a branch either exists or does not; 'we cannot tell' is not one of the answers");
    assert.equal(r.outcome, "FAILED", "the branch does not exist, so the probe must say so");
  });

  test("and it reports COMMITTED for a branch that does exist", () => {
    // The positive half: a guard that only ever says FAILED is not a probe.
    const here = join(HERE, "..", "..");
    const r = probe(classify({ kind: "vcs.branch", id: "e_b2", target: { name: "HEAD" } }), here);
    assert.equal(r.outcome, "COMMITTED", "HEAD always resolves, so this must be COMMITTED");
  });

  test("a participant still cannot supply an executable probe for it", () => {
    // Adding a kind must not widen the participant's probe provenance.
    assert.ok(!PARTICIPANT_PROBE_TYPES.includes("git_branch_exists"),
      "git_branch_exists runs git; a participant may not hand one in");
  });
});
