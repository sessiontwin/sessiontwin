/**
 * A REFUSED CREATE IS NOT A RECORDED OBJECTIVE.
 *
 * `FounderChatCore.jsx` rendered `createObjective`'s result unconditionally, so
 * a 400, a 402 or a 403 all printed
 *
 *     Objective recorded · <their own words>
 *
 * — the company plainly agreeing to something it had just declined, in their own
 * sentence, with a citation. And `res.chain?.length || 0` printed
 * "Chain · 0 steps" for a chain that was never reported, which is a measurement
 * where there was none.
 *
 * This is the same swallowed refusal closed on the OS rail the same day. It was
 * nearly missed because an earlier pass called this file an orphan: it is
 * reached through `FounderChatBubble`, which BOTH `Dashboard.jsx` and
 * `Runtime.jsx` import. The reachability is asserted below rather than assumed,
 * because that is the mistake that almost left the defect in place.
 *
 * Source assertions, in this repository's convention for these large page-level
 * components, over a COMMENT-STRIPPED copy — the comments beside each fix quote
 * the defect verbatim, and an assertion that reads prose as code would force the
 * next reader to delete the explanation to keep the suite green.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const code = (rel) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the founder chat does not agree to what the plane refused", () => {
  test("CONTROL — this surface is reachable, which is why it is fixed and not deleted", () => {
    /* An earlier pass called it an orphan and was wrong. If that ever becomes
     * true, this test should be deleted WITH the file — not left asserting
     * against something nothing renders. */
    assert.ok(existsSync(join(ROOT, "src/components/FounderChatCore.jsx")));
    assert.match(read("src/components/FounderChatBubble.jsx"), /FounderChatCore/);
    for (const page of ["src/pages/Dashboard.jsx", "src/pages/Runtime.jsx"]) {
      assert.match(read(page), /FounderChatBubble/, `${page} no longer reaches this component`);
    }
  });

  test("a refused create throws into the error path instead of printing agreement", () => {
    const src = code("src/components/FounderChatCore.jsx");
    const at = src.indexOf("createObjective(client");
    assert.ok(at > 0, "harness failure — the create call moved");
    const window = src.slice(at, src.indexOf("Objective recorded", at));
    assert.match(window, /res\?\.error/,
      "createObjective's result is rendered without asking whether it was refused");
    assert.match(window, /throw new Error/,
      "the refusal is noticed and not raised, so it still reaches the same render");
  });

  test("and it carries the remedy the plane already wrote for them", () => {
    const src = code("src/components/FounderChatCore.jsx");
    assert.match(src, /blocked\?\.do/,
      "the plane sends a remedy with its refusal and this surface discards it");
  });

  test("an unreported chain says so; it does not report zero", () => {
    const src = code("src/components/FounderChatCore.jsx");
    assert.doesNotMatch(src, /chain\?\.length\s*\|\|\s*0/,
      "a chain that was never reported is printed as a measured zero");
    assert.match(src, /Array\.isArray\(res\?\.chain\)/,
      "the shape is not checked, so a malformed answer decides the number");
    assert.match(src, /steps not reported/,
      "there is no sentence for the case where no chain came back");
  });

  test("a chain of genuinely zero steps still says zero — the fix did not flatten a measurement", () => {
    /* The mutation that matters in the other direction: answering UNKNOWN to
     * everything, including to a number the runtime really had, would pass every
     * assertion above. */
    const src = code("src/components/FounderChatCore.jsx");
    assert.match(src, /\$\{steps\}\s*step/,
      "the measured count is no longer rendered at all — Unknown for everything is not honesty");
  });
});

/**
 * A NUMBER TYPED INTO A TEMPLATE IS NOT A MEASUREMENT.
 *
 * `EmployeeOffice.jsx` is unreachable — no importer anywhere in `src/` — and
 * carried four invented values anyway: `agent.missions_total || 1` (which shows
 * an employee with NO mission count as having one, because `0 || 1` is 1 and so
 * is `undefined || 1`), two `?? 0` rendered as stat values, and a literal `0`
 * typed into the markup for a people count the card does not hold.
 *
 * It is fixed rather than deleted, and that is a judgement worth stating: four
 * suites read this file for OTHER properties — vendor advertising, one-home UX,
 * hub trust, the D5.5 archive list — so removing it means reshaping four
 * graders, while making it honest costs four lines. A file carrying a hardcoded
 * `0` is also a template the next component copies. Deletion stays available
 * and needs those four suites changed in the same commit.
 */
describe("an unreachable surface is still not allowed to invent a number", () => {
  const OFFICE = "src/components/os/EmployeeOffice.jsx";

  test("CONTROL — it really is unreachable, so this is hygiene and not a live defect", () => {
    const importers = ["src/pages", "src/components", "src/lib"]
      .flatMap((d) => {
        const out = [];
        const walk = (p) => {
          for (const e of readdirSync(join(ROOT, p), { withFileTypes: true })) {
            const rel = `${p}/${e.name}`;
            if (e.isDirectory()) walk(rel);
            else if (/\.(jsx?|tsx?)$/.test(e.name) && rel !== `/${OFFICE}`.slice(1)) {
              if (/from\s+["'][^"']*EmployeeOffice(\.jsx)?["']/.test(read(rel))) out.push(rel);
            }
          }
        };
        walk(d);
        return out;
      });
    assert.deepEqual(importers, [],
      `EmployeeOffice.jsx is imported by ${importers.join(", ")} — it is reachable, and these defects are live`);
  });

  test("no invented value survives in it", () => {
    const src = code(OFFICE);
    assert.doesNotMatch(src, /missions_total\s*\|\|\s*1/, "an absent mission count renders as one mission");
    assert.doesNotMatch(src, /missions_(active|total)\s*\?\?\s*0/, "an absent count renders as a measured zero");
    assert.doesNotMatch(src, /spine-count">\s*0\s*</, "a zero typed into the markup renders whatever the company holds");
  });

  test("and it still renders a count it really has — Unknown for everything is not honesty", () => {
    const src = code(OFFICE);
    assert.match(src, /Number\.isFinite\(agent\.missions_total\)\s*\?\s*agent\.missions_total/,
      "the measured count is no longer rendered at all");
    assert.match(src, /UNKNOWN/, "there is no Unknown branch, so an absent count still becomes something");
  });
});
