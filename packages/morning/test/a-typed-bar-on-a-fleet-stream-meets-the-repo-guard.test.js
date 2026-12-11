/**
 * A TYPED BAR ON A FLEET STREAM MEETS THE SAME REPO GUARD AS THE PARENT.
 *
 * ── THE DEFECT (round-1 reviewer note, measured 2026-10-01) ─────────────────
 *
 * `planClaimedFleet` resolves the fleet PARENT's done_when with
 * `resolveClaimedDoneWhen(parentRaw, { home, repo })` (commit 8e61e4c), so a
 * typed parent is refused when this package's typed-verifier program lives
 * inside the repository being verified — a grader the mission could rewrite.
 * Each STREAM's done_when went through the same resolver WITHOUT `repo`, so the
 * guard never ran for it.
 *
 * The plane's `validateFleetStreams` refuses typed bars on streams today, so
 * the cloud does not send one. The planner itself does not: stwin's
 * `validateStreams` accepts a stream whose done_when is a typed object or the
 * JSON text of one, and `resolveClaimedDoneWhen` turns either into this
 * machine's typed-verifier command. Measured on the unfixed code with
 * `repo` = this checkout: the parent with that object was refused ("lives
 * inside the repository being verified"); a stream with the same object was
 * planned, ok: true, with `lib/typed-verifier.js` from inside the repo as its
 * grader. One object, two answers, depending only on where it sat.
 *
 * ── THE CONTRACT ────────────────────────────────────────────────────────────
 *
 * The same typed object gets the same verdict on a stream as on the parent,
 * with and without `repo`: refused for the same reason when the verifier
 * program is inside the repo, planned as the same command when it is not.
 *
 * MUTATION: drop `repo` from the per-stream `resolveClaimedDoneWhen` call in
 * `planClaimedFleet` → the two "inside the repo" cases are red.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { planClaimedFleet } from "../lib/fleet-claim.js";
import { typedDoneWhenCommand, VERIFIERS } from "../lib/done-when.js";

// This package's own checkout carries lib/typed-verifier.js.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// An empty home: no operator allowlist can authorise anything here.
const HOME = mkdtempSync(join(tmpdir(), "morning-fleet-stream-typed-home-"));
process.on("exit", () => { try { rmSync(HOME, { recursive: true, force: true }); } catch { /* gone */ } });

const TYPED = Object.freeze({ verifier: "path-exists", path: "src/a/login.jsx" });

/** A fleet claim whose parent and second stream are whole-suite, and stream `a` carries `streamBar`. */
const claimWithStreamBar = (streamBar) => ({
  ok: true,
  mission_id: "m-fleet-stream-typed",
  claim_token: "morning:test:stream-typed",
  goal: "add a login page and its docs",
  fleet: true,
  max_streams: 2,
  streams: [
    { stream_key: "a", goal: "add login page", path_prefix: "src/a", done_when: streamBar },
    { stream_key: "b", goal: "add its docs", path_prefix: "docs/b", done_when: "npm-test" },
  ],
  done_when: "npm-test",
  done_when_typed: null,
});

/** The same object as the fleet PARENT's bar, the way the plane stores it. */
const claimWithParentBar = (typed) => ({
  ...claimWithStreamBar("npm-test"),
  done_when: typed.verifier,
  done_when_typed: { ...typed },
});

describe("a fleet stream's typed bar gets the parent's repo guard", () => {
  for (const [label, bar] of [
    ["as an object", () => ({ ...TYPED })],
    ["as the JSON text of one", () => JSON.stringify(TYPED)],
  ]) {
    it(`inside the repo, a typed stream bar ${label} is refused exactly as the parent is`, () => {
      const parent = planClaimedFleet(claimWithParentBar(TYPED), { home: HOME, repo: ROOT });
      assert.equal(parent.ok, false, "precondition: the parent guard refuses this object here");
      assert.match(parent.error, /lives inside the repository being verified/);

      const plan = planClaimedFleet(claimWithStreamBar(bar()), { home: HOME, repo: ROOT });
      assert.equal(plan.fleet, true);
      assert.equal(plan.ok, false,
        `stream planned with a grader inside the repo it verifies: ${JSON.stringify(plan.streams?.[0])}`);
      assert.equal(plan.phase, "done-when");
      assert.match(plan.error, /^stream a done_when refused: typed done_when refused: .*lives inside the repository being verified/);
      assert.equal(plan.blocked.missing, parent.blocked.missing);
    });

    it(`with no repo to guard, a typed stream bar ${label} is planned as the parent's would be`, () => {
      const parent = planClaimedFleet(claimWithParentBar(TYPED), { home: HOME });
      assert.equal(parent.ok, true, parent.error);

      const plan = planClaimedFleet(claimWithStreamBar(bar()), { home: HOME });
      assert.equal(plan.ok, true, plan.error);
      assert.equal(plan.streams[0].done_when, typedDoneWhenCommand(TYPED));
      assert.equal(plan.streams[0].done_when, parent.parent.doneWhen);
      assert.equal(plan.streams[1].done_when, VERIFIERS["npm-test"]);
    });
  }

  it("a whole-suite stream bar is untouched by the repo guard", () => {
    const plan = planClaimedFleet(claimWithStreamBar("npm-test"), { home: HOME, repo: ROOT });
    assert.equal(plan.ok, true, plan.error);
    assert.deepEqual(plan.streams.map((s) => s.done_when), [VERIFIERS["npm-test"], VERIFIERS["npm-test"]]);
  });
});
