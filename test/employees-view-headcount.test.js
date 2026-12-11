/**
 * Q1 — Employees page-sub counts hired Agent rows, not executor-derived cards.
 *
 * THE-COMPANY.md §38: never fabricate headcount.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const src = read("src/components/os/views/EmployeesView.jsx");
const require = createRequire(join(root, "package.json"));

/* Compile a .jsx file and the relative .jsx files it imports to data: URLs, so
 * the REAL view renders with its real libs. */
const jsxCache = new Map();
async function jsxDataUrl(file) {
  if (jsxCache.has(file)) return jsxCache.get(file);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", { jsx: { runtime: "automatic" } });
  const resolved = new Map();
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) { resolved.set(spec, pathToFileURL(require.resolve(spec)).href); continue; }
    const abs = join(dirname(file), spec);
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  jsxCache.set(file, url);
  return url;
}
const subs = [...src.matchAll(/<p className="page-sub">([\s\S]*?)<\/p>/g)].map((m) => m[1]);

// The fix's own doc comment quotes the defect verbatim ("This span used to
// read `onChatEmployee ? \"Open chat\" : …`"), so a live-code check must not
// read inside comments — a doc comment describing the bug is not the bug.
function stripBlockComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""));
}

describe("EmployeesView headcount honesty", () => {
  it("imports hiredEmployees from honest-display", () => {
    assert.match(src, /hiredEmployees/);
    assert.match(src, /from\s+["']\.\.\/\.\.\/\.\.\/lib\/honest-display\.js["']/);
  });

  it("empty state is unchanged", () => {
    // Indexed positionally until a THIRD state was added: an agents read that
    // failed is not an empty company, and it now has its own copy. Selecting
    // by content instead of position keeps this asserting what it means.
    assert.equal(subs.length, 3);
    const empty = subs.find((t) => /No employees yet/.test(t));
    assert.ok(empty, "the empty state must still exist");
    assert.match(empty, /No employees yet\. Hire someone to give the company a person who owns work\./);
  });

  it("an unread roster is not reported as an empty one", () => {
    // The worst version of the absent-vs-empty defect: telling a staffed
    // founder the user has nobody, and offering Hire as the cure, on evidence the
    // product never gathered.
    assert.match(src, /if \(!Array\.isArray\(team\)\)/);
    const unread = subs.find((t) => /could not be read/.test(t));
    assert.ok(unread, "an unread roster needs copy of its own");
    assert.doesNotMatch(unread, /No employees yet|Hire someone/);
  });

  it("subtitle uses hiredEmployees, not emps.length", () => {
    const populated = subs.find((t) => /hired\.length/.test(t));
    assert.ok(populated, "populated page-sub");
    assert.doesNotMatch(populated, /emps\.length/);
    assert.match(populated, /hired\.length/);
    assert.match(populated, /employees/);
    assert.doesNotMatch(populated, /\bpeople\b/);
    assert.match(src, /hiredEmployees\(emps\)/);
  });

  /* Audit F127: the source checks above pass for
   * `const hired = hiredEmployees(emps) && emps;` — the call is still in the
   * text while every executor card is counted and listed. This asks React. */
  it("rendered: executor-derived cards are neither counted nor listed as employees", async () => {
    const { createElement } = require("react");
    const { renderToStaticMarkup } = require("react-dom/server");
    const View = (await import(await jsxDataUrl(join(root, "src/components/os/views/EmployeesView.jsx")))).default;
    const team = [
      { hired: true, agent_id: "ag-1", name: "Sarah", department_id: "engineering" },
      { hired: false, agent_id: null, name: "Claude Code (executor)", department_id: "engineering" },
      { hired: false, name: "Cursor (executor)", department_id: "engineering" },
    ];
    const html = renderToStaticMarkup(createElement(View, {
      team, dataLimits: null, onOpenEmployee() {}, onChatEmployee() {}, onHire() {},
    }));
    assert.ok(html.includes("Sarah"), `HARNESS: the hired row did not render: ${html}`);
    assert.doesNotMatch(html, /\b3 employees\b/, "executor ghosts were counted as hired people");
    assert.doesNotMatch(html, /Claude Code \(executor\)|Cursor \(executor\)/, "a ghost card was listed as a person");
    assert.match(html, /\b1 employee\b/);
  });

  it("working count is among hired only", () => {
    assert.match(src, /hired\.filter\(\(e\) => \["working", "reviewing"\]\.includes\(employeeState\(e\)\)\)/);
    assert.doesNotMatch(src, /emps\.filter\(\(e\) => \["working", "reviewing"\]/);
  });

  it("lists hired cards only — executor ghosts are not employees", () => {
    assert.match(src, /if \(!hired\.length\)/);
    assert.match(src, /\[\.\.\.hired\]\.sort/);
    assert.doesNotMatch(src, /\[\.\.\.emps\]\.sort/);
  });

  /**
   * Q2 — a person's state is rendered, not thrown away for a decorative label.
   *
   * The status slot used to read `onChatEmployee ? "Open chat" : missionHonestyLine(e)`.
   * `OS.runtime.jsx` always passes `onChatEmployee`, so on the shipped People
   * page EVERY row's status slot said "Open chat" and NOT ONE employee's state
   * was rendered anywhere — while the sort immediately above
   * (`EmployeesView.jsx:98-104`) has always ordered this same list BY
   * `employeeState`. The page was arranged by a fact it then refused to show:
   * working, blocked and offline people sat in a deliberate order with
   * nothing on the row to read that order by. `data-employee-state` and
   * `missionHonestyLine` bring the state back; the door is not lost — the
   * whole row is still the button, and " →" still marks it as one when chat
   * is wired.
   */
  it("a status slot never collapses to a decorative 'Open chat' — the row shows the state it was sorted by", () => {
    const code = stripBlockComments(src);
    assert.doesNotMatch(
      code,
      /onChatEmployee \? "Open chat"/,
      "the status slot is back to hiding employeeState behind a chat affordance",
    );
    const listBlock = code.slice(code.indexOf("people-list"));
    assert.match(listBlock, /missionHonestyLine\(e\)/);
    assert.match(listBlock, /data-employee-state=\{st\}/);
  });
});
