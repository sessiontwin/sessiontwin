// Hiring must change what executes, not only what is stored.
//
// Found 2026-08-22 by audit. `executeHireTransaction` creates an Agent row with
// `role_title`, `department_id`, `autonomy_level` and a `code_context` written
// at hire time — and none of it reached the machine that does the work. The
// claim response carried `agent_id` and nothing else; `morning/lib/watch.js`
// persists that id into local bookkeeping and never reads it. Grepping
// `stwin/src` and `morning/lib` for `role_title`, `autonomy_level`, `persona` or
// `system_prompt` returned zero hits.
//
// So an unhired workspace could do everything a hired one could, minus a default
// repo and a department-scoped policy match. "Hire an AI employee" was a record,
// a billing unit and a name — the founder's central act in this product, with no
// effect on execution.
//
// This test holds the claim to carrying the identity. It does not assert that a
// runtime obeys it — that is the next step and it lives in another repository —
// but it makes the hand-off exist and refuses to let it silently disappear.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = readFileSync(join(ROOT, "base44/functions/report/entry.js"), "utf8");
const AGENT_SCHEMA = JSON.parse(readFileSync(join(ROOT, "base44/entities/Agent.json"), "utf8"));

describe("a hire that reaches no runtime is a record", () => {
  test("every claim response carries the employee, not just their id", () => {
    const idCarries = [...ENTRY.matchAll(/agent_id:\s*mission\.agent_id\s*\|\|\s*null,/g)].length;
    const employeeCarries = [...ENTRY.matchAll(/employee:\s*await employeeForClaim\(/g)].length;
    assert.ok(idCarries > 0, "the claim no longer returns agent_id — this test must follow the rename");
    assert.equal(employeeCarries, idCarries,
      `${idCarries} claim payload(s) return agent_id but only ${employeeCarries} return the employee. `
      + "A claim that hands back an id the runtime cannot resolve is the shape that made hiring decorative.");
  });

  test("the identity it carries is the identity hiring actually wrote", () => {
    const props = new Set(Object.keys(AGENT_SCHEMA.properties || {}));
    const start = ENTRY.indexOf("async function employeeForClaim");
    assert.ok(start > 0, "employeeForClaim has been renamed — this test must follow it");
    const body = ENTRY.slice(start, ENTRY.indexOf("\n}", start));

    // Each field the hand-off promises must be a field the Agent row really has,
    // or the runtime receives a name for something that is always null — the
    // reader-with-no-writer shape, one layer along.
    for (const field of ["role_title", "department_id", "autonomy_level", "code_context"]) {
      assert.match(body, new RegExp(`\\b${field}\\b`),
        `the claim drops ${field}, which hiring writes and the runtime needs to act as this employee`);
      assert.ok(props.has(field),
        `${field} is handed to the runtime but does not exist on the Agent entity`);
    }
  });

  test("a mission with no employee still claims cleanly", () => {
    const start = ENTRY.indexOf("async function employeeForClaim");
    const body = ENTRY.slice(start, ENTRY.indexOf("\n}", start));
    assert.match(body, /if \(!agentId\) return null;/,
      "an unhired mission must claim exactly as before — this hand-off is additive or it is a regression");
    assert.match(body, /catch\(\(\) => null\)/,
      "a missing Agent row must not fail the claim; work outlives the record of who was asked to do it");
  });
});
