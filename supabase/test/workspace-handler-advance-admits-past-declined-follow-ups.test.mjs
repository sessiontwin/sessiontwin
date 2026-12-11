/**
 * A FOLLOW-UP THE USER APPROVED IS ADMITTED, HOWEVER MANY THE USER DECLINED BEFORE IT.
 *
 * The measured defect (audit F24, 2026-09-29). The Twin's ADMIT read in
 * `advance` took answered `twin-subscription` cards with `objective_id` null,
 * oldest answer first, `.limit(TWIN_ADMIT_CAP)` — and nothing else. A card the user
 * answered "deny", or one a machine credential answered (`answered_by` null),
 * is refused by `admissionFor` and never linked to an objective, so it stayed
 * in that window on every tick. Once TWIN_ADMIT_CAP of them existed, every
 * card the user approved afterwards was never read: no objective, no mission, and
 * `advance` still answered 200 with `admitted: []`.
 *
 * Reproduced through the REAL `workspace/index.ts` by the probe beside the
 * harness, not reasoned about. This suite asserts on BEHAVIOUR (rows the tick
 * wrote), never on the source text.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-admit-past-declined-probe.mjs",
);

let denoAvailable = true;
let results = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  results = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "admission works".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — this file proved nothing. CI installs it via "
      + "denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("every tick reached the Twin and its ADMIT read did not fail", () => {
    for (const name of ["control", "denied", "machine"]) {
      for (const t of results[name].ticks) {
        assert.equal(t.status, 200, `${name}: advance did not answer 200`);
        assert.equal(t.admit_error, null, `${name}: the ADMIT read failed — ${t.admit_error}`);
      }
    }
  });

  it("the noise is sized from the handler's own cap, on both sides of it", () => {
    assert.ok(results.cap >= 1);
    assert.equal(results.control.noise, results.cap - 1);
    assert.equal(results.denied.noise, results.cap);
    assert.equal(results.machine.noise, results.cap);
  });

  it("control: with fewer than TWIN_ADMIT_CAP declined cards the fixture admits", () => {
    // Without this, a fixture that can never admit would make the two
    // assertions below fail for a reason that is not the defect.
    assert.ok(results.control.approved_objective_id, "the fixture admits nothing even with room in the window");
    assert.equal(results.control.objectives, 1);
  });
});

describe("declined cards do not starve the one the user approved", () => {
  it("after TWIN_ADMIT_CAP cards the user answered 'deny', the approved one still becomes an objective", () => {
    const r = results.denied;
    assert.ok(
      r.approved_objective_id,
      `3 ticks, no objective for the card the user approved; every tick re-read the same ${results.cap} `
      + `declined cards: ${JSON.stringify(r.ticks[2])}`,
    );
  });

  it("and exactly one objective exists — no declined card was admitted on the way", () => {
    assert.equal(results.denied.objectives, 1);
    assert.equal(results.denied.noise_linked, 0);
  });
});

describe("machine-answered cards do not starve it either", () => {
  it("after TWIN_ADMIT_CAP cards answered by a machine credential, the approved one still becomes an objective", () => {
    const r = results.machine;
    assert.ok(
      r.approved_objective_id,
      `3 ticks, no objective for the card the user approved; every tick re-read the same ${results.cap} `
      + `machine-answered cards: ${JSON.stringify(r.ticks[2])}`,
    );
  });

  it("and a machine's 'approve' still admits nothing (§19)", () => {
    assert.equal(results.machine.objectives, 1);
    assert.equal(results.machine.noise_linked, 0);
  });
});

/*
 * THE REFUSAL IS STILL SAID OUT LOUD — IT JUST NO LONGER TAKES A SLOT.
 *
 * The first repair of F24 narrowed the ADMIT read to rows that can be admitted
 * and, with it, silenced every `not_approving` and `not_human` refusal: those
 * rows were never read, so `admit_refused` was [] for a machine's "approve" and
 * for every card the user declined. `scripts/twin-chain-check.sh` caught it on a real
 * cluster ("and the refusal names why, rather than failing silently"). The
 * refusals are reported by a separate read that does not compete with the card
 * the user approved for a place in the admit window.
 */
describe("the refusals are reported, and do not cost the approved card its slot", () => {
  const reasons = (t) => t.refused.filter((r) => r === "not_approving" || r === "not_human");

  it("control: every tick names each declined card as not_approving", () => {
    for (const t of results.control.ticks) {
      assert.deepEqual(reasons(t), Array(results.control.noise).fill("not_approving"), JSON.stringify(t));
    }
  });

  it("denied: every tick names the declined cards as not_approving, while the approved one is admitted", () => {
    const [first, ...rest] = results.denied.ticks;
    assert.deepEqual(first.admitted, [results.denied.approved_id], JSON.stringify(first));
    for (const t of [first, ...rest]) {
      assert.deepEqual(reasons(t), Array(results.cap).fill("not_approving"), JSON.stringify(t));
    }
  });

  it("machine: every tick names the machine-answered cards as not_human (§19), while the approved one is admitted", () => {
    const [first, ...rest] = results.machine.ticks;
    assert.deepEqual(first.admitted, [results.machine.approved_id], JSON.stringify(first));
    for (const t of [first, ...rest]) {
      assert.deepEqual(reasons(t), Array(results.cap).fill("not_human"), JSON.stringify(t));
    }
  });
});
