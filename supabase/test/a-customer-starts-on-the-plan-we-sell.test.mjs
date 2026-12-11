/**
 * A CUSTOMER STARTS ON THE PLAN THE PRODUCT SELLS.
 *
 * Every workspace was created with `plan: "founder"` — the INTERNAL unlimited
 * plan. Two consequences, both invisible until someone tried to pay:
 *
 *   1. The free cap in `hire_agent` (`plan === "free"` → one employee) was dead
 *      code. It could never fire for anybody, so the limit the product
 *      advertises was not a limit.
 *   2. `mayRenderCheckoutCta` (src/pages/Settings.jsx:78) requires
 *      `billing.plan === "free"`. So the Subscribe button could never render —
 *      the entire Stripe path could be perfect and unreachable. Found while
 *      implementing checkout, 2026-08-16: the last mile was not the code, it
 *      was that nobody could ever get to it.
 *
 * NOW.md §2 is the specification: free is the office, one employee, three
 * STARTED runs; the company plan is unlimited employees with the customer's own
 * model tokens.
 *
 * What is NOT proven here: that a payment succeeds. This pins who starts on
 * which plan, which is what made payment impossible.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const WS = read("functions/workspace/index.ts");

/** The insert that creates a workspace for a newly admitted signup. */
const insertBlock = (() => {
  const at = WS.indexOf('const { data: created, error: createErr } = await sr.from("workspaces").insert(');
  assert.ok(at > 0, "HARNESS: the workspace INSERT was not found");
  return WS.slice(at, at + 600);
})();

describe("a new customer does not start on the internal plan", () => {
  it("THE DEFECT: the plan is no longer hardcoded to founder", () => {
    assert.doesNotMatch(insertBlock, /plan:\s*"founder"\s*,/, "every customer would start unlimited");
    assert.match(insertBlock, /plan: internal \? "founder" : "free"/);
  });

  it("a customer starts free, with a real run limit", () => {
    assert.match(insertBlock, /runs_limit: internal \? null : FREE_PLAN_STARTED_RUNS/);
    // The advertised number and the enforced number must be one constant.
    assert.match(WS, /const FREE_PLAN_STARTED_RUNS = 3;/);
  });

  it("the founder's own account stays internal — we do not sell to ourselves", () => {
    assert.match(insertBlock, /const internal = isSignupAdmin\(email\);|internal \? "founder"/);
    assert.match(WS, /const internal = isSignupAdmin\(email\);/);
  });

  it("NOBODY IS DOWNGRADED: this is an insert, not an update", () => {
    /* The one way this change could do harm is by touching a workspace that
     * already exists. It cannot: the branch runs only after `workspaceForEmail`
     * found none and `canAdmitSignup` admitted the email. */
    assert.match(insertBlock, /\.insert\(/);
    assert.doesNotMatch(insertBlock, /\.update\(/);
    // Window wide enough to clear the explanatory comment that sits between
    // the gate and the insert — 900 chars stopped inside it.
    const at = WS.indexOf(insertBlock);
    const before = WS.slice(Math.max(0, at - 2500), at);
    assert.match(before, /canAdmitSignup/, "creation must stay behind the invite gate");
    assert.match(before, /inviteRequiredBlocked/, "an unadmitted email must still be refused 403");
  });
});

describe("the cap the product advertises can now actually fire", () => {
  it("hire_agent still refuses a second employee on free", () => {
    /* Register E8: the free-plan test is `isFreePlan(workspace)` — one
     * reading of the plan word (one-reading-of-the-plan-word.test.mjs) — not
     * `plan === "free"` spelled out at each door. */
    assert.match(WS, /if \(isFreePlan\(workspace\)\) \{/);
    assert.match(WS, /free_agent_cap/);
    /* The sentence lives once, in _shared/agent-retire.ts, and every door
     * refuses through `freeSeatRefusal` (register W3) — it was written out in
     * full at four sites in the handler beside an unused constant. */
    assert.match(WS, /freeSeatRefusal\(capRead\.rows\)/);
    assert.match(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../functions/_shared/agent-retire.ts"), "utf8"),
      /FREE_AGENT_CAP_SENTENCE =\s*"Free plan: 1 employee/,
    );
  });

  it("and the Subscribe CTA's precondition is now reachable", () => {
    // The button requires plan === "free"; before this change no workspace
    // could ever hold that value.
    const settings = readFileSync(join(ROOT, "..", "src/pages/Settings.jsx"), "utf8");
    assert.match(settings, /billing\.plan === "free"/);
  });
});
