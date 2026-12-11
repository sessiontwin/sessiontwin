/**
 * Turning "fix the tax rounding" into a bar that cannot be argued with.
 *
 * Drafted by the architect agent, which is a different agent from the worker
 * and has no tools at all. That separation is not ceremony: a worker that
 * writes its own contract writes an easy one, every time, without ever
 * intending to.
 *
 * The parse is deliberately unforgiving. A contract that half-parsed into one
 * vague check would freeze a bar that means nothing, and the mission would then
 * pass it — which is worse than refusing to start, because it produces a green
 * result nobody should trust.
 */

import { ask } from "./shared/agent.js";

export class CannotDraftContract extends Error {
  constructor(reason) {
    super(`the contract could not be drafted: ${reason}`);
    this.name = "CannotDraftContract";
  }
}

const ASK = `Turn this goal into a contract: a small set of checks that a machine can decide, without the worker's cooperation.

GOAL: %GOAL%

Reply with JSON only, no prose, no fence:

{"checks":[{"id":"kebab-case-id","description":"one line a human can read","kind":"output_matches","spec":{"given":<the input>,"expect":<the exact correct answer>}}],"budget":{"max_attempts":4,"max_steps":60}}

Rules:
- Between 1 and 4 checks. Fewer, sharper checks beat more vague ones.
- Every case must DISTINGUISH correct work from the plausible wrong version. A case that both a correct and a subtly-buggy implementation pass is worse than no case: it makes the contract look rigorous while testing nothing. Think about what the likely bug is, then write the case that separates it.
- "args" is the argument list. "expect" is the exact return value, JSON-comparable.
- Use "output_matches" only. The runtime that checks these cannot execute submitted code, so a check that needs to run code cannot be decided and will be refused rather than answered.
- "given" is the input the worker will be shown. "expect" is the exact correct answer, and the worker never sees it.`;

/**
 * @param {any} base44 an authenticated client
 * @param {string} goal
 */
/**
 * The contract for a mission that edits a repository.
 *
 * Not drafted by a model, because there is nothing to draft: what "done" means
 * for a pull request is whatever that repository's workflow already runs. An
 * agent inventing checks here would be inventing a bar next to the real one,
 * and the real one is the only one anybody merges on.
 */
export function repoContract(repo) {
  return {
    checks: [{
      id: "ci",
      description: `${repo}'s own test suite passes on the pull request`,
      kind: "ci_passes",
      spec: {},
    }],
    budget: { max_attempts: 3, max_steps: 40 },
  };
}

export async function draftContract(base44, goal) {
  const convo = await base44.asServiceRole.agents.createConversation({
    agent_name: "architect",
    metadata: { purpose: "contract" },
  });

  const text = await ask(base44.asServiceRole, convo, ASK.replace("%GOAL%", goal));
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new CannotDraftContract(`the architect did not return JSON. It said: ${text.slice(0, 300)}`);
  }

  if (!Array.isArray(parsed.checks) || parsed.checks.length === 0) {
    throw new CannotDraftContract("no checks were produced, and a contract with no checks passes vacuously");
  }

  const checks = parsed.checks.map((c, i) => {
    if (!c || !c.kind || !c.description) throw new CannotDraftContract(`check ${i} is missing a kind or a description`);
    if (!["ci_passes", "output_matches", "artifact_exists"].includes(c.kind)) throw new CannotDraftContract(`check ${i} has unknown kind "${c.kind}"`);
    // `ci_passes` carries no spec: what it means is decided by the repository's
    // own workflow file, not by anything written here. That is the point of it.
    if (c.kind === "ci_passes") return { id: c.id || "ci", description: String(c.description).slice(0, 300), kind: "ci_passes", spec: {} };
    if (c.kind === "output_matches") {
      if (c.spec?.given === undefined) throw new CannotDraftContract(`check ${i} gives the worker no input`);
      if (c.spec?.expect === undefined) {
        // A check with no expected value passes against anything.
        throw new CannotDraftContract(`check ${i} declares no expected answer, so it could only ever pass vacuously`);
      }
    }
    return { id: c.id || `check-${i + 1}`, description: String(c.description).slice(0, 300), kind: c.kind, spec: c.spec ?? {} };
  });

  return {
    checks: checks.slice(0, 4),
    budget: {
      max_attempts: Math.min(Math.max(Number(parsed.budget?.max_attempts) || 4, 1), 6),
      max_steps: Math.min(Math.max(Number(parsed.budget?.max_steps) || 60, 5), 200),
    },
  };
}
