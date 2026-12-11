/**
 * THE FOUNDER'S OWN PLAN — the half of §7 the product never offered them.
 *
 * `planObjective` (base44/shared/super-agent.js) has two branches. One reads
 * steps the founder wrote and delegates them in order, citing them as the
 * source. The other says, in as many words:
 *
 *     "It does not decompose a novel objective into sub-steps. There is no
 *      honest source for that in this codebase today."
 *
 * Only the second branch was reachable from the product. `create_objective`
 * has accepted `body.plan` — up to twelve steps, each with a `done_when` gated
 * to a verifier NAME — since it was written; `os-api.createObjective` simply
 * never sent it, and the Objectives screen never asked. So the founder could
 * state an outcome and nothing else, and every objective became one step
 * carrying the whole statement.
 *
 * This module is the shape of what the user writes, kept out of the component so it
 * can be tested as a value rather than as a render. It invents nothing: an
 * empty editor produces NO plan and the manager's honest one-step branch is
 * what runs, exactly as before.
 *
 * WHY `done_when` IS A CHOICE AND NOT A TEXT FIELD
 *
 * The server refuses free-form command text on this field — a plan that
 * carries a command is a plan that hands one to a shell (G-4). A UI that
 * offered a text box would be offering what the server exists to refuse, and
 * the founder would meet the refusal instead of the guard. So the editor
 * offers exactly `DONE_WHEN_VERIFIER_NAMES`, and `test/founder-writes-the-plan`
 * asserts the two lists are the same list.
 *
 * WHY THIS IMPORT STAYS ON base44/shared/ (base44 cutover, decided 2026-08-30,
 * not moved). `done-when-vocabulary.js` is one of the tables
 * `test/done-when-drift.test.js` binds key-for-key against `morning/lib/done-when.js`
 * — every name, every canonical command, every extra spelling, run through both
 * real resolvers and asserted to agree. That test reads ONLY
 * `base44/shared/done-when-vocabulary.js`; a third `src/lib/` copy would not be
 * covered by it and could silently diverge from the vocabulary the cloud and the
 * machine actually agree on — the exact failure mode the drift test exists to
 * catch, reintroduced one layer up. So this import is left pointed at
 * base44/shared/ rather than duplicated: the module cannot become a first-class
 * SPA copy without either the drift test growing a third leg, or `objective-plan.js`
 * itself gaining a targeted equality check against the base44 copy. Neither is
 * this task's call to make unilaterally.
 */
import { DONE_WHEN_VERIFIERS, DONE_WHEN_VERIFIER_NAMES } from "../../base44/shared/done-when-vocabulary.js";

/** The server's own ceiling: `body.plan.slice(0, 12)`. Named, so the UI can say so. */
export const MAX_PLAN_STEPS = 12;

/** What the founder may pick for "how do we know this step worked". */
export const PLAN_VERIFIERS = DONE_WHEN_VERIFIER_NAMES;

/** The command a verifier name stands for, for the hint under the choice. */
export function verifierCommand(name) {
  return DONE_WHEN_VERIFIERS[name] || null;
}

/** A blank row for the editor. */
export function emptyStep() {
  return { goal: "", done_when: "" };
}

/**
 * Turn editor rows into the `plan` the handler accepts — or into nothing.
 *
 * Rules, each of which is the server's rule restated on this side so the
 * founder learns it from the form rather than from a 400:
 *
 *   · a step with no goal is not a step. Blank rows are dropped, not sent as
 *     empty strings for the server to drop.
 *   · at most twelve. The thirteenth is refused here with a sentence rather
 *     than silently truncated there.
 *   · `done_when` is optional and, when given, must be a verifier NAME.
 *   · one step whose goal is just the objective restated is not a plan. It is
 *     what the manager already does with no plan at all, and sending it would
 *     make `plan_source` say "founder" about a decomposition nobody made.
 *
 * @param {{goal:string, done_when?:string}[]} rows
 * @param {{statement?:string}} [context]
 * @returns {{ok:true, plan:object[]}|{ok:false, error:string}}
 */
export function buildPlan(rows, { statement = "" } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const steps = [];

  for (const row of list) {
    const goal = String(row?.goal || "").trim();
    if (!goal) continue;
    const doneWhen = String(row?.done_when || "").trim();
    if (doneWhen && !PLAN_VERIFIERS.includes(doneWhen)) {
      return {
        ok: false,
        error: `"${doneWhen}" is not one of the checks a linked machine knows. `
          + `Pick one of: ${PLAN_VERIFIERS.join(", ")}.`,
      };
    }
    steps.push({
      goal,
      title: goal.slice(0, 120),
      ...(doneWhen ? { done_when: doneWhen } : {}),
    });
  }

  if (!steps.length) return { ok: true, plan: [] };

  if (steps.length > MAX_PLAN_STEPS) {
    return {
      ok: false,
      error: `A plan may have at most ${MAX_PLAN_STEPS} steps. Yours has ${steps.length} — `
        + "state the rest as a second objective rather than losing them silently.",
    };
  }

  const only = steps.length === 1 && steps[0].goal.trim().toLowerCase();
  if (only && only === String(statement || "").trim().toLowerCase()) {
    return {
      ok: false,
      error: "That step is the objective again. Leave the plan empty and the Super Agent "
        + "will carry the objective whole — which is the same thing, honestly labelled.",
    };
  }

  return { ok: true, plan: steps };
}

/**
 * What the founder is told the plan means, before the user submits it.
 *
 * Two different promises, and the product has to make the right one. With
 * steps, the manager delegates THEIRS, in their order, and `plan_source` on the
 * objective will say `founder`. Without steps it carries the objective whole
 * and says so. Neither is "the company will figure it out".
 */
export function planPromise(planLength) {
  if (!planLength) {
    return "No steps: the company will carry this objective whole into one mission. "
      + "It does not invent a decomposition, and it will say so on the objective.";
  }
  return `${planLength} step${planLength === 1 ? "" : "s"}, in your order. The company delegates them `
    + "one at a time and records that the plan is yours — it will not add steps of its own.";
}
