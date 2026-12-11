/**
 * Every mission row on the founder's Work screen read `cli://claude-code`.
 *
 * A URI scheme is how the runtime addresses a tool. It is not a name a person
 * has for a colleague, and the founder never types one — the user hires "Claude".
 * `executorLabel()` already existed and already returns "Claude"; the Work
 * list and the mission detail simply printed the raw field instead, the same
 * way the header printed `organization_running` instead of asking
 * `companyMacState`. The honest helper existing is not the same as the
 * surface calling it.
 *
 * Technical remediation copy is exempt: "Install and advertise <code>…</code>"
 * in DecisionsView is telling the founder what to configure, where the exact
 * identifier is the point.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { executorLabel } from "../src/lib/os-presentation.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEWS = join(root, "src/components/os/views");

describe("no URI scheme on the happy path", () => {
  it("executorLabel turns every shipped executor into a name", () => {
    assert.equal(executorLabel({ executor: "cli://claude-code" }), "Claude");
    assert.equal(executorLabel({ executor: "cli://cursor" }), "Cursor");
    // Unknown input degrades to a dash, never to a raw scheme.
    assert.equal(executorLabel({}), "—");
    assert.doesNotMatch(executorLabel({ executor: "cli://claude-code" }), /cli:\/\//);
  });

  it("the Work list and mission detail render the name, not the field", () => {
    for (const f of ["MissionsView.jsx", "MissionDetailView.jsx"]) {
      const src = readFileSync(join(VIEWS, f), "utf8");
      assert.match(src, /executorLabel/, `${f} must use executorLabel`);
      assert.doesNotMatch(
        src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/^\s*\/\/.*$/gm, ""),
        /\{m\.owner \|\| m\.executor\b/,
        `${f} still prints the raw executor field`,
      );
    }
  });

  it("no view renders a bare cli:// string to the founder", () => {
    const offenders = [];
    for (const f of readdirSync(VIEWS).filter((n) => n.endsWith(".jsx"))) {
      const src = readFileSync(join(VIEWS, f), "utf8")
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      // A literal cli:// inside JSX text (not a comparison, not in <code>).
      for (const m of src.matchAll(/>\s*cli:\/\/[a-z-]+\s*</g)) offenders.push(`${f}: ${m[0].trim()}`);
    }
    assert.deepEqual(offenders, [], `founder-facing URI schemes:\n  ${offenders.join("\n  ")}`);
  });

  it("decision headlines name the tool, never its URI", () => {
    // The producer regenerated the leak the mission rows had already been
    // cleaned of: "Tool not connected — cli://cursor is not on an online
    // worker" was the top line of a decision in the Daily Brief.
    const brief = readFileSync(join(root, "base44/shared/os-brief.js"), "utf8");
    const sa = readFileSync(join(root, "base44/shared/super-agent.js"), "utf8");
    for (const [name, src] of [["os-brief", brief], ["super-agent", sa]]) {
      assert.doesNotMatch(
        src,
        /Tool not connected — \$\{execUri\}/,
        `${name} interpolates a raw URI into a founder-facing headline`,
      );
      assert.match(src, /parseExecutor\(execUri\)\.name/, `${name} must name the tool`);
    }
  });

  it("scheduler words stay out of decision headlines", () => {
    // "lease" is the scheduler's word for it and the founder does not have
    // one. The machine token `stuck_reason: "lease_expired"` is untouched —
    // Super Agent recovery reads that and must never parse the sentence.
    const brief = readFileSync(join(root, "base44/shared/os-brief.js"), "utf8");
    const sa = readFileSync(join(root, "base44/shared/super-agent.js"), "utf8");
    for (const src of [brief, sa]) {
      assert.doesNotMatch(src, /title: "Worker stuck — lease expired mid-flight"/);
      assert.doesNotMatch(src, /\? "Worker stuck — lease expired mid-flight"/);
    }
    assert.match(sa, /stuck_reason: "lease_expired"/, "the machine token must survive");
  });

  it("one fact has one name across every surface", () => {
    // The chat rail called this "Executor" while the card, the list and the
    // office row all called it "Using".
    const ctx = readFileSync(join(root, "src/lib/employee-chat-context.js"), "utf8");
    assert.match(ctx, /label: "Using", value: executor/);
    assert.doesNotMatch(ctx, /label: "Executor"/);
  });

  it("an identifier is not a fact about a person", () => {
    const detail = readFileSync(join(root, "src/components/os/views/EmployeeDetailView.jsx"), "utf8");
    const code = detail.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    assert.doesNotMatch(code, /<dt>Mission id<\/dt>/, "a raw UUID does not belong in the fact list");
    // still reachable where identifiers belong
    assert.match(detail, /mission_id: agent\.mission_id \|\| null/);
  });

  it("empty states explain the company, not the scheduler", () => {
    const detail = readFileSync(join(root, "src/components/os/views/EmployeeDetailView.jsx"), "utf8");
    assert.doesNotMatch(detail, /the executor writes evidence/);
    assert.match(detail, /Nothing has run yet/);
  });
});
