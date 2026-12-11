/**
 * "1 employees" is what the People page printed the day after onboarding — the
 * single most common populated state there is, because `hired.length >= 1` is
 * the only way to reach this branch at all.
 *
 * The fix was one expression. This file is the barrier it did not have: an
 * independent grade measured that reverting EmployeesView.jsx to the plural
 * passed 3077/3077 with product-check exit 0. Nothing objected. A fix without a
 * guard is a fix with a shelf life.
 *
 * IT RENDERS, AND THAT IS THE POINT. Two guards already stand on this sentence
 * and a third grep would have to fight them:
 *   · `test/employees-view-headcount.test.js:49` requires the SOURCE to contain
 *     /employees/, so a guard demanding the singular in source contradicts it.
 *   · `test/no-fabricated-metrics.test.js` [invented-headcount] refuses a digit
 *     beside a headcount noun in source, which is why the component keeps the
 *     count and the noun in separate expressions.
 * Both are right. The property they cannot see is what a founder actually reads,
 * so this asks React, not the file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/** The sentence lives inside a component with imports this test has no business
 *  standing up. Lift the one <p> and render that. */
const SOURCE = readFileSync(join(ROOT, "src/components/os/views/EmployeesView.jsx"), "utf8");
const SUB = SOURCE.match(/<p className="page-sub">\s*\n\s*Super Agents and Chat[\s\S]*?<\/p>/);

async function renderSub(hiredLength, working = 0) {
  const { transformWithOxc } = await import("vite");
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const jsx = `export default function Sub({ hired, working }) { return (${SUB[0]}); }`;
  const out = await transformWithOxc(jsx, "sub.jsx", { jsx: { runtime: "automatic" } });
  const mod = await import(
    "data:text/javascript;base64," + Buffer.from(out.code.replace(/from "react\/jsx-runtime"/g, `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`)).toString("base64")
  );
  void React;
  return renderToStaticMarkup(mod.default({ hired: { length: hiredLength }, working }));
}

test("the sentence a founder reads is extractable at all", () => {
  assert.ok(SUB, "the populated page-sub was not found — this guard is measuring nothing");
});

test("one employee reads 'employee', which is the state right after onboarding", async () => {
  const html = await renderSub(1);
  assert.match(html, /\b1 employee\b/, `rendered: ${html}`);
  assert.doesNotMatch(html, /\b1 employees\b/, `the plural returned: ${html}`);
});

test("two and more keep the plural, so the fix did not trade one error for another", async () => {
  for (const n of [2, 3, 11]) {
    const html = await renderSub(n);
    assert.match(html, new RegExp(`\\b${n} employees\\b`), `n=${n} rendered: ${html}`);
  }
});

test("the count is never written in — it is always hired.length", async () => {
  const html = await renderSub(7, 2);
  assert.match(html, /\b7 employees\b/);
  assert.match(html, /\b2 currently working\b/);
});
