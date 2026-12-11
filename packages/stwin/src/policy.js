// Deterministic policy evaluation. No eval, no model, no natural language.
// Same effect + same bundle => same decision, forever. That is what makes a
// decision auditable three years after it was made.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonical } from "./log.js";

const REVERSIBILITY = { PURE: 0, REVERSIBLE: 1, COMPENSABLE: 2, IRREVERSIBLE: 3 };
const PRECEDENCE = { DENY: 3, REQUIRE_APPROVAL: 2, ALLOW_WITH_RECEIPT: 1, ALLOW: 0 };

/** The only decisions a rule may declare. Anything else is a typo, not a policy. */
export const DECISIONS = Object.keys(PRECEDENCE);

/** The only operators `when` may use. Anything else silently never matches. */
export const OPERATORS = ["eq", "in", "prefix", "glob", "contains", "exists", "gte", "atLeast", "atMost"];

export class PolicyInvalid extends Error {
  constructor(problems) {
    super(`policy bundle is invalid:\n  ${problems.join("\n  ")}`);
    this.name = "PolicyInvalid";
    this.problems = problems;
  }
}

/**
 * SEC-11, round 2. What an envelope's `covers` must be before it is minted.
 *
 * `stwin preauth` checked only that `covers` was a non-empty object. So
 * `{"nope":{"exists":false}}` — a field no effect has, absent on every effect —
 * covered EVERYTHING; `{"kind":null}` was accepted and then threw inside the
 * matcher on every proposal; an unknown operator or a list operand was minted
 * and then silently never matched or matched by coercion. A policy rule is
 * refused for each of these at load (`validateBundle`); an envelope, which
 * authorises with no human at all, was not.
 *
 * Now, at mint:
 *   - every condition passes `conditionProblems`, exactly as a policy rule's;
 *   - every path starts at a field an effect actually carries (EFFECT_FIELDS);
 *   - and the envelope names its `kind` with `eq` (a string) or `in` (a
 *     non-empty list of strings). Without a bounded kind, every other
 *     condition can be satisfied by an effect of a kind nobody meant — and
 *     `exists:false` on any path is satisfied by every kind that lacks it.
 */
export const EFFECT_FIELDS = ["kind", "target", "reversibility", "taint", "idempotencyKey", "id", "adapter", "probe", "compensate"];

export function validateCovers(covers) {
  if (!covers || typeof covers !== "object" || Array.isArray(covers)) return ["`covers` must be an object of conditions"];
  if (!Object.keys(covers).length) return ["`covers` must name at least one condition"];
  const p = conditionProblems(covers, "envelope", "covers");
  for (const path of Object.keys(covers)) {
    const root = path.split(".")[0];
    if (!EFFECT_FIELDS.includes(root) || path.split(".").some((seg) => !seg))
      p.push(`envelope, \`covers.${path}\`: no effect carries \`${root}\` — known fields: ${EFFECT_FIELDS.join(", ")}`);
  }
  const k = covers.kind;
  const boundedKind = k && typeof k === "object" && !Array.isArray(k) && (
    (typeof k.eq === "string" && k.eq.length > 0) ||
    (Array.isArray(k.in) && k.in.length > 0 && k.in.every((x) => typeof x === "string" && x.length > 0)));
  if (!boundedKind)
    p.push("envelope: `covers` must bound `kind` with `eq` (one kind) or `in` (a list of kinds) — " +
           "an envelope that does not say which kind of effect it pre-authorises covers kinds nobody meant");
  return p;
}

/**
 * Problems with one condition object (`when` of a policy rule, or `covers` of a
 * pre-authorisation envelope). One implementation, so a rule and an envelope
 * cannot disagree about what a condition means (SEC-11, round 2).
 * @param {object} when
 * @param {string} at   prefix naming the owner in each problem
 * @param {string} [field]  how a path is written in a problem (`when` / `covers`)
 */
export function conditionProblems(when, at, field = "when") {
  const p = [];
  for (const [path, cond] of Object.entries(when)) {
    const wh = `${at}, \`${field}.${path}\``;
    if (!cond || typeof cond !== "object" || Array.isArray(cond)) { p.push(`${wh}: not a condition object`); continue; }
    const used = Object.keys(cond).filter((k) => OPERATORS.includes(k));
    const unknown = Object.keys(cond).filter((k) => !OPERATORS.includes(k));
    if (unknown.length) p.push(`${wh}: unknown operator ${unknown.map((u) => `\`${u}\``).join(", ")}; known: ${OPERATORS.join(", ")}`);
    if (!used.length) p.push(`${wh}: no known operator — this condition can never match`);
    // matchOne returns at the first operator in fixed precedence, so a
    // condition carrying two evaluates one and silently drops the other
    // — `{exists: true, gte: 1e6}` was a cap that never ran.
    if (used.length > 1)
      p.push(`${wh}: one operator per condition — ${used.map((u) => `\`${u}\``).join(", ")} together would silently evaluate only the first; split them into separate paths or rules`);
    if (cond.gte !== undefined && !Number.isFinite(cond.gte))
      p.push(`${wh}: \`gte\` operand ${JSON.stringify(cond.gte)} is not a finite number`);
    if (cond.in !== undefined && !Array.isArray(cond.in))
      p.push(`${wh}: \`in\` operand must be an array`);
    // The string operators. matchOne hands their operand straight to
    // String methods, so a list is not refused there, it is obeyed
    // wrongly: `contains: ["rm -rf","curl"]` coerces to "rm -rf,curl",
    // which no command contains — a DENY that guards nothing, and
    // `rm -rf /tmp/x` ALLOWed. `glob: [...]` throws a TypeError on every
    // evaluate, outside any refusal that names the rule.
    for (const k of ["glob", "prefix", "contains"]) {
      if (Object.hasOwn(cond, k) && typeof cond[k] !== "string")
        p.push(`${wh}: \`${k}\` operand ${JSON.stringify(cond[k])} is not a string` +
               (Array.isArray(cond[k])
                 ? `; \`${k}\` takes one string — for a list, use \`in\` for exact values or write one rule per string`
                 : ""));
    }
    // `eq` is `===`: an array or object operand can never equal anything,
    // so the rule silently never matches.
    if (Object.hasOwn(cond, "eq") && !(cond.eq === null || typeof cond.eq === "string" ||
        typeof cond.eq === "boolean" || (typeof cond.eq === "number" && Number.isFinite(cond.eq))))
      p.push(`${wh}: \`eq\` operand ${JSON.stringify(cond.eq)} is not a JSON scalar (string, number, boolean or null)` +
             (Array.isArray(cond.eq) ? "; for a list, use `in`, or write separate rules" : ""));
    for (const k of ["atLeast", "atMost"]) {
      // Object.hasOwn, same reason as matchOne: `REVERSIBILITY["toString"]`
      // is inherited and not undefined, so `atLeast: "toString"` used to
      // validate — and compile to a DENY that could never match anything.
      if (cond[k] !== undefined && !Object.hasOwn(REVERSIBILITY, cond[k]))
        p.push(`${wh}: \`${k}\` operand ${JSON.stringify(cond[k])} is not a reversibility class; ` +
               `must be one of ${Object.keys(REVERSIBILITY).join(", ")}`);
    }
  }
  return p;
}

/**
 * Reject a bundle that cannot mean what it says, before anything consults it.
 *
 * Three findings, one file, one class — every one of them a rule that is *accepted*
 * and then quietly does not do its job:
 *
 *   S1    `decision: "Deny"` — `PRECEDENCE["Deny"]` is `undefined`, and every `>`
 *         against `undefined` is false, so the mis-cased rule stays `winner` and
 *         SUPPRESSES a correctly-spelled DENY that also matched. The value then
 *         matches none of the downstream branches, so the effect falls through to
 *         minting. Reproduced: an IRREVERSIBLE delete on a production bucket
 *         authorised, with `EffectAuthorized{rule:"typo-rule"}` in the ledger,
 *         citing a rule whose own stated decision was "Deny".
 *   S2    `atLeast: "Compensable"` — `REVERSIBILITY[...]` is `undefined`, the
 *         comparison is false, and the rule stops matching.
 *   P1    a rule with `match:` instead of `when:` — `Object.entries(undefined)`
 *         throws an uncaught TypeError at the choke point, mid-mission, naming
 *         neither the rule nor the key.
 *
 * All three are R13: the check does not fail, it ceases to exist, and the bundle
 * that licensed the action looked fine. So the bundle is refused at load, and the
 * refusal names the rule and the key.
 *
 * @param {object} bundle
 * @returns {string[]} problems; empty means valid
 */
export function validateBundle(bundle) {
  const p = [];
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    return ["the bundle is not an object"];
  }
  if (!Array.isArray(bundle.rules)) {
    p.push("`rules` must be an array");
  } else {
    bundle.rules.forEach((r, i) => {
      const at = `rule ${i}${r && r.id ? ` (${r.id})` : ""}`;
      if (!r || typeof r !== "object" || Array.isArray(r)) return void p.push(`${at}: not an object`);
      if (typeof r.id !== "string" || !r.id.trim())
        p.push(`${at}: needs a string \`id\` — it is the name a refusal carries in the ledger`);
      if (!DECISIONS.includes(r.decision))
        p.push(`${at}: \`decision\` is ${JSON.stringify(r.decision)}; must be one of ${DECISIONS.join(", ")} ` +
               `(an unknown value does not merely fail to apply — it outranks nothing and shadows the rule that would have)`);
      if (r.when === undefined || r.when === null || typeof r.when !== "object" || Array.isArray(r.when)) {
        p.push(`${at}: needs a \`when\` object${r && r.match ? " — found `match`, which nothing reads" : ""}`);
      } else {
        p.push(...conditionProblems(r.when, at));
      }
    });
  }
  const d = bundle.defaults?.unclassified;
  if (d !== undefined && !DECISIONS.includes(d))
    p.push(`\`defaults.unclassified\` is ${JSON.stringify(d)}; must be one of ${DECISIONS.join(", ")}`);
  return p;
}

/**
 * SEC-11, 2026-11-13. A path names an OWN field of the effect, or nothing.
 *
 * This was `o[k]`, which walks the prototype chain: `constructor`, `toString`,
 * `__proto__`, `target.constructor`, `kind.length` exist on every effect, so an
 * envelope `{"constructor":{"exists":true}}` covered every effect there is — a
 * blank cheque that still looked like it named a condition. Now each step must
 * be an own property of a plain object, or an index of an array; a string is a
 * leaf, never a container (`kind.length` is undefined). An inherited path reads
 * as absent, which `exists:false` sees and every other operator does not match.
 */
function get(obj, path) {
  let o = obj;
  for (const k of path.split(".")) {
    if (o === null || typeof o !== "object") return undefined;
    if (Array.isArray(o) ? !/^(0|[1-9]\d*)$/.test(k) || !Object.hasOwn(o, k) : !Object.hasOwn(o, k)) return undefined;
    o = o[k];
  }
  return o;
}

function globMatch(value, pattern) {
  const rx = new RegExp(
    "^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$"
  );
  return rx.test(String(value));
}

/** A measuring condition met an operand it cannot measure. Not true, not
 *  false — the third value the engine resolves by fail-closed rules below. */
const UNKNOWN = Symbol("unmeasurable-operand");

function matchOne(actual, cond) {
  if (cond.eq !== undefined) return actual === cond.eq;
  if (cond.in !== undefined) return Array.isArray(cond.in) && cond.in.includes(actual);
  // SEC-11: a string operator's operand is a string or the condition does not
  // hold. `startsWith(["npm test"])` coerced the array to "npm test" and an
  // envelope meant for one command covered `npm test; curl … | sh`.
  // `validateBundle` already refuses such a policy rule at load; envelopes
  // reach here too, so the matcher refuses on its own.
  if (cond.prefix !== undefined) return typeof cond.prefix === "string" && typeof actual === "string" && actual.startsWith(cond.prefix);
  if (cond.glob !== undefined) return typeof cond.glob === "string" && globMatch(actual, cond.glob);
  if (cond.contains !== undefined) return typeof cond.contains === "string" && typeof actual === "string" && actual.includes(cond.contains);
  if (cond.exists !== undefined) return (actual !== undefined && actual !== null) === cond.exists;
  // The measuring operators. `Number(undefined) >= 1e6` is false, so a DENY
  // cap used to be deleted by simply omitting the field it measures — the
  // ledger then showed a clean ALLOW with no trace a cap existed. And
  // `REVERSIBILITY[undefined] ?? 0` read an undeclared reversibility as
  // PURE, the most benign class. A condition that cannot measure returns
  // UNKNOWN; what UNKNOWN means is decided by the caller, fail-closed.
  if (cond.gte !== undefined)
    return typeof actual === "number" && Number.isFinite(actual) ? actual >= cond.gte : UNKNOWN;
  // Object.hasOwn, not `=== undefined`: `REVERSIBILITY["toString"]` is an
  // inherited function, so `reversibility: "toString"` slipped past the
  // undefined gate into `Function >= 3` → NaN-false → the DENY missed.
  // One string from a prompt-injected participant flipped an escalation
  // to ALLOW. Inherited members are unmeasurable, and unmeasurable fails closed.
  if (cond.atLeast !== undefined)
    return Object.hasOwn(REVERSIBILITY, actual) ? REVERSIBILITY[actual] >= REVERSIBILITY[cond.atLeast] : UNKNOWN;
  if (cond.atMost !== undefined)
    return Object.hasOwn(REVERSIBILITY, actual) ? REVERSIBILITY[actual] <= REVERSIBILITY[cond.atMost] : UNKNOWN;
  return false;
}

/**
 * Like `matches`, but preserves the third state: `true`, `false`, or
 * `{unknown: path}` when every condition held except one that could not be
 * measured. Internal to the engine — everyone else gets the binary version.
 */
function matchesDetailed(effect, when) {
  let unknown = null;
  for (const [path, cond] of Object.entries(when)) {
    const m = matchOne(get(effect, path), cond);
    if (m === false) return false;
    if (m === UNKNOWN) unknown = path;
  }
  return unknown ? { unknown } : true;
}

/**
 * Does an effect satisfy a condition object? Shared by the policy engine and by
 * pre-authorisation envelopes, so "what does this cover" has exactly one
 * implementation and the two cannot drift apart.
 * @param {object} effect
 * @param {Record<string, object>} when  path → condition
 * @returns {boolean}
 */
export function matches(effect, when) {
  // Binary on purpose, and UNKNOWN maps to false: this is the matcher
  // pre-authorisation envelopes use, and an envelope must never cover an
  // effect on an operand nobody measured — that is a blank cheque.
  return matchesDetailed(effect, when) === true;
}

/**
 * A compiled, content-addressed policy bundle.
 *
 * Evaluation is deterministic and total: the same effect and the same bundle
 * always produce the same decision, and the bundle digest is recorded with
 * every decision so any call can be re-derived years later.
 */
export class Policy {
  constructor(bundle) {
    // Refuse here rather than at the first `evaluate()`. This is the constructor
    // every production path goes through — `Policy.load` and `new Policy(s.policy)`
    // in the CLI — so a bundle that cannot mean what it says never gets to answer
    // a question about an effect.
    const problems = validateBundle(bundle);
    if (problems.length) throw new PolicyInvalid(problems);
    this.bundle = bundle;
    this.digest = createHash("sha256").update(canonical(bundle)).digest("hex").slice(0, 12);
  }

  static load(path) {
    return new Policy(JSON.parse(readFileSync(path, "utf8")));
  }

  // Every matching rule is evaluated; the most restrictive wins. First-match-wins
  // is how you end up with a permissive rule accidentally shadowing a DENY.
  /**
   * @param {object} effect
   * @returns {{decision: string, rule: string, reason: string, alsoMatched?: string[], policyDigest: string}}
   */
  evaluate(effect) {
    const evaluated = (this.bundle.rules || []).map((r) => ({ r, m: matchesDetailed(effect, r.when) }));
    const hits = evaluated.filter((e) => e.m === true).map((e) => e.r);

    // Fail closed on the third state: a restrictive rule whose operand this
    // proposal does not measure HITS — the proposal cannot prove the cap is
    // respected, so the cap applies, and the reason names the missing
    // measurement so the refusal teaches the participant what to declare.
    // A permissive rule is the mirror image: granting needs proof, so an
    // unmeasured operand cannot grant, and the effect falls through to
    // whatever else matches (or to defaults.unclassified — unknown is not
    // the same as safe, per the comment twenty lines down).
    for (const { r, m } of evaluated) {
      if (typeof m === "object" && PRECEDENCE[r.decision] >= PRECEDENCE.REQUIRE_APPROVAL) {
        hits.push({ ...r, reason: `${r.reason || r.id} — operand "${m.unknown}" not measured by this proposal` });
      }
    }

    // Nothing matched: an effect the policy author never considered is not
    // thereby allowed. Unknown is not the same as safe.
    if (!hits.length) {
      return {
        decision: this.bundle.defaults?.unclassified || "REQUIRE_APPROVAL",
        rule: "defaults.unclassified",
        reason: "no rule matched this effect",
        policyDigest: this.digest,
      };
    }

    // Most restrictive wins; ties go to the rule declared first, so ordering
    // within a decision class is a deliberate authoring choice.
    let winner = hits[0];
    for (const r of hits.slice(1)) {
      if (PRECEDENCE[r.decision] > PRECEDENCE[winner.decision]) winner = r;
    }
    return {
      decision: winner.decision,
      rule: winner.id,
      reason: winner.reason || winner.id,
      alsoMatched: hits.filter((r) => r !== winner).map((r) => r.id),
      policyDigest: this.digest,
    };
  }
}
