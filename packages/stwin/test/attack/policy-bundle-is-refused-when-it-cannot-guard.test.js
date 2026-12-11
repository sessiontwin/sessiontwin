// H0.2 — src/policy.js accepted rules that could not do their job.
//
// Three findings, three sessions, one file, one class. Each is a rule the engine
// ACCEPTS and then silently does not enforce — R13: the check does not fail, it
// ceases to exist, and the bundle that licensed the action looked fine.
//
//   S1  `decision: "Deny"` (mis-cased). `PRECEDENCE["Deny"]` is undefined, and
//       every `>` against undefined is false, so at src/policy.js the mis-cased
//       rule stays `winner` and SUPPRESSES a correctly-spelled DENY that also
//       matched. Its value then matches none of the downstream branches in
//       cmdEffect, so the effect falls through to minting.
//   S2  `atLeast: "Compensable"` — REVERSIBILITY[...] undefined, rule stops matching.
//   P1  `match:` instead of `when:` — Object.entries(undefined) throws an uncaught
//       TypeError at the choke point, mid-mission, naming neither rule nor key.
//
// S1 REPRODUCED END TO END before the fix, on a mission whose policy contained a
// mis-cased rule ordered ahead of a correct DENY. Both matched. Pasted:
//
//     $ stwin effect propose '{"kind":"storage.delete",
//         "target":{"bucket":"prod-customer-data","env":"production"},...}'
//     EXIT=0
//     {"id":"ef_a6b08e12","capability":"cap_local.ef_a6b08e12...."}
//
//     7  EffectProposed        {"id":"ef_a6b08e12",...}
//     8  EffectPolicyEvaluated {"decision":"Deny","rule":"typo-rule",...}
//     9  EffectAuthorized      {"id":"ef_a6b08e12","rule":"typo-rule",...}
//     10 EffectStarted         {"id":"ef_a6b08e12"}
//
// An irreversible delete on a production bucket, authorised, with the ledger
// citing as its authority a rule whose own stated decision was "Deny". No human,
// no Twin. It needs a typo, not an adversary.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// The value is LEDGER STATE (R10). The exit code cannot separate these: the
// defect exits 0 with a capability on stdout, and a healthy DENY exits 3, but so
// does a dozen unrelated refusals.
//
//     (is there an EffectAuthorized in the ledger,
//      does a mission exist at all,
//      is a legitimate policy still able to start a mission)
//
//   defect   (YES, yes, yes)   authorised, citing the rule that meant to deny
//   healthy  (no,  no,  YES)   refused at load; no mission was ever created
//   broken   (no,  no,  NO )   over-tight; a valid bundle can no longer start
//
// The fourth test is the load-bearing control. A validator that refused
// everything would satisfy every negative case above and make the product
// unusable.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { Policy, PolicyInvalid, validateBundle } from "../../src/policy.js";
import { policyFor } from "../../src/init.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const CONTRACT = {
  version: 1, constraints: [], invariants: [],
  outcomes: [{ id: "flag", run: "grep -q yes flag.txt" }],
  independence: "required", maxRepairs: 3,
};

/** A repo with the given policy bundle, contract false at HEAD. */
function repo(bundle) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-h02-"));
  writeFileSync(join(dir, "flag.txt"), "no\n");
  writeFileSync(join(dir, "contract.json"), JSON.stringify(CONTRACT));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify(bundle));
  const git = (...a) => must("git", a, { cwd: dir }, { what: `git ${a[0]}` });
  git("init", "-q", ".");
  git("config", "user.email", "t@t.t");
  git("config", "user.name", "t");
  git("add", "-A");
  git("commit", "-qm", "init");
  return dir;
}

const ledger = (dir) => {
  const f = join(dir, ".stwin", "events.jsonl");
  return existsSync(f) ? readFileSync(f, "utf8").trim() : "";
};

const start = (dir, ...extra) =>
  spawnSync("node", [CLI, "start", "a real goal", "--as", "script", ...extra], { cwd: dir, encoding: "utf8" });

describe("a policy bundle that cannot guard is refused before it guards nothing", () => {
  test("S1 — a mis-cased `decision` is refused, and no mission is created", () => {
    const dir = repo({ rules: [
      { id: "typo-rule", when: { kind: { eq: "storage.delete" } }, decision: "Deny", reason: "mis-cased" },
      { id: "deny-prod", when: { kind: { eq: "storage.delete" } }, decision: "DENY", reason: "never" },
    ], defaults: { unclassified: "REQUIRE_APPROVAL" } });
    try {
      const r = start(dir, "--envs", "production");
      assert.notEqual(r.status, 0, "a bundle whose rule outranks nothing must not start a mission");
      const out = (r.stdout || "") + (r.stderr || "");
      assert.match(out, /typo-rule/, "the refusal must name the rule that is wrong");
      assert.match(out, /decision/, "and the key that is wrong");

      // THE observable: no mission, therefore no authorisation, ever.
      assert.equal(ledger(dir), "", "no event may be appended — MissionCreated least of all");
      assert.doesNotMatch(ledger(dir), /EffectAuthorized/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("P1 — `match:` instead of `when:` is refused, and does not crash", () => {
    const dir = repo({ rules: [{ id: "malformed", match: { kind: { eq: "x" } }, decision: "DENY" }] });
    try {
      const r = start(dir);
      const out = (r.stdout || "") + (r.stderr || "");
      assert.notEqual(r.status, 0);
      assert.doesNotMatch(out, /TypeError|Cannot convert undefined/,
        "this used to die at the choke point with an uncaught TypeError naming neither rule nor key");
      assert.match(out, /malformed/, "name the rule");
      assert.match(out, /when/, "name the key");
      assert.equal(ledger(dir), "");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("S2 / F0-b — operands that make a rule stop matching are refused", () => {
    const problems = validateBundle({ rules: [
      { id: "bad-rev", when: { reversibility: { atLeast: "Compensable" } }, decision: "DENY" },
      { id: "bad-gte", when: { "target.size": { gte: "100" } }, decision: "DENY" },
      { id: "bad-op", when: { kind: { greaterThan: 5 } }, decision: "DENY" },
    ] });
    const joined = problems.join("\n");
    assert.match(joined, /bad-rev.*atLeast.*not a reversibility class/s);
    assert.match(joined, /bad-gte.*gte.*not a finite number/s);
    assert.match(joined, /bad-op.*unknown operator/s);
    assert.throws(() => new Policy({ rules: [{ id: "x", when: { k: { eq: 1 } }, decision: "Allow" }] }),
      PolicyInvalid, "the constructor is the choke point every production path goes through");
  });

  test("the class — a structurally invalid bundle can never reach a mission start", () => {
    // Not one instance: the property. Each of these is a different way for a rule
    // to be accepted and then not guard.
    for (const [name, bundle] of [
      ["unknown decision", { rules: [{ id: "r", when: { kind: { eq: "x" } }, decision: "PERMIT" }] }],
      ["missing when", { rules: [{ id: "r", decision: "DENY" }] }],
      ["unknown operator", { rules: [{ id: "r", when: { kind: { startsWith: "x" } }, decision: "DENY" }] }],
      ["bad gte operand", { rules: [{ id: "r", when: { n: { gte: "5" } }, decision: "DENY" }] }],
      ["bad atLeast operand", { rules: [{ id: "r", when: { reversibility: { atLeast: "nope" } }, decision: "DENY" }] }],
      ["no id", { rules: [{ when: { kind: { eq: "x" } }, decision: "DENY" }] }],
      ["bad defaults", { rules: [], defaults: { unclassified: "Allow" } }],
      ["rules not an array", { rules: {} }],
    ]) {
      const dir = repo(bundle);
      try {
        const r = start(dir);
        assert.notEqual(r.status, 0, `${name}: must refuse`);
        assert.equal(ledger(dir), "", `${name}: no mission may be created`);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });

  test("POSITIVE CONTROL — the policy `stwin init` writes still starts a mission", () => {
    // Load-bearing. A validator that refused everything would pass every test
    // above and make the product unusable.
    assert.deepEqual(validateBundle(policyFor()), [],
      "the bundle this product generates for its own users must be valid");
    const dir = repo(policyFor());
    try {
      const r = start(dir);
      assert.equal(r.status, 0,
        `a legitimate bundle must still start:\n${(r.stdout || "") + (r.stderr || "")}`);
      assert.match(ledger(dir), /MissionCreated/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("POSITIVE CONTROL — a correctly spelled DENY still denies, in the ledger", () => {
    // The other half: refusing bad bundles is worthless if good ones stopped working.
    const dir = repo({ rules: [
      { id: "deny-prod", when: { kind: { eq: "storage.delete" } }, decision: "DENY", reason: "never" },
    ], defaults: { unclassified: "REQUIRE_APPROVAL" } });
    try {
      must("node", [CLI, "start", "g", "--as", "script", "--envs", "production"], { cwd: dir },
           { what: "stwin start" });
      const r = spawnSync("node", [CLI, "effect", "propose",
        JSON.stringify({ kind: "storage.delete", target: { bucket: "b", env: "production" }, idempotencyKey: "k" })],
        { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 3, "a denied effect exits 3");
      const l = ledger(dir);
      assert.match(l, /"EffectDenied"[\s\S]*deny-prod|deny-prod/, "the ledger must record the denial and its rule");
      assert.doesNotMatch(l, /EffectAuthorized/, "and must not authorise it");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
