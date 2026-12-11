/**
 * Policy Edge — closed kinds, ask-more-only, fail-closed missing table.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const pol = await import(
  pathToFileURL(join(ROOT, "functions/_shared/policy-edge.ts")).href
);

describe("normalizePolicy", () => {
  it("refuses unknown and permission-shaped kinds", () => {
    const unknown = pol.normalizePolicy({ kind: "stop_asking" });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /Unknown policy/);

    const widen = pol.normalizePolicy({ kind: "auto_approve" });
    assert.equal(widen.ok, false);

    const skip = pol.normalizePolicy({ kind: "proceed_without_asking" });
    assert.equal(skip.ok, false);
  });

  it("accepts the four constraint kinds", () => {
    for (const kind of pol.POLICY_KIND_NAMES) {
      const input = { kind, params: {} };
      if (kind === "ask_before_department") input.params = { department_id: "engineering" };
      if (kind === "ask_before_repo") input.params = { repo: "acme/app" };
      if (kind === "cap_attempts") input.params = { max_attempts: 2 };
      const out = pol.normalizePolicy(input);
      assert.equal(out.ok, true, kind);
      assert.equal(out.policy.schema, pol.POLICY_SCHEMA);
      assert.equal(out.policy.status, "active");
    }
  });

  it("cap_attempts must be 1..20 integer", () => {
    assert.equal(pol.normalizePolicy({ kind: "cap_attempts", params: { max_attempts: 0 } }).ok, false);
    assert.equal(pol.normalizePolicy({ kind: "cap_attempts", params: { max_attempts: 21 } }).ok, false);
    assert.equal(pol.normalizePolicy({ kind: "cap_attempts", params: { max_attempts: 1.5 } }).ok, false);
  });
});

describe("applyPolicies", () => {
  it("cannot return proceed-without-asking", () => {
    const src = read("functions/_shared/policy-edge.ts");
    assert.match(src, /No "proceed without asking"/);
    assert.match(src, /Never a permission/);
    const none = pol.applyPolicies([], { objective: { statement: "x", target: "y" } });
    assert.equal(none.hold, false);
    assert.equal("proceed" in none, false);
  });

  it("require_target holds when the objective states no success", () => {
    const held = pol.applyPolicies(
      [{ id: "p1", kind: "require_target", status: "active", params: {} }],
      { objective: { statement: "do the thing", target: "" } },
    );
    assert.equal(held.hold, true);
    assert.equal(held.reason, "policy");
    assert.match(held.question, /no definition of success/);
  });

  it("retired policies do not hold", () => {
    const held = pol.applyPolicies(
      [{ id: "p1", kind: "require_target", status: "retired", params: {} }],
      { objective: { statement: "do the thing", target: "" } },
    );
    assert.equal(held.hold, false);
  });
});

describe("policies migration", () => {
  it("deny-all RLS and closed kinds", () => {
    const sql = read("migrations/20260814020000_policies.sql");
    assert.match(sql, /create table if not exists public\.policies/);
    assert.match(sql, /ask_before_department/);
    assert.match(sql, /require_target/);
    assert.match(sql, /policies_anon_deny/);
    assert.match(sql, /using \(false\)/);
    assert.doesNotMatch(sql, /auto_approve/);
  });
});

describe("missing table", () => {
  it("isMissingPoliciesRelation matches PostgREST absence", () => {
    assert.equal(pol.isMissingPoliciesRelation({ code: "42P01" }), true);
    assert.equal(pol.isMissingPoliciesRelation({ code: "PGRST205" }), true);
    assert.equal(pol.isMissingPoliciesRelation({ message: "Could not find the table 'public.policies' in the schema cache" }), true);
    assert.equal(pol.isMissingPoliciesRelation({ message: "ok" }), false);
  });
});
