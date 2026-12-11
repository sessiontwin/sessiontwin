/**
 * "1" BESIDE MISSION PROGRESS, FOR AN EMPLOYEE WITH NO MISSIONS.
 *
 * `EmployeeOffice.jsx` rendered the badge as `agent.missions_total || 1`, so an
 * employee with zero missions and an employee with one were the same number on
 * the founder's screen. The two cells under it used `?? 0`, which says absent
 * and zero are the same fact — and they are not: `missions_active` and
 * `missions_total` are produced by `base44/shared/hire-agent.js` and by nothing
 * in `supabase/functions/_shared`, so on the live plane they simply are not
 * there. Every employee card read "0 Active / 0 Total", which a founder reads
 * as a measured idleness rather than as a plane that does not answer.
 *
 * §38 No Fiction, twice: a number that was not measured, and a number that was
 * measured as absent reported as zero.
 *
 * THIS GRADES THE RENDERED CARD, not the source of the component. A test that
 * asserted `EmployeeOffice.jsx` no longer contains `|| 1` would pass the moment
 * someone wrote `|| 1` a different way, and would say nothing about what the
 * founder sees. The JSX fragment is lifted and rendered, the way
 * `the-headcount-agrees-with-its-noun.test.js` does it, so the assertions are
 * about markup.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

const SOURCE = readFileSync(join(ROOT, "src/components/os/EmployeeOffice.jsx"), "utf8");
/** The one <details> block the founder reads mission counts from. */
const BLOCK = SOURCE.match(/<details className="spine-section">[\s\S]*?Mission progress[\s\S]*?<\/details>/);

async function renderCard(agent) {
  const { transformWithOxc } = await import("vite");
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const jsx =
    `import { measuredPercent, measuredCount, UNKNOWN } from "${pathToFileURL(join(ROOT, "src/lib/honest-display.js")).href}";\n` +
    `export default function Card({ agent }) { return (${BLOCK[0]}); }`;
  const out = await transformWithOxc(jsx, "card.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  void React;
  return renderToStaticMarkup(mod.default({ agent }));
}

/**
 * The value in the cell with this label, read out of the rendered markup.
 *
 * The block also carries a Confidence cell, which is legitimately "Not
 * measured" for an agent that has no confidence — my first version of this file
 * asserted `doesNotMatch(/Not measured/)` over the whole block and went red
 * against correct code. Asserting per cell is what makes each row a statement
 * about the thing it names.
 */
function cell(html, label) {
  const m = html.match(
    new RegExp(`<div class="stat-val">([^<]*)</div><div class="stat-label">${label}</div>`),
  );
  assert.ok(m, `no "${label}" cell in the rendered block:\n${html}`);
  return m[1];
}

/** The number beside "Mission progress" in the summary. */
function badge(html) {
  const m = html.match(/<span class="spine-count">([^<]*)<\/span>/);
  assert.ok(m, `no mission-progress badge in the rendered block:\n${html}`);
  return m[1];
}

describe("an employee card reports the missions it was told about", () => {
  test("the block a founder reads is extractable at all", () => {
    assert.ok(BLOCK, "the mission-progress block was not found — this guard would be measuring nothing");
  });

  test("THE DEFECT — a plane that does not answer must not render as zero, or as one", async () => {
    /* THE INPUT: exactly what the Supabase plane returns today — an agent with
     * no mission fields on it at all. */
    const html = await renderCard({ id: "a1", mission: "ship the thing" });

    /* THE WORD. This branch first rendered "Not measured" through
     * `measuredCount`; main fixed the same card independently the same day
     * (703c706, test/a-refused-create-is-not-a-recorded-objective.test.js) and
     * renders `UNKNOWN`, which its own grader pins by source. The merge keeps
     * main's word, so the absence is asserted as `ABSENT` below. What this row
     * exists for is unchanged: the absent count is not a number — neither the
     * invented 1 nor a measured-looking 0. Which of the two §38 words is the
     * true one here is an open question for the founder, not for a merge. */
    const ABSENT = "Unknown";
    assert.notEqual(badge(html), "1", `an employee with no missions was given one:\n${html}`);
    assert.notEqual(badge(html), "0", `an employee with no mission count was shown a measured zero:\n${html}`);
    assert.equal(badge(html), ABSENT, `the badge must say which it is:\n${html}`);
    assert.equal(cell(html, "Active"), ABSENT, `an unanswered count rendered as a measured zero:\n${html}`);
    assert.equal(cell(html, "Total"), ABSENT, `an unanswered count rendered as a measured zero:\n${html}`);
  });

  test("a real zero still reads as zero — absent and none are different facts", async () => {
    const html = await renderCard({ id: "a2", missions_active: 0, missions_total: 0 });

    assert.equal(cell(html, "Active"), "0", `a measured zero must be shown, not hidden:\n${html}`);
    assert.equal(cell(html, "Total"), "0");
    assert.equal(badge(html), "0", `and the badge is the same fact — it used to read 1 here:\n${html}`);
    /* Confidence is deliberately NOT asserted: this agent has none, so "Not
     * measured" there is the honest answer and has nothing to do with counts. */
  });

  test("and real counts are passed through unchanged", async () => {
    const html = await renderCard({ id: "a3", missions_active: 2, missions_total: 7 });

    assert.equal(cell(html, "Active"), "2");
    assert.equal(cell(html, "Total"), "7");
    assert.equal(badge(html), "7");
  });
});
