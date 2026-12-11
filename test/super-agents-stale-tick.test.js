/**
 * Q7 — Super Agents: a dead tick is not a patient manager.
 *
 * THE-COMPANY.md §38: missing or stale last_tick_at is "Management has not
 * run" / stale — never planning, never activity theater. Cards still come
 * only from real objective owners; empty remains NOT STAFFED.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/components/os/views/SuperAgentsView.jsx"), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const live = stripComments(src);

describe("SuperAgentsView last_tick_at honesty", () => {
  it("the view reads last_tick_at and says has not run / stale", () => {
    assert.match(src, /last_tick_at/);
    assert.match(live, /Management has not run/);
    assert.match(live, /stale/);
    assert.match(src, /MANAGEMENT_STALE_AFTER_MS|stale_after_ms/);
  });

  it("missing or stale last_tick_at overrides activity theater", () => {
    assert.match(src, /managementTickLine/);
    assert.match(src, /last_tick_at/);
    assert.doesNotMatch(live, /["']planning["']/);
    assert.doesNotMatch(live, /Management is planning/);
  });

  it("does not mint cards from DEPARTMENT_REGISTRY; empty is NOT STAFFED", () => {
    assert.doesNotMatch(src, /DEPARTMENT_REGISTRY/);
    assert.match(src, /Not staffed\. No Super Agent is managing anything/);
  });
});
