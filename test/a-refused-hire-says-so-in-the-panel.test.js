/**
 * `e2e:os-browser` hung for thirty seconds on a modal and reported a timeout.
 * The actual event was a refusal: the backend answered
 * `service token cannot hire_agent`, and NOTHING in the product said so.
 *
 * `handleHire`'s catch set a toast and never closed the dialog; `finally`
 * re-enabled the button. So the founder clicked the one button that mattered,
 * watched nothing happen, and had no way to learn why — a refusal the user cannot
 * see is indistinguishable from a broken button. HirePanel also had a bare
 * `return` for blocked executors: same silence, different path.
 *
 * The IAM rule itself is CORRECT and is not touched here. `hire_agent` is
 * owner-only and a service token is not an owner; that boundary is the point.
 * What was wrong was that the refusal was invisible.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const panel = read("src/components/os/HirePanel.jsx");
const runtime = read("src/pages/OS.runtime.jsx");
const iam = read("supabase/functions/_shared/iam.ts");

describe("a refused hire says so in the panel", () => {
  it("the failure reaches the dialog, not only a toast", () => {
    assert.match(runtime, /setHireError\(e\.message \|\| "Hire failed"\)/);
    assert.match(runtime, /error=\{hireError\}/);
    assert.match(panel, /className="hire-error" role="alert"/);
    assert.match(panel, /Not hired/);
  });

  it("a blocked executor no longer returns in silence", () => {
    assert.doesNotMatch(
      panel,
      /if \(BLOCKED_LIVE_EXECUTORS\.has\(rawExecutor\)\) return;/,
      "a bare return is a button that does nothing and explains nothing",
    );
    assert.match(panel, /onBlocked\?\.\(/);
  });

  it("a stale refusal does not greet the next hire", () => {
    assert.match(runtime, /setHireError\(""\);\n\s*setHireBusy\(true\)/);
  });

  it("the IAM boundary is intact — this fix did not buy green with a hole", () => {
    // If a later change makes the journey pass by letting service tokens hire,
    // that is not a fix, and this is where it gets caught.
    assert.match(iam, /service token cannot \$\{action\}/);
    assert.match(iam, /reason: "service_action_denied"/);
    assert.doesNotMatch(
      iam,
      /SERVICE_TOKEN_OWNER_ACTIONS[\s\S]{0,400}["']hire_agent["']/,
      "hire_agent must never be whitelisted for service tokens",
    );
  });
});
