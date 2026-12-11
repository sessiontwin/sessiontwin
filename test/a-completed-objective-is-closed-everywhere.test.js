/**
 * A COMPLETED OBJECTIVE IS CLOSED EVERYWHERE (debt S2, the rest of audit F121).
 *
 * The Supabase plane closes an objective as `completed`
 * (workspace/index.ts TERMINAL_OBJECTIVE_STATUSES). F121 added
 * OBJECTIVE_TERMINAL_STATUSES to src/lib/objective-presentation.js and wired
 * two views to it, but left four more private copies that knew only the
 * base44 words ["achieved", "cancelled", "failed"]:
 *
 *   - src/lib/super-agent-presentation.js read base44/shared/super-agent.js
 *     OBJECTIVE_TERMINAL, so a Super Agent card counted a completed objective
 *     as open;
 *   - src/lib/founder-next.js never raised the `direction:none` chip while the
 *     only objectives were completed;
 *   - src/pages/OS.runtime.jsx (twice) routed a fresh hire to Chat instead of
 *     to Objectives on the same wrong count;
 *   - src/lib/living-loop.js kept a fifth, two-word spelling (not cancelled and
 *     not achieved) that also counted `failed` as open.
 *
 * One predicate now decides it: isTerminalObjective(). The last test is the
 * lint that keeps it that way — no objective-status word list may be spelled
 * inline anywhere in src/ outside objective-presentation.js.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(jsx?|mjs|tsx?)$/.test(name)) out.push(full);
  }
  return out;
}

describe("a completed objective is closed on every SPA surface", () => {
  it("isTerminalObjective closes exactly the plane's four words", async () => {
    const { isTerminalObjective, OBJECTIVE_TERMINAL_STATUSES } = await import("../src/lib/objective-presentation.js");
    assert.equal(typeof isTerminalObjective, "function", "objective-presentation exports no isTerminalObjective");
    for (const status of OBJECTIVE_TERMINAL_STATUSES) {
      assert.equal(isTerminalObjective({ status }), true, `"${status}" is terminal`);
    }
    for (const status of ["open", "planning", "executing", "blocked", "", undefined]) {
      assert.equal(isTerminalObjective({ status }), false, `"${status}" is not terminal`);
    }
    assert.equal(isTerminalObjective(null), false);
  });

  it("a Super Agent whose only objective is completed has none open", async () => {
    const { buildSuperAgents } = await import("../src/lib/super-agent-presentation.js");
    const cards = buildSuperAgents({
      objectives: [{ id: "o1", status: "completed", owner_super_agent: "superagent://engineering" }],
      judgment: null,
      team: [],
    });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].open, 0, "a completed objective was counted as open on the Super Agent card");
  });

  it("the founder is asked for an objective when every objective is completed", async () => {
    const { buildFounderNextSuggestions } = await import("../src/lib/founder-next.js");
    const chips = buildFounderNextSuggestions({ objectives: [{ id: "o1", status: "completed" }] });
    assert.ok(
      chips.some((c) => c.id === "direction:none"),
      `no direction:none chip over completed-only objectives: ${chips.map((c) => c.id).join(",")}`,
    );
  });

  it("the living loop does not count a completed or failed objective as open", async () => {
    const { snapshotHasOpenObjective } = await import("../src/lib/living-loop.js");
    for (const status of ["completed", "failed", "achieved", "cancelled"]) {
      assert.equal(
        snapshotHasOpenObjective({ objectives: [{ id: "o1", status }] }),
        false,
        `a "${status}" objective counted as open`,
      );
    }
    assert.equal(snapshotHasOpenObjective({ objectives: [{ id: "o1", status: "open" }] }), true);
  });

  it("no file in src/ spells an objective-status word list inline", () => {
    const home = join(ROOT, "src/lib/objective-presentation.js");
    const offenders = [];
    for (const file of sourceFiles(join(ROOT, "src"))) {
      if (file === home) continue;
      const code = blankComments(readFileSync(file, "utf8"));
      const rel = relative(ROOT, file);
      // "achieved" is objective vocabulary only (missions never reach it), so
      // any quoted occurrence in code is a private terminal list or compare.
      if (/["'`]achieved["'`]/.test(code)) offenders.push(`${rel}: quotes "achieved"`);
      // The base44 three-word list has no "completed"; the SPA must not read it.
      if (/\bOBJECTIVE_TERMINAL\b(?!_)/.test(code)) offenders.push(`${rel}: reads base44 OBJECTIVE_TERMINAL`);
    }
    assert.deepEqual(offenders, [], "use isTerminalObjective / OBJECTIVE_TERMINAL_STATUSES from objective-presentation.js");
  });
});
