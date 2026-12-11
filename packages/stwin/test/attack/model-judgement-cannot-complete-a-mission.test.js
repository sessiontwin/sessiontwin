// G0.2 / AUDIT F8 — `non-model-judged-predicate-passed`, exercised with a model
// judgement actually present.
//
//     src/lifecycle.js:69-70
//       "non-model-judged-predicate-passed": (c) =>
//         (c.verdict?.results || []).some((r) => r.status === "PASS" && r.judged !== "model"),
//
// AUDIT F8 observed that all 14 `judged:` emissions in src/ and bin/ are the
// literal "deterministic", and that the only "model" string in production code is
// the guard's own comparison. The guard therefore reduces to
// `some(status === "PASS")` on every run the product can currently produce, and
// cannot fail.
//
// ── LATENT, NOT LIVE — and this file is the proof, not the argument ──────────
//
// Nothing in this build can emit `judged: "model"`. There is no model-judged
// predicate kind: PREDICATE_KINDS (src/verify.js) and runPredicate's 15 return
// sites hard-code "deterministic". So the README's claim that a mission may never
// complete on a model's opinion alone holds **by construction** today — the guard
// is forward-defence for a predicate kind that does not exist yet.
//
// That is exactly the condition under which a guard rots unnoticed: it is never
// exercised, so nothing would report it if someone later added a model-judged
// predicate and the guard had drifted. This file exercises it with a synthetic
// verdict, so the day that predicate kind arrives, the guard is already known to
// work rather than assumed to.
//
// Per the instruction: do NOT change completion semantics. Nothing in src/ or
// bin/ is touched by this commit — this is a test over existing behaviour.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// Value is the violations list from check(), never an exit code (R10).
//
//     (all-model verdict refused by name, mixed verdict allowed, no-PASS refused)
//
//   defect   (no,  yes, yes)   guard ignores `judged`; a model opinion completes
//   healthy  (YES, yes, yes)
//   broken   (YES, NO,  yes)   over-tight: a real deterministic PASS blocked by
//                              the mere presence of a model-judged sibling
//
// The mixed case is load-bearing. The guard's contract is "at least one passing
// predicate was not model-judged", not "no predicate was model-judged" — a fix
// that refused any verdict containing a model judgement would satisfy case 1 and
// silently break every mission that mixes the two.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { check } from "../../src/lifecycle.js";

const GUARD = "non-model-judged-predicate-passed";

function ctxWith(results) {
  return {
    state: {
      participant: "script",
      phase: "VERIFYING",
      effects: new Map(),
      crashes: [],
      handovers: [],
      work: { proposed: 1, committed: 1, any: true },
      contract: { independence: "required", invariants: [], outcomes: [] },
      repairs: 0,
    },
    frontier: [],
    verdict: { verdict: "PASS", verifier: "independent-verifier", results },
  };
}

describe("a model judgement alone cannot complete a mission", () => {
  test("every passing predicate model-judged: refused, and the guard is named", () => {
    const out = check("VERIFYING", "COMPLETED", ctxWith([
      { id: "looks-right", status: "PASS", judged: "model", detail: "the model says it is fine" },
      { id: "also-model", status: "PASS", judged: "model", detail: "and again" },
    ]));
    assert.ok(out.violations.includes(GUARD),
      `a verdict carried entirely by model opinion must be refused by ${GUARD}; ` +
      `got ${JSON.stringify(out.violations)}`);
  });

  test("mixed: one deterministic PASS beside a model PASS is enough — not over-tight", () => {
    const out = check("VERIFYING", "COMPLETED", ctxWith([
      { id: "looks-right", status: "PASS", judged: "model", detail: "opinion" },
      { id: "tests", status: "PASS", judged: "deterministic", detail: "npm test" },
    ]));
    assert.ok(!out.violations.includes(GUARD),
      "the contract is 'at least one passing predicate was not model-judged', not " +
      "'no predicate was model-judged' — refusing this would break every mixed contract");
  });

  test("a model PASS beside a deterministic FAIL is still refused", () => {
    const out = check("VERIFYING", "COMPLETED", ctxWith([
      { id: "looks-right", status: "PASS", judged: "model", detail: "opinion" },
      { id: "tests", status: "FAIL", judged: "deterministic", detail: "npm test exited 1" },
    ]));
    assert.ok(out.violations.includes(GUARD),
      "the only non-model predicate failed, so nothing non-model passed");
  });

  test("the premise: nothing in this build can emit a model judgement", async () => {
    // If this ever fails, F8 has become LIVE and the guard is load-bearing rather
    // than forward-defence — re-read the three cases above before touching it.
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

    const emitters = [];
    for (const [dir, files] of [["src", readdirSync(join(root, "src"))],
                                ["bin", readdirSync(join(root, "bin"))]]) {
      for (const f of files.filter((x) => x.endsWith(".js"))) {
        const src = readFileSync(join(root, dir, f), "utf8");
        for (const m of src.matchAll(/judged:\s*"([a-z]+)"/g)) {
          if (m[1] !== "deterministic") emitters.push(`${dir}/${f}: judged: "${m[1]}"`);
        }
      }
    }
    assert.deepEqual(emitters, [],
      "a production site now emits a non-deterministic judgement — F8 is live, and " +
      "the guard above is no longer merely forward-defence");
  });
});
