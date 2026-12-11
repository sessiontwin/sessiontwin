/**
 * THE LAST THING SETUP ASKS FOR COULD NOT BE COMPLETED. TWICE OVER.
 *
 * "Record objective → Company OS" is the final step of onboarding and the one
 * real thing a founder can do before the user has connected a Mac. Two independent
 * defects met on it.
 *
 * ONE — the validation bricked the button. `recordFirstObjective` set
 * `objectiveBusy` true, then checked the target INSIDE the try and returned
 * early. Only the catch cleared the flag, so that path left it stuck at true —
 * and the button is `disabled={objectiveBusy || …}` with the label
 * `{objectiveBusy ? "Recording…" : …}`, and the handler's own first line is
 * `if (… || objectiveBusy) return;`. The user reads "When is this done? Add a
 * target.", types the target, and the button is now greyed out saying
 * "Recording…" while nothing is recording and the handler refuses to run. Only a
 * page reload recovers — at the exact moment the user is deciding whether this
 * product does anything.
 *
 * TWO — and if the user got past it, the destination bounced them back. It navigated
 * to `/os?view=objectives`, and `/os` redirects to setup whenever
 * `workspace.cli_linked` is false, unless the URL carries `shadow`. A founder
 * without a machine is the only kind a stranger can be, so the one real thing
 * the user could do produced no visible result: the objective row WAS written
 * (`create_objective` needs no CLI link), the screen that would show it was
 * unreachable, and the user landed back on the form the user had just submitted, empty.
 * The user reasonably concludes it failed and submits again, creating duplicates.
 *
 * The escape hatch already existed two elements below the form — the "Enter
 * shadow mode" button navigates to `/os?shadow=1` and gets through. Only the
 * paths that land AFTER recording an objective were missing it, so that is what
 * `firstObjectivePath` carries, and it is now the only place that decides.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { FIRST_OBJECTIVE_PATH, firstObjectivePath } from "../src/lib/founder-home.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const SETUP = read("src/pages/OnboardingSetup.jsx");
const RUNTIME = read("src/pages/OS.runtime.jsx");

/** Code with the prose removed. Five separate assertions across this session
 * matched an explanatory comment instead of the thing it explained — including
 * comments that quote the very expression the fix removed. It is a class, so it
 * gets a helper. */
const codeOf = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The handler, bounded by its own braces rather than by a character count. */
function recordFn() {
  const at = SETUP.indexOf("async function recordFirstObjective");
  assert.ok(at > 0, "HARNESS: recordFirstObjective was not found");
  const end = SETUP.indexOf("\n  }\n", at);
  assert.ok(end > at, "HARNESS: could not bound recordFirstObjective");
  return codeOf(SETUP.slice(at, end));
}

describe("PREMISE — /os sends a machineless founder back to setup", () => {
  it("the boot guard redirects unless the URL says shadow", () => {
    assert.match(RUNTIME, /if \(searchParams\.get\("shadow"\)\) return;/);
    assert.match(RUNTIME, /!connectionHealth\.workspace\.cli_linked[\s\S]{0,120}navigate\(SETUP_PATH/);
  });

  it("and the plain first-objective path carries no shadow", () => {
    assert.equal(FIRST_OBJECTIVE_PATH, "/os?view=objectives");
    assert.doesNotMatch(FIRST_OBJECTIVE_PATH, /shadow/);
  });
});

describe("THE DEFECT (one) — the button could be bricked by its own validation", () => {
  it("the target check happens before the busy flag is raised", () => {
    const fn = recordFn();
    const check = fn.indexOf("firstTarget.trim()");
    const busy = fn.indexOf("setObjectiveBusy(true)");
    assert.ok(check > 0 && busy > 0, "HARNESS: could not locate the check or the flag");
    assert.ok(
      check < busy,
      "validation is not work — raising the busy flag before it is what stranded the button",
    );
  });

  it("and no path can leave the flag raised, because clearing it is in a finally", () => {
    const fn = recordFn();
    assert.match(fn, /\} finally \{\s*setObjectiveBusy\(false\);/);
    // The catch must no longer be the only place that clears it.
    const catchBlock = fn.slice(fn.indexOf("} catch"));
    assert.doesNotMatch(catchBlock.slice(0, catchBlock.indexOf("finally")), /setObjectiveBusy\(false\)/);
  });

  it("the button is still disabled while a real submit is in flight", () => {
    // The flag is not removed — it is the honest "work is happening" signal.
    const code = codeOf(SETUP);
    assert.match(code, /disabled=\{objectiveBusy \|\| !firstObjective\.trim\(\)\}/);
    assert.match(code, /objectiveBusy \? "Recording…"/);
  });

  it("and a re-entrant submit is still refused", () => {
    assert.match(recordFn(), /if \(!client \|\| !workspaceId \|\| objectiveBusy\) return;/);
  });
});

describe("THE DEFECT (two) — the destination bounced them back", () => {
  it("firstObjectivePath carries the shadow flag when there is no machine", () => {
    assert.equal(firstObjectivePath({ shadow: true }), "/os?view=objectives&shadow=1");
    assert.match(firstObjectivePath({ shadow: true }), /shadow=1/);
  });

  it("and does not when there is one", () => {
    assert.equal(firstObjectivePath({ shadow: false }), FIRST_OBJECTIVE_PATH);
    assert.equal(firstObjectivePath(), FIRST_OBJECTIVE_PATH);
    assert.equal(firstObjectivePath({}), FIRST_OBJECTIVE_PATH);
  });

  it("it appends rather than replaces — the view is still objectives", () => {
    const p = firstObjectivePath({ shadow: true });
    assert.match(p, /view=objectives/);
    assert.match(p, /\?[^?]*&/, "a second '?' would make the view param unreadable");
  });

  it("every path that lands after recording an objective goes through it", () => {
    const fn = recordFn();
    const navs = [...fn.matchAll(/navigate\(([^)]*)\)/g)].map((m) => m[1]);
    assert.ok(navs.length >= 2, `expected the handler to navigate, found ${navs.length}`);
    for (const n of navs) {
      assert.match(n, /firstObjectivePath\(\{ shadow: !canForm \}/, `a raw path is back: ${n}`);
    }
  });

  it("the shadow-mode footer button keeps its own destination", () => {
    // Its two labels name two different places, and "Enter shadow mode" has
    // always meant the OS home rather than the objectives view. Only the
    // after-recording paths needed the flag.
    assert.match(codeOf(SETUP), /navigate\(canForm \? FIRST_OBJECTIVE_PATH : "\/os\?shadow=1"\)/);
  });
});
