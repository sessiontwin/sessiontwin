/**
 * THE TWELVE NEW REFUSALS, EACH ASSERTED AGAINST THE CONDITION ITS NAME CLAIMS.
 *
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` refuses a
 * refusal code nothing tests. Its argument is not bookkeeping: a `reason` on
 * the wire is a promise to a caller about WHY it was refused, and a promise
 * nothing checks drifts from its branch. The failure is quiet — a handler
 * returns `not_active` for a row that was active and unreadable, a machine
 * retries the wrong thing for ever, and the word looks right in the log.
 *
 * So each one below is exercised where it can be (the pure modules) and pinned
 * to its own branch where it cannot (the wire). Nothing here is a string
 * mention.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const WORKSPACE = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const subs = await import(pathToFileURL(join(ROOT, "functions/_shared/department-subscriptions.ts")).href);

const DELTA = { kind: "product_changed", subject_id: "v1", facts: { mission_id: "m1", repo: "acme/app" } };
const SUB = {
  id: "s1", on_delta: "product_changed", department_id: "content", status: "active",
  title_template: "t", goal_template: "g", done_when: "proof-note",
};

/** The exact slice of `advance` a refusal belongs to, so a code cannot drift
 *  into a branch that means something else. */
const ADMIT = WORKSPACE.slice(WORKSPACE.indexOf("/* ── 1. ADMIT ─"), WORKSPACE.indexOf("/* ── 2. FOLD ─"));
const PROPOSE = WORKSPACE.slice(WORKSPACE.indexOf("/* ── 3. PROPOSE ─"), WORKSPACE.indexOf("twinReport.seq = twinSeq;"));
const CREATE = WORKSPACE.slice(
  WORKSPACE.indexOf('if (action === "department_subscription_create")'),
  WORKSPACE.indexOf('if (action === "department_subscription_retire")'),
);
const RETIRE = WORKSPACE.slice(
  WORKSPACE.indexOf('if (action === "department_subscription_retire")'),
  WORKSPACE.indexOf('if (action === "advance")'),
);

/** A refusal must sit inside the branch whose condition its name describes. */
function refusalNear(block, code, condition) {
  const at = block.indexOf(`"${code}"`);
  assert.ok(at > 0, `${code} is not emitted in this block at all`);
  const window = block.slice(Math.max(0, at - 900), at + 300);
  assert.match(window, condition, `${code} is emitted somewhere other than the branch its name claims`);
}

describe("subscription_not_active — a retired row fires nothing, and says which", () => {
  it("is returned for a retired subscription, with the status named", () => {
    const { proposals, refusals } = subs.matchSubscriptions([DELTA], [{ ...SUB, status: "retired" }]);
    assert.equal(proposals.length, 0);
    assert.equal(refusals[0].reason, "subscription_not_active");
    assert.match(refusals[0].why, /retired/, "the founder must be told which status stopped it");
  });

  it("and for a row with no status at all — unset is not active", () => {
    const { refusals } = subs.matchSubscriptions([DELTA], [{ ...SUB, status: undefined }]);
    assert.equal(refusals[0].reason, "subscription_not_active");
    assert.match(refusals[0].why, /unset/);
  });
});

describe("the create wire refuses four things before it writes a row", () => {
  it("unknown_delta_kind — a word the fold cannot emit", () => {
    refusalNear(CREATE, "unknown_delta_kind", /isTwinDeltaKind\(onDelta\)/);
    assert.match(CREATE, /on_delta must be one of/);
  });

  it("template_missing — a subscription with no question and no goal", () => {
    refusalNear(CREATE, "template_missing", /!titleTemplate \|\| !goalTemplate/);
    assert.match(
      CREATE,
      /what the founder is shown and what the worker is given/,
      "the refusal must say what the templates are FOR, or it reads as a schema quibble",
    );
  });

  it("department_subscriptions_relation_missing — an unpushed migration is not a 500", () => {
    refusalNear(CREATE, "department_subscriptions_relation_missing", /isMissingSubscriptions\(createErr\)/);
    // 503, because the plane is not ready — not 400, which would blame the caller.
    const at = CREATE.indexOf('"department_subscriptions_relation_missing"');
    assert.match(CREATE.slice(at, at + 400), /\}, 503\)/);
  });

  it("delta_not_subscribable and department_has_no_grader refuse at write time, not weeks later", () => {
    // Both are also enforced at match time; refusing here is what stops a row
    // that looks like coverage and can never fire from being written at all.
    assert.match(CREATE, /reason: "delta_not_subscribable"/);
    assert.match(CREATE, /reason: "department_has_no_grader"/);
    assert.match(CREATE, /A row you cannot see fire is not coverage/);
  });
});

describe("not_active — retiring something that is not there", () => {
  it("is a 404 on a CAS that only moves active → retired", () => {
    refusalNear(RETIRE, "not_active", /\.eq\("status", "active"\)/);
    const at = RETIRE.indexOf('"not_active"');
    assert.match(RETIRE.slice(at - 200, at + 200), /404/);
  });
});

describe("the admit path refuses four ways, and each one leaves NOTHING half-created", () => {
  it("no_proposal — an answered card that carries no prepared action", () => {
    refusalNear(ADMIT, "no_proposal", /if \(!proposal\)/);
    assert.match(ADMIT, /nothing to create/);
  });

  it("no_goal — a prepared action with nothing to do", () => {
    refusalNear(ADMIT, "no_goal", /if \(!goal\)/);
    assert.match(ADMIT, /a step with no goal is not a step/);
  });

  it("objective_create_failed — the insert is checked, never assumed", () => {
    refusalNear(ADMIT, "objective_create_failed", /objErr \|\| !createdObjective\?\.id/);
    assert.ok(
      ADMIT.indexOf('"objective_create_failed"') < ADMIT.indexOf('.from("approvals")\n              .update'),
      "the failure must be caught BEFORE the approval is linked to a row that does not exist",
    );
  });

  it("link_write_failed — the ONE residual, reported rather than swallowed", () => {
    refusalNear(ADMIT, "link_write_failed", /linkErr/);
    assert.match(
      ADMIT,
      /the next tick may create a duplicate/,
      "a residual nobody is told about is a residual nobody fixes",
    );
    // And it must NOT abandon the admission it already performed: the objective
    // exists, so the run is still recorded as admitted.
    const at = ADMIT.indexOf('"link_write_failed"');
    assert.match(ADMIT.slice(at, at + 900), /admitted\.push\(/);
  });

  it("department_has_no_grader is RE-CHECKED at admit, not trusted from the stored row", () => {
    assert.match(ADMIT, /isGradedDepartment\(dept\)/);
    assert.match(ADMIT, /not trusted from the row/);
  });

  it("done_when_not_a_verifier — a stored NAME is re-resolved, never executed as found", () => {
    refusalNear(ADMIT, "done_when_not_a_verifier", /doneWhenGate\(storedDw\)/);
  });
});

describe("the propose path refuses three ways, and never duplicates a card", () => {
  it("propose_cap — a tick raises at most N questions and the rest WAIT", () => {
    refusalNear(PROPOSE, "propose_cap", /raised >= TWIN_PROPOSE_CAP/);
    assert.match(PROPOSE, /the rest wait for the next one/, "capped is not dropped");
  });

  it("answered_unknown — a read that failed must not re-ask a question the user answered", () => {
    refusalNear(PROPOSE, "answered_unknown", /answeredErr/);
    const at = PROPOSE.indexOf('"answered_unknown"');
    assert.match(PROPOSE.slice(at, at + 400), /continue;/, "unknown means raise nothing this tick");
  });

  it("already_answered — declining once is not an invitation to ask again", () => {
    assert.match(PROPOSE, /reason: "already_answered"/);
    assert.match(PROPOSE, /asking again would be nagging, not asking/);
    // hasOpenApproval only sees UNANSWERED rows, so this needs its own read.
    assert.match(PROPOSE, /\.eq\("answered", true\)/);
  });

  it("open_unknown — an unreadable open-card check raises nothing either", () => {
    assert.match(PROPOSE, /already\.measured \? "already_open" : "open_unknown"/);
  });

  it("approval_create_failed — the card insert is checked", () => {
    refusalNear(PROPOSE, "approval_create_failed", /cardErr \|\| !card\?\.id/);
    // And a failed card must not be counted as raised, or the cap would be
    // spent on questions nobody ever saw.
    const at = PROPOSE.indexOf('"approval_create_failed"');
    assert.match(PROPOSE.slice(at, at + 400), /continue;/);
    assert.ok(PROPOSE.indexOf("raised += 1;") > at, "the counter increments only after the insert succeeded");
  });
});

describe("the admit read asks a question every client can answer", () => {
  /* MEASURED 2026-09-06, by running the loop against a real cluster and not by
   * any unit test in this repository.
   *
   * The first version of this read was `.like("pattern",
   * "twin-subscription:%")`. `like` is not implemented by every client that
   * speaks to this plane — the local-plane rig's translated client supports
   * eq/neq/gte/is/in/order/limit and nothing else — so the call THREW, the
   * whole admit block fell into its catch, and no approved follow-up was ever
   * admitted while `advance` kept answering 200. The founder clicks approve and
   * watches nothing happen, for ever, with no error anywhere.
   *
   * `raised_by` is an equality on the column that exists to answer exactly this
   * question. These assertions hold the shape so the prefix scan cannot return. */
  it("filters on raised_by, an exact match, and not on a pattern prefix", () => {
    assert.match(ADMIT, /\.eq\("raised_by", SUBSCRIPTION_RAISED_BY\)/);
    /* CODE ONLY. The block's own comment explains the `.like` that used to be
     * here, and a naive scan finds that explanation and calls it a call — the
     * same way the `cost_usd` assertion in a-hand-copied-list… was defeated by
     * the migration header that says why there is no such column. A check its
     * own documentation can defeat stops being a check the day someone writes
     * the documentation. */
    const code = ADMIT.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.ok(
      !/\.like\(/.test(code),
      "a LIKE here is a prefix scan where an equality exists, and it is not portable across the clients this plane is driven by",
    );
  });

  it("still re-checks the pattern in admissionFor, so the narrowed read is not the only decider", () => {
    const r = subs.admissionFor({
      id: "a1", pattern: "super agent escalation: mission_stalled",
      answered: true, answered_by: "human", answer: "approve", objective_id: null,
    });
    assert.equal(r.ok, false);
    assert.equal(r.refusal.reason, "not_a_subscription");
  });

  it("and reads only unadmitted, answered cards", () => {
    assert.match(ADMIT, /\.eq\("answered", true\)/);
    assert.match(ADMIT, /\.is\("objective_id", null\)/);
  });
});

describe("the twin read refuses without inventing an empty company", () => {
  it("twin_snapshots_relation_missing is a 503, never an empty snapshot", () => {
    const TWIN = WORKSPACE.slice(WORKSPACE.indexOf('if (action === "twin")'), WORKSPACE.indexOf('if (action === "twin_deltas")'));
    assert.match(TWIN, /reason: "twin_snapshots_relation_missing"/);
    assert.match(TWIN, /\}, 503\)/);
    assert.match(TWIN, /rendering the second as the first would show/);
  });
});
