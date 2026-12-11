/**
 * POLICY — the fourth thing §7 says the founder provides, and the only one the
 * product never let their write.
 *
 * §7 lists objectives, strategy, priorities, POLICY, exceptional judgment,
 * approvals, direction. Objectives the user can state. Priorities the user can set.
 * Policy existed as a screen that regex-filtered organizational memory for the
 * words "policy" and "precedent" and rendered the matches — so the Policies
 * page and the Memory page showed the same rows, and there was no policy
 * entity, no editor, and nothing a policy could bind to.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY EVERY POLICY IN THIS FILE IS A CONSTRAINT, AND NONE IS A PERMISSION
 * ────────────────────────────────────────────────────────────────────────────
 *
 * The obvious first policy is "stop asking me about X". It is also the one that
 * can destroy this product, so it is not here.
 *
 * `docs/DIRECTION-2026-08-10.md` records the rule the hard way: approve and deny
 * once produced byte-identical behaviour, and the fix was a closed vocabulary
 * where **approve on an `unverified_close` explicitly does NOT mean "call it
 * done"** — because a founder tapping a button is not an independent verifier.
 * A stored rule that answers their questions for them is that same mistake with a
 * longer lifetime: it would let the company manufacture consent while the user is
 * asleep, and §21's "the system must never manufacture PASS" would be enforced
 * everywhere except in the one place the user wrote down a shortcut.
 *
 * So v1 of policy moves in one direction only: **it can make the company ask
 * more often, never less.** Every rule below adds an escalation or refuses to
 * start; none removes one, and `applyPolicies` cannot return "proceed without
 * asking" because there is no such verdict in its vocabulary.
 *
 * That is not a limitation to be lifted later without thought. A permission
 * policy needs the thing the runtime already has and the cloud does not — a
 * bounded pre-authorization with an expiry, a scope, and a ledger entry
 * (`stwin preauth --covers`). When that exists here, it belongs beside it.
 */

/** Schema tag on everything this module emits. */
export const POLICY_SCHEMA = "sessiontwin.policy.v1";

/**
 * The rules a founder may write, each with the question it forces.
 *
 * A closed vocabulary, for the same reason `done_when` is one: a policy the
 * company cannot evaluate is a wish, and a wish that looks like a rule is worse
 * than no rule at all. `test/the-founder-writes-a-policy.test.js` asserts that
 * every kind here is evaluated, that every one only ever adds a question, and
 * that the UI offers exactly these and no more.
 */
export const POLICY_KINDS = Object.freeze({
  ask_before_department: {
    label: "Ask me before any work in a department",
    /** @param {object} p */ describe: (p) => `Ask before starting work in ${p.department_id || "a department"}`,
    needs: ["department_id"],
    why: "Some departments are the ones that can embarrass a company in public. "
      + "This makes the first mission in one a question rather than an event.",
  },
  ask_before_repo: {
    label: "Ask me before any work on a repository",
    describe: (p) => `Ask before starting work on ${p.repo || "a repository"}`,
    needs: ["repo"],
    why: "A repository that deploys itself, or that a customer runs, is not one "
      + "to be picked up by whichever employee was free.",
  },
  cap_attempts: {
    label: "Ask me when one objective has been retried too often",
    describe: (p) => `Ask after ${p.max_attempts} attempt(s) on a single step`,
    needs: ["max_attempts"],
    why: "The manager already gives up eventually. This lets the founder set the "
      + "number, so a loop the user is paying for is their decision and not a default.",
  },
  require_target: {
    label: "Never start an objective with no definition of success",
    describe: () => "Refuse to start an objective that states no target",
    needs: [],
    why: "The manager already refuses this. Writing it down makes it a company "
      + "rule rather than an implementation detail that could be relaxed.",
  },
});

export const POLICY_KIND_NAMES = Object.freeze(Object.keys(POLICY_KINDS));

/** Trim + bound a founder-authored string. Never a command, never executed. */
function text(value, max = 200) {
  return String(value || "").trim().slice(0, max);
}

/**
 * Validate what the founder wrote, before a row exists.
 *
 * Returns the stored shape or a refusal THE USER can act on — never a 500 and never
 * a silently-dropped field. `params` is a small typed bag per kind rather than
 * free text: a policy that carried arbitrary strings into the tick would be the
 * `done_when` mistake in a second place.
 *
 * @returns {{ok:true, policy:object}|{ok:false, error:string}}
 */
export function normalizePolicy(input) {
  const kind = text(input?.kind, 40);
  if (!POLICY_KIND_NAMES.includes(kind)) {
    return { ok: false, error: `Unknown policy: ${kind || "(none)"}. Choose one of: ${POLICY_KIND_NAMES.join(", ")}.` };
  }
  const spec = POLICY_KINDS[kind];
  const params = {};

  for (const need of spec.needs) {
    if (need === "max_attempts") {
      const n = Number(input?.params?.max_attempts);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        return { ok: false, error: "Attempts must be a whole number between 1 and 20." };
      }
      params.max_attempts = n;
      continue;
    }
    const value = text(input?.params?.[need]);
    if (!value) return { ok: false, error: `This policy needs a ${need.replace(/_id$/, "")}.` };
    params[need] = value;
  }

  return {
    ok: true,
    policy: {
      schema: POLICY_SCHEMA,
      kind,
      params,
      /* Their words, kept beside the rule. The company shows THIS when the policy
       * fires, because "policy cap_attempts" is a token and the user wrote a reason. */
      note: text(input?.note, 400) || null,
      status: "active",
    },
  };
}

/** The sentence a founder reads for a stored row. */
export function describePolicy(policy) {
  const spec = POLICY_KINDS[policy?.kind];
  if (!spec) return `Unknown policy (${policy?.kind || "none"})`;
  return spec.describe(policy?.params || {});
}

/**
 * WHAT THE POLICIES SAY ABOUT THIS OBJECTIVE, RIGHT NOW.
 *
 * Called by the tick before it delegates. Every verdict this can produce is one
 * of two things — hold and ask, or say nothing — and the absence of a third is
 * the whole safety argument. A policy cannot answer a question, close a
 * mission, grant an approval, widen a capability or mark anything verified.
 *
 * @param {object[]} policies active Policy rows for this workspace
 * @param {{objective:object, step:object|null, repo:string|null}} context
 * @returns {{hold:boolean, reason:string|null, question:string|null, policy_id:string|null}}
 */
export function applyPolicies(policies, { objective, step = null, repo = null } = {}) {
  const none = { hold: false, reason: null, question: null, policy_id: null };
  const rows = (Array.isArray(policies) ? policies : []).filter(
    (p) => p && p.status !== "retired" && POLICY_KIND_NAMES.includes(p.kind),
  );
  if (!rows.length || !objective) return none;

  const held = (p, question) => ({
    hold: true,
    reason: "policy",
    question: p.note ? `${question}\n\nYour note on this policy: ${p.note}` : question,
    policy_id: p.id || null,
  });

  for (const p of rows) {
    const params = p.params || {};

    if (p.kind === "require_target" && !String(objective.target || "").trim()) {
      return held(p, `Your policy refuses an objective with no definition of success. `
        + `"${String(objective.statement || "").slice(0, 120)}" states none. What would make it done?`);
    }

    if (p.kind === "ask_before_department"
      && params.department_id
      && String(objective.department_id || "") === String(params.department_id)) {
      return held(p, `Your policy asks you before any work in ${params.department_id}. `
        + `Start "${String(objective.statement || "").slice(0, 120)}"?`);
    }

    if (p.kind === "ask_before_repo" && params.repo && repo && String(repo) === String(params.repo)) {
      return held(p, `Your policy asks you before any work on ${params.repo}. `
        + `Start "${String(objective.statement || "").slice(0, 120)}" there?`);
    }

    if (p.kind === "cap_attempts" && step && Number(step.attempts) >= Number(params.max_attempts)) {
      return held(p, `Step ${step.order} has been attempted ${step.attempts} time(s) and your policy caps it at `
        + `${params.max_attempts}. Try again, or stop this objective?`);
    }
  }

  return none;
}
