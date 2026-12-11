// A refusal whose words carry no information is a dead end.
//
// FOUND BY THE FIFTH ADVERSARIAL PASS. `stwin complete` refused a mission and
// said:
//
//     refused by: work-happened
//     work-happened — the guard `work-happened` refused this mission —
//                     `stwin status` after a successful start shows what it checks
//
// It names the guard twice and never says what it wants. The real answer — no
// effect was ever proposed, so nothing the runtime can see was done — appeared
// nowhere, and `stwin status` does not in fact explain it.
//
// This runtime already refuses to ship a refusal that does not name the way out;
// `test/attack/a-refusal-names-the-way-out.test.js` exists for exactly that. The
// gap was that the guard TABLE and the remedy TABLE could drift apart in
// silence, which is the same failure the CLI and the brief had when one wrote
// `{text}` and the other read `choice`.
//
// This test reads the guards out of src/lifecycle.js and fails if any of them
// has no written remedy. It is the thing that was missing, not another string.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Guard names as the lifecycle actually defines them. */
function lifecycleGuards() {
  const src = readFileSync(join(ROOT, "src", "lifecycle.js"), "utf8");
  const body = src.slice(src.indexOf("const G = {"));
  return [...body.matchAll(/^\s+"([a-z][a-z-]+)":\s*\(/gm)].map((m) => m[1]);
}

/** Guard names the CLI has written a remedy for. */
function cliRemedies() {
  const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
  const body = src.slice(src.indexOf("const GUARD_REMEDIES = {"), src.indexOf("function remedyForGuard"));
  return [...body.matchAll(/^\s+"([a-z][a-z-]+)":/gm)].map((m) => m[1]);
}

describe("every guard names its way out", () => {
  test("the guard table is readable at all, or this test is vacuous", () => {
    const guards = lifecycleGuards();
    assert.ok(guards.length > 15, `expected the lifecycle's guards, found ${guards.length}`);
    assert.ok(guards.includes("work-happened"));
  });

  test("THE MEASURED FAILURE: no guard refuses without saying what it wants", () => {
    const remedies = new Set(cliRemedies());
    const missing = lifecycleGuards().filter((g) => !remedies.has(g));
    assert.deepEqual(missing, [],
      "these guards can refuse a mission and have no remedy written:\n  " + missing.join("\n  "));
  });

  // The same drift in the other direction. On 2026-09-18 the lifecycle renamed
  // `human-decision-or-budget-exhausted` to `abandon-reason-given`, because the
  // old name asserted a human decision the guard never checked. The remedy
  // table, picked from a branch written before the rename, still carried the
  // old key — whose text repeated that same false claim — and had nothing for
  // the new one. A remedy keyed to a guard that no longer exists is never
  // printed by a live refusal (both call sites print `err.violations`, which
  // come from the lifecycle's own table), so it hides the missing one instead
  // of standing in for it.
  test("no remedy is written for a guard the lifecycle does not have", () => {
    const guards = new Set(lifecycleGuards());
    const orphaned = cliRemedies().filter((r) => !guards.has(r));
    assert.deepEqual(orphaned, [],
      "these remedies name guards the lifecycle no longer defines:\n  " + orphaned.join("\n  "));
  });

  test("no remedy merely repeats the guard's own name", () => {
    const src = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    const body = src.slice(src.indexOf("const GUARD_REMEDIES = {"), src.indexOf("function remedyForGuard"));
    for (const [, name, text] of body.matchAll(/^\s+"([a-z][a-z-]+)":\s*(.+)$/gm)) {
      assert.doesNotMatch(text, new RegExp(`the guard \`?${name}`),
        `${name}'s remedy restates its own name instead of naming the way out`);
    }
  });
});
