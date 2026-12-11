/**
 * `--employee <agent_id>` has to survive `bin/morning.js`'s own argv parsing
 * before `lib/run.js` ever sees it.
 *
 * `positionalGoal()`'s header names the exact defect class this guards: a
 * value-taking flag left out of `VALUE_FLAGS` does not error — its value
 * silently becomes goal text (`morning run "fix it" --executor cli://claude-code`
 * produced the goal `"fix it cli://claude-code"` before `--executor` was
 * added to that list). `--employee` is the newest value-taking flag and has
 * to be in that list, or `morning run "fix it" --employee ag_123` would send
 * the goal `"fix it ag_123"` to `runMission` and never bind an employee.
 *
 * `bin/morning.js` is a script, not a module — it runs `main()` at import
 * time and exits the process — so this file cannot import its parser and
 * drive it directly (`grep -n "^export" bin/morning.js` is empty). Per this
 * lane's own brief: "assert the flag list contains it and that run forwards
 * it", which is what the three checks below do, each against the exact
 * source text `morning.js` (not a copy of it re-typed in this file, so the
 * assertion cannot drift from the file it is checking).
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CLI = readFileSync(new URL("../bin/morning.js", import.meta.url), "utf8");

describe("--employee survives bin/morning.js's own argv parser", () => {
  test("VALUE_FLAGS lists --employee — the list positionalGoal() uses to skip a flag's value", () => {
    const listMatch = CLI.match(/const VALUE_FLAGS = \[([\s\S]*?)\];/);
    assert.ok(listMatch, "VALUE_FLAGS array not found in bin/morning.js");
    const flags = listMatch[1].match(/"--[a-z-]+"/g) || [];
    assert.ok(flags.includes('"--employee"'),
      "a --employee value would leak into the reconstructed goal text, exactly the "
      + "defect VALUE_FLAGS exists to prevent — see this array's own header comment");
  });

  test("the run command reads --employee via flag(), not argv.includes()", () => {
    // flag("employee") returns null when absent — the same default runMission's
    // own `agentId = null` uses, so an unset flag stays a no-op all the way down.
    assert.match(CLI, /const employee = flag\("employee"\);/,
      "morning run must read --employee's VALUE via flag(), not just detect its presence");
  });

  test("morning run forwards the flag's value into runMission's agentId", () => {
    assert.match(CLI, /runMission\(\{[^}]*agentId:\s*employee[^}]*\}\)/,
      "the flag was parsed but never reaches runMission — a value flag that stops "
      + "at the parser is the same silent-drop defect VALUE_FLAGS was built to end");
  });

  test("the help text documents --employee under morning run", () => {
    const runStart = CLI.indexOf('morning run "<goal>"');
    const runSection = CLI.slice(runStart, CLI.indexOf("morning fleet", runStart));
    assert.match(runSection, /--employee <agent_id>/,
      "a flag with no help line is a flag nobody but the source can discover");
  });
});
