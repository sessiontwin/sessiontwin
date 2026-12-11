/**
 * THE DEPARTMENT GRADER REFUSES, IN MORNING, WHAT IT REFUSES IN SESSIONTWIN.
 *
 * THE DEFECT (verifier, 2026-10-21). `lib/department/` is a byte-for-byte copy
 * of sessiontwin's travelling grader. Nine of its substance rules could be
 * deleted from morning's copy with every morning test green — format/JSON,
 * format/UTF-8, format/CSV field count, the line-exists check for a citation
 * with no number on its line, the 12-line range cap, the self-citation
 * refusal, numbers inside a fence, own-work, and the negation filter in
 * sent-by-a-human. They were guarded only by sessiontwin's suite, through a
 * byte-identity check that runs in another repository. A grader morning RUNS
 * is guarded here, where it runs (CLAUDE.md rule 6).
 *
 * THE DISTINGUISHING OBSERVABLE. For each rule: the clean control's named
 * check is `ok: true`; the same document with ONE planted violation is graded
 * `ok: false` and the named check is among the failing ones. If the named
 * check is absent from the result, or the control already fails it, the
 * planted case means nothing and the test says HARNESS.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { gradeDepartmentDeliverable, MAX_CITED_LINES } from "../lib/department/department-grade.js";
import { renderCompliantSample } from "../lib/department/department-standard.js";

const dirs = [];
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const PRICING = "# Pricing\n\nEvery plan starts with a 14-day free trial.\n\n| Plan | Price |\n|---|---|\n| Solo | $12 / month |\n| Agency | $99 / month |\n";
/* Twenty rows, one value each, so a range can be longer than the cap and still hold the number. */
const LONG = ["month,mrr_usd", ...Array.from({ length: 19 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")},${30001 + i * 7}`)].join("\n") + "\n";
/* Two adjacent fields, 20 and 197, that a reading of the whole line would fuse into 20,197. */
const METRICS = "month,mrr_usd,active_customers,new_customers,churned_customers,cac_usd\n2026-09,28395,1017,78,20,197\n";

/** A customer checkout holding the deliverable (string or raw bytes) at `path`. */
function customer(path, body) {
  const repo = mkdtempSync(join(tmpdir(), "dept-substance-"));
  dirs.push(repo);
  const files = { "package.json": "{\"name\":\"tallymoth\",\"scripts\":{\"test\":\"node --test\"}}\n", "pricing.md": PRICING, "data/long.csv": LONG, "data/metrics.csv": METRICS, [path]: body };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), content);
  }
  return repo;
}

function grade(department, path, body) {
  const repo = customer(path, body); // the fixture is the base: its sources are itself
  const g = gradeDepartmentDeliverable({ department, path, root: repo, sources: repo });
  assert.equal(g.refused, undefined, `HARNESS: the grader refused the arguments: ${g.refused}`);
  assert.ok(Array.isArray(g.checks) && g.checks.length > 1, `HARNESS: the grader ran no checks: ${JSON.stringify(g)}`);
  return g;
}

const check = (g, id) => g.checks.find((c) => c.id === id);

/** Control passes `id`; the planted document fails overall AND by `id`. */
function controlThenPlanted({ department = "finance", path, control, planted, id }) {
  const c = check(grade(department, path, control), id);
  assert.ok(c, `HARNESS: the grader reported no "${id}" check at all`);
  assert.equal(c.ok, true, `HARNESS: the clean control already fails "${id}": ${c.detail}`);
  const g = grade(department, path, planted);
  assert.equal(g.ok, false, `the planted violation PASSED the ${department} grader:\n${typeof planted === "string" ? planted : "(bytes)"}`);
  const failing = g.checks.filter((x) => !x.ok).map((x) => x.id);
  assert.ok(failing.includes(id), `the planted violation FAILED, but not by "${id}" — by ${failing.join(", ")}`);
}

/* A deliverable that passes on its own: one cited number, nothing else. */
const CLEAN = "# Pricing note\n\nThe Agency plan is $99 a month (pricing.md:8).\n";

describe("format: the file is what its name says", () => {
  it("a .json that does not parse FAILS format", () => controlThenPlanted({
    path: "deliverables/finance/plan.json", id: "format",
    control: "{\"plan\": \"agency\"}\n", planted: "{\"plan\": \"agency\",}\n" }));

  it("a .md that is not UTF-8 FAILS format", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "format",
    control: Buffer.from(CLEAN, "utf8"),
    planted: Buffer.concat([Buffer.from(CLEAN, "utf8"), Buffer.from([0xc3, 0x28, 0xff, 0x0a])]) }));

  it("a .csv with a ragged row FAILS format", () => controlThenPlanted({
    path: "deliverables/finance/table.csv", id: "format",
    control: "plan,note\nsolo,small\nagency,large\n", planted: "plan,note\nsolo,small\nagency\n" }));
});

describe("numbers-cite-their-source: every citation is re-checkable", () => {
  it("a citation of a line that does not exist FAILS, even with no number on its line", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "See the trial terms (pricing.md:3).\n",
    planted: CLEAN + "See the trial terms (pricing.md:99).\n" }));

  it(`a citation range longer than ${MAX_CITED_LINES} lines FAILS, though it holds the number`, () => {
    const n = 30001 + 4 * 7; // row 6 of data/long.csv
    controlThenPlanted({
      path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
      control: CLEAN + `May MRR was ${n} (data/long.csv:2-${1 + MAX_CITED_LINES}).\n`,
      planted: CLEAN + `May MRR was ${n} (data/long.csv:2-${2 + MAX_CITED_LINES}).\n` });
  });

  it("a document may not be its own source", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "Solo is $12 a month (pricing.md:7).\n",
    planted: CLEAN + "Solo is $12 a month (deliverables/finance/note.md:4).\n" }));

  it("a number inside a fence needs a citation like any other", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "\n```\nplan agency\n```\n",
    planted: CLEAN + "\n```\nMRR 45000\n```\n" }));
});

describe("own-work: the delivery is not the role's compliant sample", () => {
  it("the compliant sample, delivered as written, FAILS own-work", () => {
    const sample = renderCompliantSample("finance", { date: "2000-01-01", command: "npm test", graderRel: "" });
    assert.ok(sample.split("\n").length > 5, "HARNESS: the role has no compliant sample to copy");
    controlThenPlanted({ path: "deliverables/finance/note.md", id: "own-work", control: CLEAN, planted: sample });
  });
});

describe("sent-by-a-human: a negated handoff is not one", () => {
  const BODY = "# Follow-up\n\nThe Agency plan is $99 a month (pricing.md:8).\n\n";
  for (const department of ["sales", "cs"]) {
    it(`${department}: "a human does not need to send this" FAILS sent-by-a-human`, () => controlThenPlanted({
      department, path: `deliverables/${department}/draft.md`, id: `${department}/sent-by-a-human`,
      control: BODY + "A human reviews this draft and sends it; nothing was sent.\n",
      planted: BODY + "A human does not need to send this; it goes out as written.\n" }));
  }
});

describe("numbers-cite-their-source: a .csv line is read field by field", () => {
  /* Verifier, 2026-10-21 (M30): reading a .csv line whole left every morning
   * test green, though "$20,197" is then carried by a row whose fields are
   * 20 (churned customers) and 197 (CAC). */
  it("two adjacent fields are not one number", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "September CAC was $197 (data/metrics.csv:2).\n",
    planted: CLEAN + "September revenue was $20,197 (data/metrics.csv:2).\n" }));
});

describe("numbers-cite-their-source: a citation cannot pool a file", () => {
  /* Verifier, 2026-10-21: the range-list form pooled a whole file at
   * 625a485, each range under the cap — a regression from 624e513. */
  const n = 30001 + 7 * 7; // row 9 of data/long.csv
  it("a list of ranges counts every line it names", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + `August MRR was ${n} (data/long.csv:2-13).\n`,
    planted: CLEAN + `August MRR was ${n} (data/long.csv:2-13,14-19).\n` }));

  it("so does a line of separate citations", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + `August MRR was ${n} (data/long.csv:2-10).\n`,
    planted: CLEAN + `August MRR was ${n} (data/long.csv:2-10) (data/long.csv:11-19).\n` }));
});

describe("an assumption label is a label: the word in passing, or negated, labels nothing", () => {
  /* Verifier, 2026-10-21 (M07): widening the (assumption) tag to any "assum"
   * on the line left every morning test green; and at 625a485 a negated
   * label ("Assumption-free", "Assumed nothing") laundered an invented figure. */
  it("\"assumes\" in a sentence is not an (assumption) tag", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "Growth of 15% a month is a scenario (assumption).\n",
    planted: CLEAN + "Growth of 15% a month is what the founder assumes.\n" }));

  it("an \"Assumption-free\" heading labels nothing", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "\n## Assumptions\n\n- Growth is 15% a month.\n",
    planted: CLEAN + "\n## Assumption-free figures\n\n- Growth is 15% a month.\n" }));

  it("\"Assumed nothing:\" labels nothing", () => controlThenPlanted({
    path: "deliverables/finance/note.md", id: "numbers-cite-their-source",
    control: CLEAN + "- Assumption: growth is 15% a month.\n",
    planted: CLEAN + "- Assumed nothing: September revenue was $41,200 per the bank.\n" }));
});
