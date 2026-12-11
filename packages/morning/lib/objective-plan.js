/**
 * DECOMPOSE ONE OBJECTIVE INTO STEPS — A PROPOSAL, NEVER A DECISION.
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE ──────────────────────────────────────────
 *
 * The product promises that stating one objective produces a plan. There is a
 * test named `a-super-agent-turns-one-objective-into-a-plan`. What the shipped
 * planner actually does, when the founder wrote no steps themselves, is:
 *
 *     title: statement.slice(0, 120)
 *
 * One step, whose title is the objective with the end cut off. That is not a
 * plan; it is the objective wearing a plan's shape. Decomposition — "add rate
 * limiting to the public API" into four ordered steps that each have their own
 * definition of done — is the one job in this system that rules cannot do and a
 * model can.
 *
 * ── WHY A MODEL IS ALLOWED HERE AT ALL ───────────────────────────────────────
 *
 * THE-COMPANY's law is that the worker proposes and the governor writes, and
 * that an LLM is not the auditor. Both survive, because this module cannot
 * decide anything:
 *
 *   · It returns a PROPOSAL. It writes nothing, stores nothing, and starts no
 *     mission. The caller sends it to `create_objective`, where the live plane's
 *     own `validatePlanInput` runs again on the far side of the wire, and where
 *     the founder sees the plan before work begins.
 *   · The floor is deterministic. Every rule the live plane enforces is enforced
 *     HERE first, before the founder is ever shown a proposal, so a model that
 *     misbehaves produces LESS than today, never something unchecked.
 *   · `done_when` may only NAME a verifier this machine already knows. A model
 *     cannot invent a command, because a done_when that arrived over the wire is
 *     never executed as a command by anything downstream.
 *
 * So the model's blast radius is exactly "the founder is offered a worse plan,
 * and declines it". That is a product risk, not a governance one.
 *
 * ── WHERE IT RUNS, AND WHOSE BILL ────────────────────────────────────────────
 *
 * Here, in `morning`, on their machine, through their `claude` binary and therefore
 * their Max/Pro subscription — the same path `session-learnings.js` already uses
 * and the same one `prefer-subscription-env.js` works to keep off the API. The
 * cloud cannot do this: it has no key, and giving it one would put worker-shaped
 * inference on our Stripe, which is the wrong company.
 *
 * The cost of that choice, stated rather than hidden: no plan is proposed while
 * their Mac is off. The honest answer then is no plan — which is exactly what
 * happens today, so nothing regresses.
 *
 * OFF BY DEFAULT. `MORNING_PLAN=1`, like `MORNING_LEARNINGS=1`.
 */
import { runClaudePrint } from "./claude-print.js";
import { VERIFIERS } from "./done-when.js";

/**
 * Kept identical to the live plane's `MAX_PLAN_STEPS`
 * (supabase/functions/_shared/super-agent-observe-edge.ts). If these drift, a
 * plan this module considers fine is refused at the wire and the founder is
 * shown an error about their own objective. `a-plan-is-proposed-not-decided`
 * pins the number.
 */
export const MAX_PLAN_STEPS = 12;

/** A step goal longer than this is truncated by the wire; refuse it here instead. */
export const MAX_GOAL_CHARS = 4000;

/**
 * Fewer than two steps is not a decomposition.
 *
 * The whole point is to turn one statement into several. A one-step "plan" is
 * what the system already produces for free, so accepting one from a model
 * spends their tokens to arrive back where we started — and worse, it launders a
 * restatement into something that LOOKS considered.
 */
export const MIN_PLAN_STEPS = 2;

/** The verifier names this machine knows. One source of truth: `done-when.js`. */
export function verifierNames() {
  return Object.freeze(Object.keys(VERIFIERS));
}

/** Opt-in, like every other edge that spends their tokens. */
export function planEnabled(env = process.env) {
  return env.MORNING_PLAN === "1" || env.MORNING_PLAN === "true";
}

/**
 * Normalise for comparison: case, punctuation and whitespace removed.
 *
 * Used only to catch restatement, so it is deliberately aggressive — "Add rate
 * limiting." and "add rate limiting" must collide.
 */
function normalise(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    // A leading step label ("Step 1:", "2.") is numbering, not content: with it
    // left on, "Step 1: <the objective>" slipped past every check (audit F186).
    .replace(/^(?:step \d+|\d+) (?=\S)/u, "");
}

/**
 * A STEP THAT REPEATS THE OBJECTIVE IS NOT A STEP.
 *
 * This is the exact failure the module exists to replace, so it must not be
 * accepted back from the model. Measured shape of the defect: the shipped
 * planner emits `statement.slice(0, 120)` — which normalises to a prefix of the
 * statement. A model asked to decompose will sometimes do the same thing in
 * prose, and it is not detectable by any structural rule, only by comparison.
 */
export function isRestatement(goal, statement) {
  const g = normalise(goal);
  const s = normalise(statement);
  if (!g || !s) return false;
  if (g === s) return true;
  // The truncation case: the step is a prefix of the objective, or vice versa,
  // and carries no information the objective did not already have.
  if (s.startsWith(g) && g.length >= s.length * 0.6) return true;
  if (g.startsWith(s) && s.length >= g.length * 0.6) return true;
  // The whole objective wrapped in a few words ("Please <objective> now").
  if (g.includes(s) && s.length >= g.length * 0.6) return true;
  return false;
}

/**
 * The prompt. Shaped like `extractionPrompt`: state the job, show the shape of a
 * good answer and a bad one, and make refusal a legal reply.
 *
 * It is told it may decline. A model that cannot decompose an objective and says
 * so leaves the founder exactly where the user is today; a model that pads to fill a
 * quota leaves their worse off, reviewing four steps where one was honest.
 */
export function decompositionPrompt({ statement = "", repo = "", names = verifierNames() } = {}) {
  return `You are planning ONE objective for an engineering team that works in a single repository. Break it into the smallest number of ordered steps that each finish something checkable.

THE OBJECTIVE
${statement || "(not stated)"}
${repo ? `\nRepository: ${repo}` : ""}

A STEP IS A UNIT OF FINISHED WORK, NOT A PHASE OF EFFORT.
  Good: "Add a token-bucket limiter to the shared middleware, with the per-route budget read from config."
  Not:  "Research rate limiting." — nothing is finished, nothing can be checked.
  Not:  "Write the code." — that is the whole objective, renamed.

RULES
- Between ${MIN_PLAN_STEPS} and ${MAX_PLAN_STEPS} steps. If the objective genuinely is one step, reply with an empty array — that is a correct answer, not a failure.
- NEVER restate the objective as a step. If your first step is the objective with different words, the objective did not need a plan.
- Order matters: each step may assume the ones before it are done.
- Each "goal" is one sentence, under ${MAX_GOAL_CHARS} characters, specific enough that someone who has not read this objective could act on it.
- "done_when" is OPTIONAL and, if present, must be EXACTLY one of these names — never a shell command, never anything else:
${names.map((n) => `    ${n}`).join("\n")}
  Omit it when none of them is the right check for that step. An omitted done_when is honest; a wrong one is not.

Reply with ONLY a JSON array, no prose, no code fence:
[{"title":"...","goal":"...","done_when":"npm-test"}]`;
}

/**
 * Pull the array out of whatever came back.
 *
 * Same tolerance as `parseCandidates` in session-learnings.js, and for the same
 * reason: models fence their JSON and chat around it. Intolerant of anything it
 * cannot parse into an array — a half-understood plan must not become a plan.
 * Returns [] rather than throwing; "no plan" is always a legal outcome here.
 */
export function parsePlanCandidates(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return [];

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : text;

  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return [];

  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The deterministic gate. Mirrors the live plane's `validatePlanInput`, plus the
 * two rules only this side can apply (restatement, and a minimum step count).
 *
 * REFUSES WHOLE, NEVER IN PART. A plan with one bad step is not a plan with one
 * bad step removed — silently dropping a step reorders the rest and changes what
 * the founder approves without telling them. The honest fallback for a plan that
 * cannot be trusted is NO plan, which is the behaviour that ships today.
 */
export function validateProposedPlan(raw, { statement = "", names = verifierNames() } = {}) {
  if (!Array.isArray(raw)) return { ok: false, reason: "not an array of steps" };
  if (!raw.length) return { ok: false, reason: "the model proposed no steps" };
  if (raw.length < MIN_PLAN_STEPS) {
    return { ok: false, reason: `${raw.length} step is not a decomposition — the objective already is one step` };
  }
  if (raw.length > MAX_PLAN_STEPS) {
    return { ok: false, reason: `a plan may have at most ${MAX_PLAN_STEPS} steps — got ${raw.length}` };
  }

  const plan = [];
  const seen = new Map();
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return { ok: false, reason: `step ${i + 1} is not an object` };
    }
    const goal = String(row.goal ?? "").trim().slice(0, MAX_GOAL_CHARS);
    // Punctuation alone ("...", "—") normalises to nothing: no goal either.
    const key = normalise(goal);
    if (!key) return { ok: false, reason: `step ${i + 1} has no goal — a step with no goal is not a step` };
    if (seen.has(key)) {
      return { ok: false, reason: `step ${i + 1} repeats step ${seen.get(key) + 1} — the same step twice is not two steps` };
    }
    seen.set(key, i);

    if (isRestatement(goal, statement)) {
      return { ok: false, reason: `step ${i + 1} restates the objective — that is what happens without a plan` };
    }

    const doneWhen = String(row.done_when ?? "").trim();
    if (doneWhen && !names.includes(doneWhen)) {
      return {
        ok: false,
        reason: `step ${i + 1} done_when ${JSON.stringify(doneWhen.slice(0, 80))} is not a verifier name`,
      };
    }

    const title = String(row.title ?? "").trim().slice(0, 120) || goal.slice(0, 120);
    plan.push({ title, goal, done_when: doneWhen || null });
  }

  return { ok: true, plan };
}

/**
 * Run the decomposer through THEIR claude. Never throws.
 *
 * Same shape as `runExtractor`: a missing binary is a skip, not an error. A
 * planning edge that fails a mission because a model was unreachable would be a
 * worse defect than having no planner at all.
 */
export function runPlanner(prompt, { env = process.env, timeoutMs = 90_000 } = {}) {
  // No tools, no morning/runtime credentials, an empty cwd — see
  // lib/claude-print.js. The prompt carries an objective statement read off
  // the plane.
  return runClaudePrint(prompt, { env, timeoutMs, what: "planning" });
}

/**
 * The whole edge, in the order it must happen.
 *
 * Returns `{ok:true, plan, source:"model"}` or `{ok:false, reason}`. There is no
 * third outcome and no partial one: everything that is not a validated plan is a
 * refusal carrying the reason, and every refusal means the caller does exactly
 * what it does today.
 *
 * @param {{statement?: string, repo?: string, env?: NodeJS.ProcessEnv, run?: Function}} opts
 *   `run` is injectable so the whole path is testable without spending a token.
 */
export function proposePlan({ statement = "", repo = "", env = process.env, run = runPlanner } = {}) {
  if (!planEnabled(env)) return { ok: false, reason: "planning is off — set MORNING_PLAN=1" };

  const text = String(statement || "").trim();
  if (!text) return { ok: false, reason: "no objective statement to plan" };

  const names = verifierNames();
  const answer = run(decompositionPrompt({ statement: text, repo, names }), { env });
  if (!answer?.ok) return { ok: false, reason: answer?.error || "planner did not answer" };

  const candidates = parsePlanCandidates(answer.output);
  const checked = validateProposedPlan(candidates, { statement: text, names });
  if (!checked.ok) return { ok: false, reason: checked.reason };

  return { ok: true, plan: checked.plan, source: "model" };
}
