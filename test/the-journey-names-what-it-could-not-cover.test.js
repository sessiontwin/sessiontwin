/**
 * `e2e:os-browser` died at the hire step for its whole life on this machine —
 * first because its browser was never installed, then on a thirty-second
 * timeout against a modal. Eight checks after that point had never run.
 *
 * It runs end to end now. The reason it can pass is NOT that hiring was made
 * to work for a service token — `hire_agent` is owner-only and that boundary
 * is intact. It passes because a correct refusal is now recognised as a
 * correct refusal, asserted to be VISIBLE, and the owner path it cannot reach
 * is reported as not covered.
 *
 * That distinction is the whole value, and it is one edit away from being
 * lost: delete the `uncovered` reporting and a partial run prints ALL PASSED.
 * This is what stops that.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const journey = readFileSync(join(root, "bin/os-browser-journey.mjs"), "utf8");

describe("the journey names what it could not cover", () => {
  it("a gap is printed, not swallowed", () => {
    assert.match(journey, /NOT COVERED by this run/);
    assert.match(journey, /for \(const u of uncovered\)/);
  });

  it("ALL PASSED is unreachable while anything is uncovered", () => {
    assert.match(journey, /uncovered\.length\s*\?\s*"PASSED WITH GAPS"\s*:\s*"ALL PASSED"/s);
  });

  it("a silent hire failure is still a hard failure", () => {
    // The refusal passing is conditional on it being visible. A panel that
    // stays open saying nothing must still throw — that was the real defect.
    assert.match(journey, /panel stayed open and said nothing/);
    assert.match(journey, /hire neither completed nor explained itself/);
  });

  it("the owner path is covered without minting a credential", () => {
    // The obvious way to cover a completed hire is a CLI token. That is a
    // trap: `workspaces.cli_token_hash` is ONE column, so a second mint does
    // not add a credential — it silently revokes the paired Mac. Covering a
    // test by logging out the machine that runs the founder's work is not a
    // trade worth making. The demo plane implements hire_agent locally.
    assert.match(journey, /\?demo=1/);
    assert.match(journey, /ck\("owner-path hire completes"/);
    assert.match(journey, /ck\("the hire appears on People"/);
    // Comments stripped: the block explaining why NOT to mint names the very
    // thing being forbidden, and prose about a trap is not the trap.
    const code = journey
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /create_cli_token|MORNING_CLI_TOKEN/,
      "this journey must not depend on minting a workspace credential");
  });

  it("the refusal is only accepted when the panel actually explains it", () => {
    assert.match(journey, /if \(!why\) \{/);
    assert.match(journey, /ck\("a refused hire explains itself in the panel", true, why\)/);
  });
});
