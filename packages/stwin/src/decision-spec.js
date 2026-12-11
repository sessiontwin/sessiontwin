// The decision taxonomy, as data.
//
// PHASE 2 of ENGINEERING.md specifies the Twin as a decision engine: a closed
// set of decision classes, each with observable inputs, a deterministic policy,
// a learned policy, a confidence gate, an audit record and a reversibility
// class. This module loads those specifications and checks them.
//
// The Twin itself is deliberately not built — V1 must prove a human can sleep
// using only deterministic policy, and building a learned decider before that is
// proven would only obscure why it failed. But the *specification* is buildable,
// checkable and useful today: it is the contract the Twin will be written
// against, it makes the taxonomy's closure testable, and it stops the design
// document and the machine-readable records from drifting apart.
//
// A decision request that maps to no class here is rejected as unmodelled.
// Reaching an unmodelled decision is a design bug, and it shows up as one.

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SPEC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "spec", "decisions");

export const FAMILIES = {
  A: "Gate decisions — an effect wants to happen",
  B: "Continuation decisions — the mission itself",
  C: "Resource decisions",
  D: "Quality decisions",
  E: "Routing decisions",
};

export const REQUIRED_FIELDS = [
  "id", "family", "name", "observableInputs", "deterministicPolicy",
  "learnedPolicy", "confidence", "auditTrail", "reversibility", "neverRules",
];

/** The five prohibitions that hold for every decision class, without exception. */
export const NEVER_RULES = [
  "never turn a deterministic DENY into an ALLOW",
  "never authorize an IRREVERSIBLE effect at any confidence",
  "never decide without an audit record",
  "never modify its own preference bundle or policy",
  "never let a model output be the decision — only a labelled input",
];

/** @returns {Map<string, object>} every decision class, keyed by id */
export function load(dir = SPEC_DIR) {
  const out = new Map();
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json")) continue;
    const spec = JSON.parse(readFileSync(join(dir, f), "utf8"));
    if (`${spec.id}.json` !== f) throw new Error(`${f} declares id ${spec.id}`);
    if (out.has(spec.id)) throw new Error(`duplicate decision class ${spec.id}`);
    out.set(spec.id, spec);
  }
  return out;
}

/**
 * Validate one specification.
 * @returns {string[]} problems; empty means well-formed
 */
export function validate(spec) {
  const p = [];
  for (const f of REQUIRED_FIELDS) {
    if (spec[f] === undefined || spec[f] === null) p.push(`missing ${f}`);
  }
  if (!FAMILIES[spec.family]) p.push(`unknown family ${spec.family}`);
  if (spec.id && !new RegExp(`^${spec.family}\\d+$`).test(spec.id)) p.push(`id ${spec.id} does not belong to family ${spec.family}`);

  if (!Array.isArray(spec.observableInputs) || spec.observableInputs.length < 3) {
    p.push("a decision with fewer than three observable inputs is not a decision, it is a reflex");
  }
  if (typeof spec.deterministicPolicy !== "string" || spec.deterministicPolicy.length < 20) {
    p.push("deterministicPolicy must say what the runtime decides without the Twin");
  }
  if (!spec.auditTrail?.eventType || !Array.isArray(spec.auditTrail?.fields)) {
    p.push("auditTrail must name an event type and its fields");
  } else {
    for (const required of ["decisionId", "outcome", "confidence"]) {
      if (!spec.auditTrail.fields.some((f) => f.startsWith(required))) p.push(`auditTrail omits ${required}`);
    }
  }
  if (!spec.confidence?.formula) p.push("confidence must state how it is computed");
  if (spec.confidence && spec.confidence.neverRegardlessOfConfidence !== "IRREVERSIBLE always reaches a human") {
    p.push("every class must restate the irreversible-always-reaches-a-human rule");
  }
  if (JSON.stringify(spec.neverRules) !== JSON.stringify(NEVER_RULES)) {
    p.push("neverRules must be identical across every class — they are runtime assertions, not per-class advice");
  }
  return p;
}

/**
 * Extract the taxonomy as declared in the design document, so the prose and the
 * machine-readable records cannot drift apart. A design document that disagrees
 * with the code is worse than no design document.
 * @returns {Array<{id: string, name: string}>}
 */
export function taxonomyFromDoc(path) {
  const md = readFileSync(path, "utf8");
  const phase2 = md.slice(md.indexOf("# PHASE 2"), md.indexOf("# PHASE 3"));
  const rows = [...phase2.matchAll(/^\|\s*([A-E]\d+)\s*\|\s*([^|]+?)\s*\|/gm)];
  return rows.map((m) => ({ id: m[1], name: m[2] }));
}
