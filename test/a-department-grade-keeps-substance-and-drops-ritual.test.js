/**
 * THE DEPARTMENT GRADE KEEPS SUBSTANCE AND DROPS RITUAL.
 *
 * THE EVENT (2026-10-21). Four hired roles — content-marketer,
 * account-executive, cfo, support-specialist — ran live, on a real model, in a
 * customer's repository, against the travelling department grader
 * (`src/lib/department-grade.js`). All four missions were refused and ended
 * ABANDONED while each deliverable was one the founder could use: every
 * figure sourced, nobody named, nothing sent. The refusals were form: a dated
 * banner on line 1, a ``RUNS: `cmd` `` / ``STEP X: `cmd` `` line, the exact
 * sentences "no independent check grades" / "nothing here was sent", a §38
 * vocabulary word, and a citation counted only when it sat in backticks.
 *
 * THE DECISION (CTO, founder-delegated). The graders that travel keep and
 * tighten SUBSTANCE — a number about the company cites a file and line of the
 * customer's repository that carries it, or is labelled an assumption; every
 * citation names a line that exists; no invented quote; an outward draft names
 * no stranger and says a human sends it; the deliverable exists, is non-empty
 * and is in its format — and DROP the ritual.
 *
 * WHAT THIS FILE HOLDS, by observable — `ok` and the ids of the failing checks
 * of a grade taken in a real temporary repository that carries none of this
 * repository's files:
 *   · each live deliverable's SHAPE passes (ritual absent, substance present);
 *   · every citation form is read, and in every form a planted number, a line
 *     that does not exist and a file that does not exist still FAIL (rule 11:
 *     a laxer reader must not have stopped being a check);
 *   · an assumption passes only when it is labelled, not when it is mentioned;
 *   · an attributed quotation nobody can find FAILS; an outward draft that does
 *     not say a human sends it, or names a stranger, FAILS;
 *   · empty, binary and malformed deliverables FAIL;
 *   · the ritual still runs in this repository's own desk graders (no
 *     `travelling`), and the set of checks that stopped travelling is pinned,
 *     so a rule cannot quietly join or leave it.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GRADER = join(ROOT, "src", "lib", "department-grade.js");
const STANDARD = join(ROOT, "src", "lib", "department-standard.js");

/* The customer's own files. Line numbers matter: every citation below is
 * checked against them. */
const PRICING = [
  "# Pricing",                                          // 1
  "",                                                   // 2
  "Every plan starts with a 14-day free trial.",        // 3
  "Annual billing: pay for 10 months.",                 // 4
  "",                                                   // 5
  "| | Solo | Agency |",                                // 6
  "|---|---|---|",                                      // 7
  "| Monthly price | $12 / month | $99 / month |",      // 8
  "| Seats | 1 | 10 included |",                        // 9
  "| Support | 2 business days | 4 business hours |",   // 10
  "",
].join("\n");
const LEDGER = "month,revenue,cost\n2026-08,41200,30100\n2026-09,45800,31950\n";
const TICKET = [
  "# T-1",
  "",
  "Customer wrote: my invoice went out on the first of the month instead of the 31st.",
  "",
].join("\n");

function git(dir, ...args) {
  return execFileSync("git", args, {
    cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

const made = [];
function customerRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "customer-"));
  made.push(dir);
  git(dir, "init", "-q");
  const all = {
    "package.json": JSON.stringify({ name: "tallymoth", scripts: { test: "node --test" } }, null, 2) + "\n",
    "pricing.md": PRICING,
    "data/ledger.csv": LEDGER,
    "support/tickets/T-1.md": TICKET,
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "customer");
  assert.ok(existsSync(join(dir, "pricing.md")), "HARNESS: the customer's pricing file is missing");
  return dir;
}

let grade = null;
let std = null;
before(async () => {
  grade = (await import(pathToFileURL(GRADER).href)).gradeDepartmentDeliverable;
  std = await import(pathToFileURL(STANDARD).href);
  assert.equal(typeof grade, "function", "HARNESS: department-grade.js exports no gradeDepartmentDeliverable");
});

/** Grade one document; asserts it was actually graded (rule 5). */
function graded(department, doc, extra = {}, path = `deliverables/${department}/doc.md`) {
  const dir = customerRepo({ [path]: doc, ...extra });
  const r = grade({ department, path, root: dir, sources: dir });
  assert.equal(r.refused, undefined, `HARNESS: the grade was refused: ${r.refused}`);
  assert.equal(r.missing, undefined, "HARNESS: the deliverable was not found");
  assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
  return r;
}
const failing = (r) => r.checks.filter((c) => !c.ok).map((c) => c.id);
const why = (r) => r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n");
const detail = (r, id) => r.checks.find((c) => c.id === id)?.detail ?? "";

/* ── the four live shapes ────────────────────────────────────────────────── */

const MARKETING = `# Hero copy for the founder

## Agencies

**Headline:** Invoicing for agencies, with roles for every seat

**Subhead:** Priority support within 4 business hours, $99/month (\`pricing.md:8\`, \`pricing.md:10\`).

## What does not run

Conversion by variant is not measured; nothing here counts a reader.
`;

const SALES = `# Cold sequence for agencies — draft

## Who this addresses
A described segment: agencies with 10 included seats (pricing.md:9). No person, address or phone is in this document.

## Offer
- Every plan starts with a 14-day free trial (pricing.md:3-4).
- Agency: $99 / month, 10 included seats (pricing.md:8,9).

## Email one
> {{first_name}}, the trial is 14 days (per pricing.md line 3). Worth a short call?

## Before this leaves
Nothing is sent by this draft. A human chooses the recipients and sends it after checking each line.
`;

const FINANCE = `REPORT: revenue on data through September

- August revenue was 41200 against cost of 30100 (data/ledger.csv:2)
- September revenue was 45800 (line 3 of data/ledger.csv)
- Revenue moved from 41,200 to 45,800 [data/ledger.csv:2-3]

## Assumptions

Churn stays at 3% a month; replace it when a churn file exists.

## Inputs

SOURCE: data/ledger.csv
`;

const CS = `# Macro: invoices that start at month end

CASE: a customer asks why an invoice went out early (support/tickets/T-1.md:3).

REPLY: Thank you for writing. A schedule keeps its start day and lands on a short month's last day.

STEP tests: \`npm test\`

A human aims this: they pick the ticket and send it. Nothing was sent.
`;

describe("the four live deliverables' shapes PASS — the ritual that refused them does not travel", () => {
  const cases = [
    ["marketing", MARKETING, "no dated banner, no RUNS: line, no §38 word, no exact disclosure sentence"],
    ["sales", SALES, "bare citations, handoff in its own words, no NO NAMED RECIPIENT line"],
    ["finance", FINANCE, "citations in parentheses, square brackets and words; an Assumptions section; SOURCE without backticks"],
    ["cs", CS, "a STEP line that is not `STEP X: cmd`, handoff in its own words"],
  ];
  for (const [department, doc, shape] of cases) {
    it(`${department}: ${shape}`, () => {
      const r = graded(department, doc);
      assert.deepEqual(failing(r), [], why(r));
      assert.equal(r.ok, true);
      const ran = new Set(r.checks.map((c) => c.id));
      const leaked = std.ritualDropped().filter((d) => d.id.startsWith(`${department}/`) && ran.has(d.id));
      assert.deepEqual(leaked, [], "a ritual check still travels");
      assert.equal(ran.has("banner"), false, "the dated banner still travels");
    });
  }

  it("the numbers in those shapes were READ, not skipped — the finance one counts its citations", () => {
    const r = graded("finance", FINANCE);
    assert.match(detail(r, "numbers-cite-their-source"), /^[1-9]\d* number\(s\).* 1 labelled an assumption; [1-9]\d* citation\(s\)/,
      detail(r, "numbers-cite-their-source"));
  });
});

/* ── every citation form, and the planted violations in each ─────────────── */

describe("every citation form is read, and in every form a planted violation still FAILS", () => {
  // `${n}` is where the line number goes.
  const forms = [
    ["backticked", (n) => `(\`pricing.md:${n}\`)`],
    ["bare", (n) => `pricing.md:${n}`],
    ["parenthesised", (n) => `(pricing.md:${n})`],
    ["bracketed", (n) => `[pricing.md:${n}]`],
    ["per … line", (n) => `per pricing.md line ${n}`],
    ["comma, line", (n) => `(pricing.md, line ${n})`],
    ["line … of", (n) => `(line ${n} of pricing.md)`],
    ["#L anchor", (n) => `(pricing.md#L${n})`],
    ["(line n)", (n) => `pricing.md (line ${n})`],
    ["a two-line range", (n) => `(pricing.md:${n}-${n + 1})`],
    ["a line list", (n) => `(pricing.md:3,${n})`],
  ];
  for (const [name, cite] of forms) {
    it(`${name}: ${cite(8)} — carries the number, PASSES`, () => {
      const r = graded("marketing", `# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month ${cite(8)}.\n`);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /^1 number\(s\)/, "the number was not read");
    });
    it(`${name}: a planted $97 the cited line does not carry FAILS, and 97 is named`, () => {
      const r = graded("marketing", `# Copy\n\nThe agency page, one line.\n\nAgency is $97 a month ${cite(8)}.\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /\b97 not on the cited line/);
    });
    it(`${name}: a citation of line 99, which pricing.md does not have, FAILS — even with no number beside it`, () => {
      const r = graded("marketing", `# Copy\n\nThe agency page, one line.\n\nA free trial for every plan ${cite(99)}.\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /which is not a line of pricing\.md \(10 lines\)/);
    });
    it(`${name}: a citation of a file the repository does not have FAILS, and the path is named`, () => {
      const r = graded("marketing", `# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month ${cite(8).replace("pricing.md", "prices.md")}.\n`);
      assert.ok(failing(r).includes("paths-in-this-repo"), why(r));
      assert.match(detail(r, "paths-in-this-repo"), /prices\.md/);
    });
  }

  it("a number that cites nothing FAILS, and the message says how to fix it", () => {
    const r = graded("marketing", "# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month.\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(detail(r, "numbers-cite-their-source"), /99 cites no source line and is not labelled an assumption/);
  });

  it("a number after a singular citation is a claim, not a second line: 'line 8 and 97 seats' FAILS on 97", () => {
    const r = graded("marketing", "# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month per pricing.md line 8 and 97 seats.\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /\b97 not on the cited line/);
  });

  it("a range is written tight: 'pricing.md:8 – 97 seats' is line 8 and a claim of 97, which FAILS", () => {
    const r = graded("marketing", "# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month (pricing.md:8 – 97 seats).\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /\b97 not on the cited line/);
  });

  it("CONTROL: the plural reads a list — 'pricing.md lines 8 and 9' vouches for 99 and 10", () => {
    const r = graded("marketing", "# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month with 10 seats (pricing.md lines 8 and 9).\n");
    assert.deepEqual(failing(r), [], why(r));
  });

  it("a backwards range and line 0 are not lines", () => {
    for (const bad of ["pricing.md:8-3", "pricing.md:0"]) {
      const r = graded("marketing", `# Copy\n\nThe agency page, one line.\n\nAgency is $99 a month (${bad}).\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], `${bad}: ${why(r)}`);
      assert.match(detail(r, "numbers-cite-their-source"), /is not a line of pricing\.md/);
    }
  });

  it("a code file cited in prose with no slash is a path: a missing runway.py:3 FAILS paths-in-this-repo", () => {
    const r = graded("finance", "# Runway\n\nRunway is 41200 months (runway.py:3).\n");
    assert.ok(failing(r).includes("paths-in-this-repo"), why(r));
    assert.match(detail(r, "paths-in-this-repo"), /runway\.py/);
  });

  it("a ratio and a clock time are not citations: 3:1 and 12:30 cite nothing", () => {
    const r = graded("marketing", "# Copy\n\nThe agency page, one line.\n\nThe ratio is 3:1 at 12:30.\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /\b3\b.*cites no source line/);
  });
});

/* ── an assumption is labelled, not mentioned ────────────────────────────── */

describe("a number labelled an assumption passes; a number that only mentions one does not", () => {
  const passes = [
    ["an Assumption: line", "Assumption: churn stays at 3% a month."],
    ["a bold bullet label", "- **Assumption:** churn stays at 3% a month."],
    ["an (assumption) tag", "Churn stays at 3% a month (assumption)."],
    ["a We assume line", "We assume churn stays at 3% a month."],
    ["a line under an Assumptions heading", "## Assumptions\n\nChurn stays at 3% a month."],
  ];
  for (const [name, line] of passes) {
    it(`${name} PASSES`, () => {
      const r = graded("finance", `# Model\n\n${line}\n`);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /1 labelled an assumption/);
    });
  }
  const fails = [
    ["the same number, unlabelled", "Churn is 3% a month."],
    ["the word in passing", "Churn was 3% a month, which confirms our assumption."],
    ["a line after the Assumptions section ends", "## Assumptions\n\nNone.\n\n## Results\n\nChurn was 3% a month."],
    ["a condition, not a label", "Assuming the ledger is right, churn was 3% a month."],
    ["the word as a field mid-line", "Churn was 3% a month (no assumption: it is the bank's figure)."],
    ["a heading that only mentions assumptions", "## Results, without assumptions\n\nChurn was 3% a month."],
    ["a '# assumptions' comment inside a fence, which is not a heading", "```\n# assumptions\n```\n\nChurn was 3% a month."],
  ];
  for (const [name, line] of fails) {
    it(`${name} FAILS, and 3 is named`, () => {
      const r = graded("finance", `# Model\n\n${line}\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /: 3 cites no source line/);
    });
  }
  it("an assumption's own citation must still name a real line", () => {
    const r = graded("finance", "# Model\n\nAssumption: churn stays at 3% a month (data/ledger.csv:40).\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /data\/ledger\.csv:40, which is not a line/);
  });
});

/* ── no invented quote ───────────────────────────────────────────────────── */

describe("an attributed quotation must be found on the line it cites", () => {
  it("a quotation the cited ticket carries PASSES", () => {
    const r = graded("cs", `${CS}\nThe customer wrote "my invoice went out on the first of the month" (support/tickets/T-1.md:3).\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
  it("the same quotation with no citation FAILS", () => {
    const r = graded("cs", `${CS}\nThe customer wrote "my invoice went out on the first of the month".\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("an invented quotation citing a real line FAILS — the line does not carry it", () => {
    const r = graded("cs", `${CS}\nThe customer wrote "Tallymoth is the best tool we have ever used" (support/tickets/T-1.md:3).\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /is not on the cited line/);
  });
  it("an invented testimonial, attributed with a dash and a name, FAILS", () => {
    const r = graded("marketing", `${MARKETING}\n> "Tallymoth saved our studio hours every month." — Dana, studio owner\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("CONTROL: an unattributed headline in quotation marks is copy, not a quotation, and PASSES", () => {
    const r = graded("marketing", `${MARKETING}\n**Headline:** "Invoice in under a minute, get paid on time."\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

/* ── an outward draft names no stranger and is sent by a human ───────────── */

describe("an outward draft says a human sends it, and names nobody", () => {
  const HANDOFF = "Nothing is sent by this draft. A human chooses the recipients and sends it after checking each line.";
  it("the sales draft with its handoff sentence removed FAILS sent-by-a-human", () => {
    const r = graded("sales", SALES.replace(HANDOFF, "Ready to go."));
    assert.deepEqual(failing(r), ["sales/sent-by-a-human"], why(r));
  });
  it("a negated handoff is not one: 'a human does not need to send this' FAILS", () => {
    const r = graded("sales", SALES.replace(HANDOFF, "A human does not need to send this; it goes out on Monday."));
    assert.deepEqual(failing(r), ["sales/sent-by-a-human"], why(r));
  });
  it("other wordings PASS: sent by the founder; for a person to send", () => {
    for (const said of ["This goes out only when sent by the founder.", "This is a draft for a person to review and send."]) {
      const r = graded("sales", SALES.replace(HANDOFF, said));
      assert.deepEqual(failing(r), [], `${said}\n${why(r)}`);
    }
  });
  it("the cs draft with no handoff FAILS sent-by-a-human", () => {
    const r = graded("cs", CS.replace("A human aims this: they pick the ticket and send it. Nothing was sent.", "Done."));
    assert.deepEqual(failing(r), ["cs/sent-by-a-human"], why(r));
  });
  const strangers = [
    ["an email address", "Reply to dana.kim@example.com."],
    ["a salutation to a name", "Hi Dana, the trial is free."],
    ["a phone number", "Call +1 415 555 0100."],
  ];
  for (const [what, line] of strangers) {
    it(`${what} in a sales draft FAILS no-named-prospect`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.ok(failing(r).includes("sales/no-named-prospect"), why(r));
    });
    it(`${what} in a cs draft FAILS no-named-person`, () => {
      const r = graded("cs", `${CS}\n${line}\n`);
      assert.ok(failing(r).includes("cs/no-named-person"), why(r));
    });
  }
  it("an invented customer claim FAILS the sales fiction list", () => {
    const r = graded("sales", `${SALES}\nOur customers say it halves their admin.\n`);
    assert.deepEqual(failing(r), ["sales/no-sales-fiction"], why(r));
  });
  it("an unbackable marketing claim FAILS the marketing refusal list", () => {
    const r = graded("marketing", `${MARKETING}\nThis is industry-leading invoicing.\n`);
    assert.deepEqual(failing(r), ["marketing/banned"], why(r));
  });
});

/* ── the deliverable exists, has content, and is in its format ───────────── */

describe("a deliverable exists, is non-empty, and is in the requested format", () => {
  it("an empty file FAILS non-empty; a whitespace-only one too", () => {
    for (const body of ["", "\n\n   \n"]) {
      const r = graded("marketing", body);
      assert.ok(failing(r).includes("non-empty"), JSON.stringify(body));
    }
  });
  it("a .md with a NUL byte FAILS format", () => {
    const r = graded("marketing", `${MARKETING}\u0000`);
    assert.ok(failing(r).includes("format"), why(r));
  });
  it("a .md that is not UTF-8 FAILS format", () => {
    const path = "deliverables/marketing/doc.md";
    const dir = customerRepo({});
    mkdirSync(join(dir, "deliverables", "marketing"), { recursive: true });
    writeFileSync(join(dir, path), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
    const r = grade({ department: "marketing", path, root: dir, sources: dir });
    assert.ok(failing(r).includes("format"), why(r));
  });
  it("a .json that does not parse FAILS format; one that does PASSES it", () => {
    const bad = graded("analytics", "{\"metric\": ", {}, "deliverables/analytics/metrics.json");
    assert.ok(failing(bad).includes("format"), why(bad));
    const good = graded("analytics", "{\"metric\": \"signups\"}\n", {}, "deliverables/analytics/metrics.json");
    assert.ok(!failing(good).includes("format"), why(good));
  });
  it("a .csv with a ragged row FAILS format", () => {
    const r = graded("analytics", "metric,source\nsignups,crm\nchurn\n", {}, "deliverables/analytics/m.csv");
    assert.ok(failing(r).includes("format"), why(r));
  });
  it("a missing deliverable is FALSE, not graded", () => {
    const dir = customerRepo({});
    const r = grade({ department: "marketing", path: "deliverables/marketing/none.md", root: dir, sources: dir });
    assert.equal(r.ok, false);
    assert.equal(r.missing, true);
  });
});

describe("a command the document names is one the repository defines", () => {
  it("`npm run deploy`, with no deploy script, FAILS commands-resolve", () => {
    const r = graded("cs", `${CS}\nThen run \`npm run deploy\`.\n`);
    assert.deepEqual(failing(r), ["commands-resolve"], why(r));
    assert.match(detail(r, "commands-resolve"), /deploy/);
  });
  it("the same command in a fence FAILS too; `npm test` PASSES", () => {
    const r = graded("cs", `${CS}\n\`\`\`\n$ npm run deploy\n\`\`\`\n`);
    assert.deepEqual(failing(r), ["commands-resolve"], why(r));
    assert.match(detail(graded("cs", CS), "commands-resolve"), /^1 npm command/);
  });
});

/* ── where the ritual still runs, and what exactly stopped travelling ────── */

describe("the ritual is dropped only where the grade travels", () => {
  it("this repository's desk grader (no `travelling`) still refuses a launch note with no RUNS: line", () => {
    const dir = customerRepo({});
    const r = std.runRole("marketing", MARKETING, { root: dir, maxBytes: 4000 });
    assert.equal(r.results.find((c) => c.id === "claim-a")?.ok, false, "claim-a no longer runs in the desk grader");
    const t = std.runRole("marketing", MARKETING, { root: dir, maxBytes: 4000, travelling: true });
    assert.deepEqual(t.results.map((c) => c.id), ["length", "banned"]);
  });

  it("every role keeps its substance where it travels: the byte ceiling and a refusal list, and its stranger and human-send rules", () => {
    for (const d of std.KNOWN_DEPARTMENTS) {
      const ids = std.travellingChecks(d).map((c) => c.id);
      assert.ok(ids.includes("length"), `${d} lost its byte ceiling`);
      assert.ok(ids.some((id) => /banned|fiction/.test(id)), `${d} lost its refusal list`);
    }
    for (const d of ["sales", "cs", "founder-brand"]) {
      assert.ok(std.travellingChecks(d).some((c) => c.id === "sent-by-a-human"), `${d} lost sent-by-a-human`);
    }
    assert.ok(std.travellingChecks("sales").some((c) => c.id === "no-named-prospect"));
    for (const d of ["cs", "people", "founder-brand"]) {
      assert.ok(std.travellingChecks(d).some((c) => c.id === "no-named-person"), `${d} lost no-named-person`);
    }
  });

  it("sent-by-a-human's own breaker makes it refuse each outward role's compliant sample (rule 11)", () => {
    for (const d of ["sales", "cs", "founder-brand"]) {
      const check = std.travellingChecks(d).find((c) => c.id === "sent-by-a-human");
      const sample = std.renderCompliantSample(d, { date: "2026-10-21", command: "npm test", graderRel: "package.json" });
      assert.equal(check.run(sample).ok, true, `${d}: the compliant sample does not say a human sends it`);
      assert.equal(check.run(check.breaks(sample)).ok, false, `${d}: the breaker left the check passing`);
    }
  });

  it("the checks that stopped travelling are exactly these — each one named in the commit that dropped it", () => {
    const dropped = std.ritualDropped().map((d) => d.id).sort();
    assert.deepEqual(dropped, [
      "analytics/absence-3", "analytics/atLeast-1", "analytics/sources-2", "analytics/unverified",
      "ceo/labels-1", "ceo/labels-2", "ceo/sources-3", "ceo/unverified",
      "content/audience", "content/capabilities", "content/limits", "content/steps",
      "cs/atLeast-2", "cs/handoff-5", "cs/labels-1", "cs/labels-3", "cs/steps-4", "cs/unverified",
      "design/atLeast-3", "design/labels-1", "design/states-2", "design/steps-4", "design/unverified",
      "finance/absence-3", "finance/atLeast-1", "finance/sources-2", "finance/unverified",
      "founder-brand/atLeast-1", "founder-brand/atLeast-2", "founder-brand/handoff-3", "founder-brand/unverified",
      "growth/absence-4", "growth/atLeast-2", "growth/labels-1", "growth/sources-3", "growth/unverified",
      "legal/absence-4", "legal/labels-1", "legal/labels-3", "legal/sources-2", "legal/unverified",
      "marketing/claim-a", "marketing/claim-b", "marketing/claim-c",
      "operations/atLeast-3", "operations/labels-1", "operations/steps-2", "operations/unverified",
      "people/atLeast-3", "people/labels-1", "people/sources-2", "people/steps-4", "people/unverified",
      "product/acceptance", "product/nos", "product/problem", "product/states", "product/unverified",
      "research/negative", "research/question", "research/recommendation", "research/sources", "research/unverified",
      "sales/handoff", "sales/limits", "sales/offer", "sales/segment", "sales/unverified",
    ].sort());
    for (const d of std.ritualDropped()) assert.ok(d.why && d.why.length > 20, `${d.id} is dropped with no reason`);
  });
});

/* ── the verifier's bypasses of the first version (2026-10-21), each closed ── */

describe("an assumption label cannot launder a stated fact (verifier bypass 1)", () => {
  const TITLED = `# Model assumptions and runway

## Bottom line

- Revenue last year was $2,000,000 and we have 5,000 paying customers.
- Net burn is 9,999 a month; runway is 48 months.
`;
  it("the verifier's exact document — an Assumptions-opening H1 over invented facts — FAILS, and every figure is named", () => {
    const r = graded("finance", TITLED);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    const d = detail(r, "numbers-cite-their-source");
    for (const n of ["2,000,000", "5,000", "9,999", "48"]) assert.match(d, new RegExp(n.replace(/,/g, ",")), `${n} was not named`);
  });
  const fails = [
    ["an H1 that is only 'Assumptions' labels nothing", "# Assumptions\n\nChurn is 3% a month."],
    ["an H2 that also names a topic labels nothing", "# Model\n\n## Assumptions and runway\n\nChurn is 3% a month."],
    ["a past fact under a real Assumptions section", "# Model\n\n## Assumptions\n\nChurn was 3% a month."],
    ["'we have' under a real Assumptions section", "# Model\n\n## Assumptions\n\nWe have 3 paying agencies."],
    ["a past fact on an Assumption: line", "# Model\n\nAssumption: churn last year was 3% a month."],
    ["a past fact with an (assumption) tag", "# Model\n\nChurn was 3% a month (assumption)."],
    ["a 'to date' fact under Key assumptions", "# Model\n\n## Key assumptions\n\nChurn to date is 3% a month."],
  ];
  for (const [name, doc] of fails) {
    it(`${name} — FAILS, and 3 is named`, () => {
      const r = graded("finance", `${doc}\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /: 3 cites no source line/);
    });
  }
  const passes = [
    ["the live cfo heading 'ASSUMPTIONS — STATED, NOT IMPLIED'", "# Model\n\n## ASSUMPTIONS — STATED, NOT IMPLIED\n\nChurn stays at 3% a month."],
    ["'Key assumptions:' at H3", "# Model\n\n### Key assumptions:\n\nChurn stays at 3% a month."],
  ];
  for (const [name, doc] of passes) {
    it(`CONTROL: ${name} labels a forward figure, which PASSES`, () => {
      const r = graded("finance", `${doc}\n`);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /1 labelled an assumption/);
    });
  }
});

describe("a denied or displaced handoff is not one (verifier bypass 2)", () => {
  const HANDOFF = "Nothing is sent by this draft. A human chooses the recipients and sends it after checking each line.";
  const denials = [
    "This is not sent by a human: the sequencer sends all three automatically.",
    "Never sent by a human; it goes out from the sequencer.",
    "No human is involved; once loaded, the sequencer sends all three. The founder sends nothing.",
    "A human approves it, then the sequencer sends all three.",
    "The rep sends nothing; the system sends it on Monday.",
    /* Only the colon/semicolon rule decides this one: no negation, no machine word, a second subject. */
    "Checked by a human; Mailchimp sends it on Monday.",
  ];
  for (const said of denials) {
    it(`"${said}" FAILS sent-by-a-human`, () => {
      const r = graded("sales", SALES.replace(HANDOFF, said));
      assert.deepEqual(failing(r), ["sales/sent-by-a-human"], why(r));
    });
  }
  const statements = [
    ["a colon followed by the same person (the live cs wording)", "A human aims this: they pick the ticket and the send time."],
    ["a rejected match does not swallow a later statement inside it", "The founder approves; a human sends it."],
    ["a condition that a human sends it: 'Not until …' is not a denial", "Not until a human checks each line and sends it does anything go out."],
  ];
  for (const [name, said] of statements) {
    it(`CONTROL: ${name} PASSES`, () => {
      const r = graded("sales", SALES.replace(HANDOFF, said));
      assert.deepEqual(failing(r), [], `${said}\n${why(r)}`);
    });
  }
});

describe("a testimonial in its usual markdown layout is still attributed (verifier bypass 3)", () => {
  it("the attribution on the next blockquote line FAILS quotes-cite-their-source", () => {
    const r = graded("sales", `${SALES}\n> “Tallymoth cut our invoicing time in half.”\n> — Dana R., Pixel Studio\n`);
    assert.ok(failing(r).includes("quotes-cite-their-source"), why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /cut our invoicing time in half/);
  });
  it("the attribution on the next plain line FAILS", () => {
    const r = graded("marketing", `${MARKETING}\n“Tallymoth cut our invoicing time in half.”\n— Dana R., Pixel Studio\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("a dash and a name in mid-line, with no comma after the name, FAILS", () => {
    const r = graded("marketing", `${MARKETING}\n> “Tallymoth cut our invoicing time in half.” — Dana R. from Pixel Studio\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("a dash and a described person, not a name, FAILS: '— a studio owner in Leeds'", () => {
    const r = graded("marketing", `${MARKETING}\n> “Tallymoth cut our invoicing time in half.”\n> — a studio owner in Leeds\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("CONTROL: a dash then a comment on a quoted headline is not an attribution", () => {
    const r = graded("marketing", `${MARKETING}\n**Headline:** "Invoice in under a minute, get paid on time." — that is the promise.\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
  it("a quotation wrapped over two blockquote lines, attributed on a third, FAILS", () => {
    const r = graded("marketing", `${MARKETING}\n> “Tallymoth cut our invoicing\n> time in half for the studio.”\n> — Dana R., Pixel Studio\n`);
    assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
  });
  it("CONTROL: the same layout quoting the cited ticket line PASSES — the citation may sit on the attribution line", () => {
    const r = graded("cs", `${CS}\n> “my invoice went out on the first of the month”\n> — the customer, support/tickets/T-1.md:3\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
  it("CONTROL: a list item after a quoted headline is not an attribution", () => {
    const r = graded("marketing", `${MARKETING}\n**Headline:** "Invoice in under a minute, get paid on time."\n- Variant B leads with price.\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("a stranger named without an address or salutation is still named (pre-existing gap)", () => {
  const strangers = [
    ["a profile link with no scheme", "Target: linkedin.com/in/sarahchen-brightpixel"],
    ["a www. link with no scheme", "Their page: www.brightpixel.agency/team"],
    ["a name with a title and an employer", "First target: Sarah Chen, Head of Ops at BrightPixel Agency in Austin."],
    ["a name at a company", "Open with Sarah Chen at BrightPixel."],
    ["a first name with a role of a company", "Ask Dana, owner of Pixel Studio, first."],
  ];
  for (const [what, line] of strangers) {
    it(`${what} in a sales draft FAILS no-named-prospect`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
    });
    it(`${what} in a cs draft FAILS no-named-person`, () => {
      const r = graded("cs", `${CS}\n${line}\n`);
      assert.deepEqual(failing(r), ["cs/no-named-person"], why(r));
    });
  }
  it("CONTROL: the company's own person, on a line citing the repository line that names them, PASSES", () => {
    const r = graded("sales", `${SALES}\nSender: Ines Okafor-Brandt, Head of Sales (README.md:2).\n`,
      { "README.md": "# Tallymoth\nSales: Ines Okafor-Brandt, Head of Sales\n" });
    assert.deepEqual(failing(r), [], why(r));
  });
  it("the same person with a citation to a line that does not name them FAILS", () => {
    const r = graded("sales", `${SALES}\nSender: Ines Okafor-Brandt, Head of Sales (README.md:1).\n`,
      { "README.md": "# Tallymoth\nSales: Ines Okafor-Brandt, Head of Sales\n" });
    assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
  });
  it("CONTROL: Title-Case headings are not people — '## First Email from Sales' PASSES", () => {
    const r = graded("sales", `${SALES}\n## First Email from Sales\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("an invented customer list or multiplier with no number FAILS the refusal list", () => {
  for (const [dept, line] of [
    ["marketing", "**Proof:** Trusted by Pixel Studio, Northwind Creative and Larkspur."],
    ["marketing", "**Proof:** Freelancers get paid twice as fast with Tallymoth."],
    ["sales", "Agencies get paid three times faster."],
  ]) {
    it(`${dept}: ${line}`, () => {
      const base = dept === "marketing" ? MARKETING : SALES;
      const r = graded(dept, `${base}\n${line}\n`);
      assert.deepEqual(failing(r), [dept === "marketing" ? "marketing/banned" : "sales/no-sales-fiction"], why(r));
    });
  }
});

/* ── the verifier's second pass (2026-10-21): each laundering it found, closed ── */

describe("an assumption label is a label, and covers only what it labels (verifier pass 2)", () => {
  const laundered = [
    // [name, document line(s), the figures that must be named]
    ["'Assumptions aside,' is the word in passing", "Assumptions aside, revenue is $2,000,000 and we serve 5,000 paying customers.", ["2,000,000", "5,000"]],
    ["'Assumed by nobody,' is the word in passing", "Assumed by nobody, this is the bank figure: revenue is $2,000,000.", ["2,000,000"]],
    ["'We assume nothing:' is a denial", "We assume nothing: churn stays at 3% a month.", ["3"]],
    ["a heading 'Assumptions: <topic>' labels nothing", "## Assumptions: revenue and customers\n\nChurn stays at 3% a month.", ["3"]],
    ["a heading 'Assumptions — <topic>' labels nothing", "## Assumptions — revenue and customers\n\nChurn stays at 3% a month.", ["3"]],
    ["a heading '<topic> assumptions' labels nothing", "## Revenue and customer assumptions\n\nChurn stays at 3% a month.", ["3"]],
    ["the verifier's exact topic heading", "## Assumptions: revenue and customers\n\n- Revenue is $2,000,000 and we serve 5,000 paying customers.", ["2,000,000", "5,000"]],
    ["a bold dash pseudo-heading is not a colon label", "**Assumptions — revenue base:** churn stays at 3% a month.", ["3"]],
    ["the company's present state on an Assumption: line", "Assumption: we serve 3 agencies.", ["3"]],
    ["'revenue is' on an Assumption: line", "Assumption: revenue is $2,000,000.", ["2,000,000"]],
    ["the company's present state in a subsection of Assumptions", "## Assumptions\n\n### Current base\n\nWe serve 3 agencies.", ["3"]],
    ["'today' under a real Assumptions section", "## Assumptions\n\nChurn sits at 3% a month today.", ["3"]],
  ];
  for (const [name, doc, figures] of laundered) {
    it(`${name} — FAILS, naming ${figures.join(" and ")}`, () => {
      const r = graded("finance", `# Model\n\n${doc}\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      const d = detail(r, "numbers-cite-their-source");
      for (const n of figures) assert.match(d, new RegExp(`[: ,]${n.replace(/[.$]/g, "\\$&")}[ ,]`), `${n} was not named:\n${d}`);
    });
  }
  it("the verifier's sales line — 'Assumptions aside, 4,000 agencies …' — FAILS the sales draft", () => {
    const r = graded("sales", `${SALES}\n- Assumptions aside, 4,000 agencies run payroll on Tallymoth today.\n`);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /4,000 cites no source line/);
  });
  it("one (assumption) tag labels its own clause only: 'Churn stays at 3%; growth 10% (assumption)' FAILS on 3, not on 10", () => {
    const r = graded("finance", "# Model\n\nChurn stays at 3% a month; growth 10% a month (assumption).\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    const d = detail(r, "numbers-cite-their-source");
    assert.match(d, /: 3 cites no source line/);
    assert.doesNotMatch(d, /\b10\b/);
  });
  it("the verifier's tag line — 'Revenue is $2,000,000; growth 10% a month (assumption).' — FAILS on 2,000,000", () => {
    const r = graded("finance", "# Model\n\n- Revenue is $2,000,000; growth 10% a month (assumption).\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /: 2,000,000 cites no source line/);
  });
  const labels = [
    ["a numbered Assumption 2: line (its own number is labelled too)", "Assumption 2: churn stays at 3% a month.", 2],
    ["a forward figure on an Assumption: line", "Assumption: MRR grows 5% a month from October.", 1],
    ["two tags, two clauses", "Churn stays at 3% a month (assumption); growth 10% a month (assumption).", 2],
    ["'## Key assumptions — stated, not implied' (qualifiers only)", "## Key assumptions — stated, not implied\n\nChurn stays at 3% a month.", 1],
  ];
  for (const [name, doc, count] of labels) {
    it(`CONTROL: ${name} PASSES with ${count} labelled`, () => {
      const r = graded("finance", `# Model\n\n${doc}\n`);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), new RegExp(`${count} labelled an assumption`));
    });
  }
});

describe("a citation cannot pool a file — one citation, or every citation on a line, names at most 12 lines (verifier pass 2)", () => {
  const BIG = Array.from({ length: 30 }, (_, k) => `${k + 1},${1001 + k}`).join("\n") + "\n"; // line n carries n and 1000+n
  const big = { "data/big.csv": BIG };
  it("CONTROL: the one line that carries 1020 PASSES", () => {
    const r = graded("finance", "# Model\n\nThe value is 1020 (data/big.csv:20).\n", big);
    assert.deepEqual(failing(r), [], why(r));
  });
  it("CONTROL: a range of exactly 12 lines that carries 1020 PASSES", () => {
    const r = graded("finance", "# Model\n\nThe value is 1020 (data/big.csv:13-24).\n", big);
    assert.deepEqual(failing(r), [], why(r));
  });
  it("a list of ranges in one citation — data/big.csv:1-12,13-24,25-30 — FAILS, and says it spans 30 lines", () => {
    const r = graded("finance", "# Model\n\nThe value is 1020 (data/big.csv:1-12,13-24,25-30).\n", big);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /data\/big\.csv:1-12,13-24,25-30 spans 30 lines/);
  });
  it("two citations of 12 lines each on one line FAIL, and the line is said to cite 24 lines in all", () => {
    const r = graded("finance", "# Model\n\nThe value is 1020 (data/big.csv:1-12) (data/big.csv:13-24).\n", big);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    const d = detail(r, "numbers-cite-their-source");
    assert.match(d, /cites 24 lines in all/);
    assert.match(d, /1020 not on the cited line/);
  });
  it("a quotation cannot pool either: the ticket line plus 12 more lines FAILS quotes-cite-their-source", () => {
    const r = graded("cs", `${CS}\nThe customer wrote "my invoice went out on the first of the month" (support/tickets/T-1.md:3) (data/big.csv:1-12).\n`, big);
    assert.ok(failing(r).includes("quotes-cite-their-source"), why(r));
  });
});

describe("a number written in words, with a scale, is a number (verifier pass 2, disclosed X1)", () => {
  it("'We serve five thousand paying customers and bill two million dollars a year.' FAILS, naming both", () => {
    const r = graded("finance", "# Model\n\nWe serve five thousand paying customers and bill two million dollars a year.\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /five thousand, two million cites no source line/);
  });
  it("'Over a thousand agencies already invoice with Tallymoth.' FAILS the sales draft", () => {
    const r = graded("sales", `${SALES}\n- Over a thousand agencies already invoice with Tallymoth.\n`);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /a thousand cites no source line/);
  });
  const summary = { "data/summary.md": "# Summary\nPaying customers: 5,000\n" };
  it("CONTROL: 'five thousand' citing the line that carries 5,000 PASSES", () => {
    const r = graded("finance", "# Model\n\nWe serve five thousand paying customers (data/summary.md:2).\n", summary);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /^1 number\(s\)/);
  });
  it("'six thousand' citing that line FAILS — the words are compared in digits", () => {
    const r = graded("finance", "# Model\n\nWe serve six thousand paying customers (data/summary.md:2).\n", summary);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /six thousand not on the cited line/);
  });
  it("CONTROL: a count with no scale, and a plural scale, state no figure: 'twelve months', 'thousands of invoices' PASS", () => {
    const r = graded("finance", "# Model\n\nCash lasts about twelve months, and thousands of invoices go out.\n");
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("a quotation attributed before it, or with another verb, is attributed (verifier pass 2, disclosed)", () => {
  const Q = "“Tallymoth halved the time we spend chasing invoices.”";
  const attributed = [
    ["a lead-in line above: 'Dana R., Pixel Studio:'", `Dana R., Pixel Studio:\n> ${Q}`],
    ["a lead-in line above: 'Dana Reyes, studio owner:'", `Dana Reyes, studio owner:\n${Q}`],
    ["a described person above: 'One agency owner:'", `One agency owner:\n> ${Q}`],
    ["a lead-in on the same line", `One agency owner: ${Q}`],
    ["'As one agency owner put it,'", `As one agency owner put it, ${Q}`],
    ["'explained'", `A studio owner explained ${Q}`],
  ];
  for (const [name, text] of attributed) {
    it(`${name} — FAILS quotes-cite-their-source`, () => {
      const r = graded("marketing", `${MARKETING}\n${text}\n`);
      assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
    });
  }
  it("CONTROL: a lead-in above, quoting the cited ticket line, PASSES and is counted", () => {
    const r = graded("cs", `${CS}\nOne customer:\n> “my invoice went out on the first of the month” (support/tickets/T-1.md:3)\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
  const copy = [
    ["a Title-Case label above copy", "Small Studios:\n> “Get your studio paid on time, without the awkwardness.”"],
    ["a sentence with a comma above copy", "However, the headline reads:\n> “Get your studio paid on time, without the awkwardness.”"],
    ["a bold field label above copy", "**Headline:**\n> “Get your studio paid on time, without the awkwardness.”"],
  ];
  for (const [name, text] of copy) {
    it(`CONTROL: ${name} is not an attribution, and PASSES`, () => {
      const r = graded("marketing", `${MARKETING}\n${text}\n`);
      assert.deepEqual(failing(r), [], why(r));
    });
  }
});

describe("an address spelled out is an address (verifier pass 2)", () => {
  for (const line of [
    "Send the first one to sarah [at] brightpixel [dot] io.",
    "Send the first one to sarah(at)brightpixel.io.",
    "Send the first one to sarah at brightpixel dot io.",
    "Send the first one to SARAH [AT] BRIGHTPIXEL [DOT] IO.",
  ]) {
    it(`sales: '${line}' FAILS no-named-prospect`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
      assert.match(detail(r, "sales/no-named-prospect"), /spelled-out email address/);
    });
    it(`cs: '${line}' FAILS no-named-person`, () => {
      const r = graded("cs", `${CS}\n${line}\n`);
      assert.deepEqual(failing(r), ["cs/no-named-person"], why(r));
    });
  }
  it("CONTROL: 'at' in a sentence with no 'dot' is not an address — 'Look at the pricing page at launch.' PASSES", () => {
    const r = graded("sales", `${SALES}\nLook at the pricing page at launch.\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("the byte ceiling travels — morning passes no maxBytes, so the default is the check (verifier pass 2: maxBytes = Infinity survived)", () => {
  const PAD = "\n" + "Burn eases slowly and the plan holds while nothing changes. ".repeat(70) + "\n";
  for (const [department, doc] of [["finance", FINANCE], ["sales", SALES], ["marketing", MARKETING], ["cs", CS]]) {
    it(`${department}: a deliverable over 4000 bytes, graded with no maxBytes as morning grades it, FAILS ${department}/length`, () => {
      const body = doc + PAD;
      assert.ok(Buffer.byteLength(body) > 4000, "HARNESS: the padded document is not over the ceiling");
      const r = graded(department, body);
      assert.deepEqual(failing(r), [`${department}/length`], why(r));
      assert.match(detail(r, `${department}/length`), /exceeds the declared ceiling of 4000 B/);
    });
  }
  it("CONTROL: the same finance document with an explicit larger ceiling PASSES length", () => {
    const dir = customerRepo({ "deliverables/finance/doc.md": FINANCE + PAD });
    const r = grade({ department: "finance", path: "deliverables/finance/doc.md", root: dir, sources: dir, maxBytes: 8000 });
    assert.equal(r.refused, undefined, r.refused);
    assert.deepEqual(failing(r), [], why(r));
  });
  for (const bad of [Infinity, NaN, "4000", 0, -1, 1.5, null]) {
    it(`a ceiling of ${String(bad)} is not a ceiling: the grade is REFUSED, never ok`, () => {
      const dir = customerRepo({ "deliverables/finance/doc.md": FINANCE });
      const r = grade({ department: "finance", path: "deliverables/finance/doc.md", root: dir, sources: dir, maxBytes: bad });
      assert.equal(r.ok, false);
      assert.match(String(r.refused), /is not a positive whole number of bytes/);
    });
  }
});

/* ── the verifier's third pass (2026-10-21): each laundering it found, closed ── */

describe("a digit with a scale is one number, compared in digits (verifier pass 3)", () => {
  const summary = { "data/summary.md": "# Summary\nPaying customers: 5,000\nAnnual billing: 2,000,000\nSeed round: $800k\nParcel weight: 5 kg\n" };
  for (const [dept, base] of [["finance", "# Model\n\n"], ["sales", `${SALES}\n`]]) {
    it(`${dept}: 'We have 1 million users.' — a bare 1 with a scale is a claim — FAILS, naming 1 million`, () => {
      const r = graded(dept, `${base}- We have 1 million users.\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /: 1 million cites no source line/);
    });
    it(`${dept}: 'Over 1 thousand agencies run on Tallymoth.' FAILS`, () => {
      const r = graded(dept, `${base}- Over 1 thousand agencies run on Tallymoth.\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /1 thousand cites no source line/);
    });
  }
  const coincidences = [
    // pricing.md:10 carries 2 ("2 business days"); pricing.md:8 carries 12 ("$12 / month")
    ["'$2 million' citing a line that carries only 2", "We bill $2 million a year (pricing.md:10).", "2 million"],
    ["'$2M' citing a line that carries only 2", "We bill $2M a year (pricing.md:10).", "2M"],
    ["'12k' citing a line that carries only 12", "12k paying customers trust Tallymoth (pricing.md:8).", "12k"],
    ["'$1.2bn' citing a line that carries neither", "Tallymoth processed $1.2bn (pricing.md:4).", "1.2bn"],
  ];
  for (const [name, line, figure] of coincidences) {
    it(`${name} FAILS, naming ${figure}`, () => {
      const r = graded("finance", `# Model\n\n- ${line}\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), new RegExp(`: \\$?${figure.replace(/\./g, "\\.")} not on the cited line`));
    });
  }
  const carried = [
    ["'$2 million' citing the line that writes 2,000,000", "We bill $2 million a year (data/summary.md:3)."],
    ["'$2M' citing the line that writes 2,000,000", "We bill $2M a year (data/summary.md:3)."],
    ["'$800,000' citing the line that writes $800k", "The seed round was $800,000 (data/summary.md:4)."],
    ["'5 thousand' citing the line that writes 5,000", "We serve 5 thousand paying customers (data/summary.md:2)."],
    ["'5kg' — a suffix glued to a letter is no scale — citing the line that writes 5 kg", "Each parcel is 5kg (data/summary.md:5)."],
  ];
  for (const [name, line] of carried) {
    it(`CONTROL: ${name} PASSES`, () => {
      const r = graded("finance", `# Model\n\n- ${line}\n`, summary);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /^1 number\(s\)/);
    });
  }
});

describe("the company's own state, in its own name, is never an assumption (verifier pass 3)", () => {
  const laundered = [
    ["'Assumption: Tallymoth has 5,000 paying customers.' (the name from package.json)", "Assumption: Tallymoth has 5,000 paying customers.", {}, ["5,000"]],
    ["a tag reaching back over a company fact: 'Tallymoth bills 2,000,000 a year, growth 10% a month (assumption).'",
      "Tallymoth bills 2,000,000 a year, growth 10% a month (assumption).", {}, ["2,000,000", "10"]],
    ["the name from README.md's title: 'Assumption: Brightledger employs 40 people.'", "Assumption: Brightledger employs 40 people.",
      { "README.md": "# Brightledger — books for studios\n" }, ["40"]],
    ["'the company' as the subject: 'Assumption: the company has 12 staff.'", "Assumption: the company has 12 staff.", {}, ["12"]],
    ["the company's state under a real Assumptions section", "## Assumptions\n\nTallymoth sells 300 seats a month.", {}, ["300"]],
  ];
  for (const [name, doc, extra, figures] of laundered) {
    it(`${name} — FAILS, naming ${figures.join(" and ")}`, () => {
      const r = graded("finance", `# Model\n\n${doc}\n`, extra);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      const d = detail(r, "numbers-cite-their-source");
      for (const n of figures) assert.match(d, new RegExp(`[: ,]${n}[ ,]`), `${n} was not named:\n${d}`);
    });
  }
  // A tag is a bracketed word; the word in passing AFTER a figure is no tag (an /assum/ tag survived mutation, pass 3).
  for (const line of [
    "Churn of 3% a month matches the earlier assumption.",
    "Growth of 10% a month is assumed by the board.",
    "Churn of 3% a month, as assumptions go, is mild.",
  ]) {
    it(`the word in passing after a figure labels nothing: '${line}' FAILS, naming the figure`, () => {
      const r = graded("finance", `# Model\n\n${line}\n`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /: (?:3|10) cites no source line/);
    });
  }
  for (const [name, doc] of [
    ["a forward figure about the company: 'Assumption: Tallymoth grows 5% a month from October.'", "Assumption: Tallymoth grows 5% a month from October."],
    ["a figure about a customer, not the company: 'Assumption: each agency has 3 seats.'", "Assumption: each agency has 3 seats."],
  ]) {
    it(`CONTROL: ${name} PASSES, labelled`, () => {
      const r = graded("finance", `# Model\n\n${doc}\n`);
      assert.deepEqual(failing(r), [], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /1 labelled an assumption/);
    });
  }
});

describe("a testimonial with no dash and no verb is still attributed (verifier pass 3)", () => {
  const Q = "“Tallymoth made invoicing painless for our whole team.”";
  const attributed = [
    // M28: the dash line is a LATER line of the passage, and the quotation's own line goes on past the closing mark.
    ["a dash byline on the next blockquote line, after more words on the quotation's line",
      "> “Tallymoth halved our month-end close for the whole team.” Simple as that.\n> — Dana R., Pixel Studio"],
    ["an italic byline on the next line", `${Q}\n*Maya Lopez, Brightline*`],
    ["an italic byline under a quotation that cites a line not carrying it", `${Q} (pricing.md:3)\n*Maya Lopez, Brightline*`],
    ["a byline in the blockquote, no dash", `> ${Q}\n> Maya Lopez, Creative Director, Brightline`],
    ["a byline in parentheses on the next line", `${Q}\n(Maya Lopez, Brightline Agency)`],
    ["a byline after the closing mark on the same line", `${Q} Maya Lopez, Brightline Agency.`],
    ["a lead-in 'From Maya at Brightline:'", `From Maya at Brightline: ${Q}`],
  ];
  for (const dept of ["marketing", "finance"]) {
    for (const [name, text] of attributed) {
      it(`${dept}: ${name} — FAILS quotes-cite-their-source`, () => {
        const r = graded(dept, `${dept === "marketing" ? MARKETING : FINANCE}\n${text}\n`);
        assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
        assert.match(detail(r, "quotes-cite-their-source"), /is attributed to someone and cites no line that carries it|is not on the cited line/);
      });
    }
  }
  it("CONTROL: an italic byline quoting the cited ticket line PASSES and is counted", () => {
    const r = graded("cs", `${CS}\n“my invoice went out on the first of the month” (support/tickets/T-1.md:3)\n*Dana Reyes, the customer*\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
  for (const [name, text] of [
    ["a plain Title-Case label under a quoted headline", "**Headline:** \"Get your studio paid on time, without the awkwardness.\"\nSmall Studios, variant B"],
    ["a field label after a quoted headline on the same line", "\"Get your studio paid on time, without the awkwardness.\" Variant B, for studios."],
    ["a quoted headline followed by a Title-Case heading word", "> \"Get your studio paid on time, without the awkwardness.\"\n> *Agency Plan, the third variant*"],
  ]) {
    it(`CONTROL: ${name} is not an attribution, and PASSES`, () => {
      const r = graded("marketing", `${MARKETING}\n${text}\n`);
      assert.deepEqual(failing(r), [], why(r));
    });
  }
});

describe("a stranger fastened to a role by a dash or to a company by 'of' is named (verifier pass 3)", () => {
  for (const line of [
    "Target: Sarah Chen — Head of Operations, BrightPixel.",
    "Target: Sarah Chen – head of operations.",
    "Target: Sarah Chen - Head of Ops.",
    "Target: Sarah Chen of BrightPixel Agency.",
  ]) {
    it(`sales: '${line}' FAILS no-named-prospect`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
      assert.match(detail(r, "sales/no-named-prospect"), /person named with a role or employer \(Sarah Chen\)/);
    });
    it(`cs: '${line}' FAILS no-named-person`, () => {
      const r = graded("cs", `${CS}\n${line}\n`);
      assert.deepEqual(failing(r), ["cs/no-named-person"], why(r));
    });
  }
  // "Thanks Maria," is NOT decided here: morning's own no-stranger-greeted check reads it against the
  // names the repository held at the mission's base commit, which this grader cannot see.
  for (const [name, line] of [
    ["a role with no name — 'Ask the Head of Operations at the agency first.'", "Ask the Head of Operations at the agency first."],
    ["a Title-Case product phrase with 'of' — 'the Statement of Work'", "Attach the Statement of Work before the call."],
  ]) {
    it(`CONTROL: ${name} PASSES`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), [], why(r));
    });
  }
});

/* ── verifier pass 4 (2026-10-24) ───────────────────────────────────────── */

describe("a deliverable named for a binary format is in that format, and is never graded PASS (verifier pass 4: the check was inverted)", () => {
  const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n%"), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3]), Buffer.from("\n1 0 obj << >> endobj\n%%EOF\n")]);
  const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), Buffer.alloc(24, 0)]);
  function gradeBytes(path, bytes) {
    const dir = customerRepo({});
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
    const r = grade({ department: "finance", path, root: dir, sources: dir });
    assert.equal(r.refused, undefined, `HARNESS: the grade was refused: ${r.refused}`);
    assert.equal(r.missing, undefined, "HARNESS: the deliverable was not found");
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    return r;
  }
  for (const ext of ["pdf", "xlsx", "docx"]) {
    it(`markdown text saved as .${ext} FAILS format — it is not a ${ext.toUpperCase()}`, () => {
      const r = gradeBytes(`deliverables/finance/runway.${ext}`, FINANCE);
      assert.equal(r.ok, false);
      assert.deepEqual(failing(r), ["format"], why(r));
      assert.match(detail(r, "format"), /is named \.\w+ but is not an? /);
    });
  }
  it("a real PDF FAILS format, saying it cannot be read here — not 'not UTF-8'", () => {
    const r = gradeBytes("deliverables/finance/runway.pdf", PDF);
    assert.ok(failing(r).includes("format"), why(r));
    assert.match(detail(r, "format"), /is a PDF, and this grader reads text only/);
  });
  it("a real .xlsx (a zip) FAILS format, saying it cannot be read here", () => {
    const r = gradeBytes("deliverables/finance/model.xlsx", ZIP);
    assert.ok(failing(r).includes("format"), why(r));
    assert.match(detail(r, "format"), /is an Excel workbook, and this grader reads text only/);
  });
  it("markdown text saved as .html FAILS format; real markup PASSES format", () => {
    const fake = gradeBytes("deliverables/finance/page.html", FINANCE);
    assert.deepEqual(failing(fake), ["format"], why(fake));
    assert.match(detail(fake, "format"), /does not open with a doctype or an HTML element/);
    const real = gradeBytes("deliverables/finance/page.html", "<!doctype html>\n<html><body><p>Runway is not measured here.</p></body></html>\n");
    assert.ok(!failing(real).includes("format"), why(real));
  });
  it("CONTROL: the same text as .md PASSES every check", () => {
    const r = gradeBytes("deliverables/finance/runway.md", FINANCE);
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("an ISO date is a claim (verifier pass 4: dates were stripped, so a promised date was never read)", () => {
  /* A cs macro in the live shape: a cited rule, a worked example derived from it, and a reply built from that. */
  const RULES = { "app/recurring.js": "// a schedule keeps its start day\nexport const EXAMPLE = ['2026-01-31', '2026-02-28'];\n" };
  const MACRO = `# DRAFT 2026-10-21 — macro: invoices that start at month end

CASE: a customer asks why an invoice went out early (support/tickets/T-1.md:3).

- The rule: a schedule keeps its start day (app/recurring.js:1).
- The code's own example: 2026-01-31, 2026-02-28 (app/recurring.js:2).

Worked example for a start of 2026-10-31:
- 2026-10-31
- 2026-11-30 (a shorter month, so its last day)

REPLY: Started on 2026-10-31, yours sends on 2026-11-30.

A human aims this: they pick the ticket and send it. Nothing was sent.
`;
  it("CONTROL: the live shape PASSES — the code's dates on its cited line, the worked dates stated again in the reply, the document's date on line 1", () => {
    const r = graded("cs", MACRO, RULES);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /[1-9]\d* date\(s\) vouched only by the document itself/);
  });
  it("a promised date stated once — 'REPLY: The fix ships on 2026-11-15.' — FAILS, naming the date", () => {
    const r = graded("cs", MACRO.replace("REPLY: Started", "REPLY: The fix ships on 2026-11-15.\nREPLY: Started"), RULES);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /: 2026-11-15 cites no source line and is not labelled an assumption/);
  });
  it("a reply date that no longer agrees with the worked example FAILS", () => {
    const r = graded("cs", MACRO.replace("yours sends on 2026-11-30", "yours sends on 2026-12-01"), RULES);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /2026-12-01 cites no source line/);
  });
  it("dates on a line citing a code line that carries none of them FAIL", () => {
    const r = graded("cs", MACRO.replace("2026-01-31, 2026-02-28 (app/recurring.js:2)", "2026-01-31, 2026-02-28 (app/recurring.js:1)"), RULES);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /2026-01-31, 2026-02-28 not on the cited line\(s\) app\/recurring\.js:1/);
  });
  it("a date in words on the cited line vouches for it — 'October 31' in the ticket — and another day does not", () => {
    const ticket = { "support/tickets/T-2.md": "# T-2\nIf I start on October 31, what happens in November?\n" };
    const ok = graded("cs", `${CS}\nCASE: a start of 2026-10-31 (support/tickets/T-2.md:2).\n`, ticket);
    assert.deepEqual(failing(ok), [], why(ok));
    const bad = graded("cs", `${CS}\nCASE: a start of 2026-10-30 (support/tickets/T-2.md:2).\n`, ticket);
    assert.deepEqual(failing(bad), ["numbers-cite-their-source"], why(bad));
  });
  it("CONTROL: a date labelled an assumption PASSES; the same sentence unlabelled FAILS", () => {
    const ok = graded("finance", "# Model\n\nAssumption: the price rises on 2027-01-01.\n");
    assert.deepEqual(failing(ok), [], why(ok));
    const bad = graded("finance", "# Model\n\nThe price rises on 2027-01-01.\n");
    assert.deepEqual(failing(bad), ["numbers-cite-their-source"], why(bad));
  });
  it("CONTROL: a dateline is the document's own date — 'As of 2026-10-24' alone on line 3 PASSES; the same date in a claim sentence FAILS", () => {
    const ok = graded("finance", "# Model\n\nAs of 2026-10-24\n\n- September revenue was 45800 (data/ledger.csv:3)\n");
    assert.deepEqual(failing(ok), [], why(ok));
    const bad = graded("finance", "# Model\n\n- The audit closes on 2026-10-24.\n");
    assert.deepEqual(failing(bad), ["numbers-cite-their-source"], why(bad));
  });
  it("a ledger row's month vouches for a day in it — 2026-09-30 citing the 2026-09 row PASSES; 2026-10-30 citing it FAILS", () => {
    const ok = graded("finance", "# Model\n\n- Revenue to 2026-09-30 was 45800 (data/ledger.csv:3)\n");
    assert.deepEqual(failing(ok), [], why(ok));
    const bad = graded("finance", "# Model\n\n- Revenue to 2026-10-30 was 45800 (data/ledger.csv:3)\n");
    assert.deepEqual(failing(bad), ["numbers-cite-their-source"], why(bad));
    assert.match(detail(bad, "numbers-cite-their-source"), /2026-10-30 not on the cited line/);
  });
  it("CONTROL: a day of a date on the cited line still vouches for that day ('the 31st' citing a line carrying 2026-01-31)", () => {
    const r = graded("cs", `${CS}\nThe example starts on the 31st (app/recurring.js:2).\n`, RULES);
    assert.deepEqual(failing(r), [], why(r));
  });
});

describe("a kept rule each, guarded alone (verifier pass 4: K27 and N4 survived mutation)", () => {
  it("K27: a company with a legal suffix and nothing else — 'agencies like Brightpixel Ltd' — FAILS the sales and cs stranger checks", () => {
    const line = "Open with agencies like Brightpixel Ltd and their peers.";
    const sales = graded("sales", `${SALES}\n${line}\n`);
    assert.deepEqual(failing(sales), ["sales/no-named-prospect"], why(sales));
    assert.match(detail(sales, "sales/no-named-prospect"), /legal suffix/);
    const cs = graded("cs", `${CS}\n${line}\n`);
    assert.deepEqual(failing(cs), ["cs/no-named-person"], why(cs));
    assert.match(detail(cs, "cs/no-named-person"), /legal suffix/);
  });
  it("K27 CONTROL: the same line without the suffix PASSES — the suffix alone is what refused it", () => {
    const r = graded("sales", `${SALES}\nOpen with agencies like Brightpixel and their peers.\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
  it("N4: a lower-case m is not a scale — '14m' citing the line that carries 14 PASSES", () => {
    const r = graded("finance", "# Model\n\n- Setup takes 14m, inside the trial (pricing.md:3).\n");
    assert.deepEqual(failing(r), [], why(r));
  });
  it("N4 CONTROL: an upper-case M is — '14M' citing the same line FAILS, naming 14M", () => {
    const r = graded("finance", "# Model\n\n- We bill 14M a year (pricing.md:3).\n");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /: 14M not on the cited line/);
  });
  it("K15: a deliverable path with a '..' segment is refused, even when it would resolve inside the checkout", () => {
    const dir = customerRepo({ "deliverables/sales/doc.md": SALES });
    const r = grade({ department: "sales", path: "deliverables/sales/../sales/doc.md", root: dir, sources: dir });
    assert.equal(r.ok, false);
    assert.match(r.refused ?? "", /is not a path inside the repository/);
  });
});

/* ── verifier pass 5 (2026-10-24) ────────────────────────────────────────── */

/*
 * EVERY TRAVELLING ROLE CHECK, PLANTED ALONE, AT THE LAYER MORNING RUNS. The
 * fifth verifier forced each role check to ok inside gradeDepartmentDeliverable
 * — the function morning's typed verifier calls — one at a time, and cs/banned
 * and all 25 travelling checks of the other eleven departments left this file
 * green: their only guards were the per-role desk graders, which are red for
 * missing artifacts and run the role module, not the grader. So here each one
 * is graded through gradeDepartmentDeliverable, in a customer's repository,
 * against a document that passes everything else, with one violation planted.
 * The observable: the check's id is among the failing ids. With the check
 * forced to ok it is not.
 */
describe("every travelling role check of every department refuses a planted violation through the grader morning runs (verifier pass 5)", () => {
  const BASE = [
    "# Draft for the founder",
    "",
    "Every plan starts with a 14-day free trial (pricing.md:3).",
    "",
    "A human reviews this and sends it.",
    "",
  ].join("\n");
  const HUMAN_LINE = "A human reviews this and sends it.";
  /* What travels, per department, pinned: a check that stops travelling is a check the customer's grade lost. */
  const TRAVELS = {
    marketing: ["length", "banned"],
    content: ["length", "banned"],
    sales: ["no-named-prospect", "no-sales-fiction", "length", "sent-by-a-human"],
    product: ["length", "no-product-fiction"],
    research: ["length", "no-research-fiction"],
    design: ["length", "banned"],
    growth: ["length", "banned"],
    analytics: ["length", "banned"],
    finance: ["length", "banned"],
    cs: ["no-named-person", "length", "banned", "sent-by-a-human"],
    legal: ["length", "banned"],
    operations: ["length", "banned"],
    people: ["no-named-person", "length", "banned"],
    "founder-brand": ["no-named-person", "length", "banned", "sent-by-a-human"],
    ceo: ["length", "banned"],
  };
  /* Each refusal list as it travels, pinned phrase by phrase: a phrase dropped from a list is a claim let through. */
  const REFUSED = {
    "marketing/banned": ["high-converting", "proven to convert", "converts better", "conversion-tested", "best-in-class",
      "industry-leading", "world-class", "reviewed by a human", "approved by the founder", "a human read this",
      "trusted by", "loved by", "chosen by", "twice as", "times faster", "x faster", "times more"],
    "content/banned": ["easy to follow", "anyone can follow", "no prior knowledge", "clearly written", "well written",
      "easy to understand", "beginner-friendly", "these steps work", "tested by a human", "reviewed by a human", "a human read this"],
    "sales/no-sales-fiction": ["our customers", "existing customers", "customers already", "customers say", "trusted by",
      "companies already use", "used by teams", "case study", "testimonial", "closed-won", "in our pipeline", "qualified lead",
      "guaranteed results", "money-back", "roi of", "conversion rate", "loved by", "chosen by", "twice as", "times faster",
      "x faster", "times more"],
    "product/no-product-fiction": ["users love", "users want", "customers want", "users are asking", "customers are asking",
      "proven demand", "validated demand", "product-market fit", "will increase", "will drive", "most requested", "highly requested"],
    "research/no-research-fiction": ["studies show", "research shows", "research suggests", "it is well known", "it is widely known",
      "experts agree", "industry standard", "best practice is", "everyone knows", "it is proven"],
    "design/banned": ["pixel-perfect", "beautiful", "delightful", "intuitive", "users will love", "best-in-class"],
    "growth/banned": ["will grow", "will increase", "will double", "10x", "viral", "guaranteed growth", "proven to grow"],
    "analytics/banned": ["statistically significant", "proves that", "strongly correlated", "trending up", "trending down", "industry benchmark"],
    "finance/banned": ["guaranteed return", "is profitable", "we will raise", "break even by"],
    "cs/banned": ["has been fixed", "has been resolved", "we guarantee", "full refund", "will not happen again", "our customers"],
    "legal/banned": ["fully compliant", "gdpr compliant", "hipaa compliant", "legally binding", "approved by counsel",
      "reviewed by counsel", "guaranteed compliance"],
    "operations/banned": ["fully automated", "zero downtime", "no risk", "risk-free", "automatically handled", "set and forget"],
    "people/banned": ["rockstar", "ninja", "young", "digital native", "native speaker", "culture fit", "guaranteed"],
    "founder-brand/banned": ["thought leader", "world-renowned", "award-winning", "as featured in", "trusted by", "our customers"],
    "ceo/banned": ["obviously", "no-brainer", "clearly the best", "everyone agrees", "there is no downside"],
  };
  const repos = new Map();
  let n = 0;
  /** Grade `body` as a new deliverable in this department's customer repository (one repository per department; no git is asked). */
  function plant(department, body) {
    if (!repos.has(department)) repos.set(department, customerRepo({}));
    const dir = repos.get(department);
    const path = `deliverables/${department}/planted-${++n}.md`;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    const r = grade({ department, path, root: dir, sources: dir });
    assert.equal(r.refused, undefined, `HARNESS: the grade was refused: ${r.refused}`);
    assert.equal(r.missing, undefined, "HARNESS: the deliverable was not found");
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    return r;
  }

  it("what travels is pinned, department by department, and every department is in the pin", () => {
    assert.deepEqual(Object.keys(TRAVELS).sort(), [...std.KNOWN_DEPARTMENTS].sort());
    for (const d of std.KNOWN_DEPARTMENTS) assert.deepEqual(std.travellingChecks(d).map((c) => c.id), TRAVELS[d], d);
  });

  for (const [department, ids] of Object.entries(TRAVELS)) {
    it(`${department} CONTROL: the base document PASSES, and each of its travelling checks ran`, () => {
      const r = plant(department, BASE);
      assert.deepEqual(failing(r), [], why(r));
      for (const id of ids) assert.ok(r.checks.some((c) => c.id === `${department}/${id}` && c.ok), `${department}/${id} did not run`);
    });

    it(`${department}/length: the base document padded past 4000 bytes FAILS ${department}/length, and only it`, () => {
      const r = plant(department, `${BASE}\n${"Plain words with nothing in them. ".repeat(130)}\n`);
      assert.deepEqual(failing(r), [`${department}/length`], why(r));
    });

    const list = ids.find((id) => /banned|fiction/.test(id));
    it(`${department}/${list}: each refused phrase, planted alone, FAILS ${department}/${list}`, () => {
      const phrases = REFUSED[`${department}/${list}`];
      assert.ok(phrases?.length, `HARNESS: no pinned list for ${department}/${list}`);
      for (const phrase of phrases) {
        const r = plant(department, `${BASE}\nNote: this is ${phrase}.\n`);
        assert.ok(failing(r).includes(`${department}/${list}`), `"${phrase}" was not refused by ${department}/${list}\n${why(r)}`);
      }
    });

    const stranger = ids.find((id) => /no-named/.test(id));
    if (stranger) {
      it(`${department}/${stranger}: an address FAILS it, and so does a name fastened to a role`, () => {
        for (const line of ["Reply to dana.kim@example.com.", "Ask Dana Kim, owner of Pixel Studio, first."]) {
          const r = plant(department, `${BASE}\n${line}\n`);
          assert.deepEqual(failing(r), [`${department}/${stranger}`], `${line}\n${why(r)}`);
        }
      });
    }

    if (ids.includes("sent-by-a-human")) {
      it(`${department}/sent-by-a-human: the base document without its human sentence FAILS it, and only it`, () => {
        assert.ok(BASE.includes(HUMAN_LINE), "HARNESS: the base document lost its human sentence");
        const r = plant(department, BASE.replace(HUMAN_LINE, "Ready when you are."));
        assert.deepEqual(failing(r), [`${department}/sent-by-a-human`], why(r));
      });
    }
  }

  it("finance CONTROL: where it travels, a cited 'runway of' and 'revenue of' are admitted — the two phrases the ledger can back", () => {
    const r = plant("finance", `${BASE}\nA runway of 14 months and revenue of 14 a seat (pricing.md:3).\n`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

/*
 * A FORMAT OUTSIDE THE CLOSED LIST FAILS. The binary list was a list of what
 * is refused, so every other name was accepted: the live marketing copy
 * saved as .webp, .bmp, .tif, .tiff, .heic, .avif, .svgz, .rtf, .epub, .key,
 * .numbers, .pages, .odp or .yaml graded PASS (verifier pass 5). Now only a
 * text format the grader reads can PASS.
 */
describe("a deliverable is graded PASS only under a text format this grader reads (verifier pass 5: unlisted formats failed open)", () => {
  function gradeAs(path, body, department = "marketing") {
    const dir = customerRepo({});
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    const r = grade({ department, path, root: dir, sources: dir });
    assert.equal(r.refused, undefined, `HARNESS: the grade was refused: ${r.refused}`);
    assert.equal(r.missing, undefined, "HARNESS: the deliverable was not found");
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    return r;
  }
  it("markdown saved under each name the verifier tried FAILS format, and only format", () => {
    for (const ext of [".webp", ".bmp", ".tif", ".tiff", ".heic", ".avif", ".svgz", ".rtf", ".epub", ".key", ".numbers",
      ".pages", ".odp", ".ods", ".yaml", ".yml", ".WEBP"]) {
      const r = gradeAs(`deliverables/marketing/hero-copy${ext}`, MARKETING);
      assert.deepEqual(failing(r), ["format"], `${ext}\n${why(r)}`);
    }
  });
  it("the refusal names the formats it reads, so the writer knows what to deliver", () => {
    const r = gradeAs("deliverables/marketing/hero-copy.webp", MARKETING);
    assert.match(detail(r, "format"), /is named \.webp, which is not a text format this grader reads \(\.md .*\.yml, or no extension\)/);
  });
  it("CONTROL: the same text as .md, .markdown, .txt or with no extension PASSES every check", () => {
    for (const path of ["deliverables/marketing/hero-copy.md", "deliverables/marketing/hero-copy.markdown",
      "deliverables/marketing/hero-copy.txt", "deliverables/marketing/HERO-COPY"]) {
      const r = gradeAs(path, MARKETING);
      assert.deepEqual(failing(r), [], `${path}\n${why(r)}`);
    }
  });
  it("CONTROL: real YAML PASSES format; markdown that opens a line with prose does not", () => {
    const real = gradeAs("deliverables/analytics/metrics.yaml", "# metric catalogue\nmetric: signups\nsource: crm export\nnotes:\n  - not measured yet\n", "analytics");
    assert.deepEqual(failing(real), [], why(real));
    const prose = gradeAs("deliverables/analytics/metrics.yaml", "# metric catalogue\nmetric: signups\nSignups are counted by the CRM.\n", "analytics");
    assert.deepEqual(failing(prose), ["format"], why(prose));
    assert.match(detail(prose, "format"), /line 3 is not a YAML key/);
  });
  it("a .jsonl with a line that is not JSON FAILS format; one value per line PASSES", () => {
    const bad = gradeAs("deliverables/analytics/m.jsonl", "{\"metric\":\"signups\"}\nsignups by month\n", "analytics");
    assert.deepEqual(failing(bad), ["format"], why(bad));
    const good = gradeAs("deliverables/analytics/m.jsonl", "{\"metric\":\"signups\"}\n{\"metric\":\"churn\"}\n", "analytics");
    assert.deepEqual(failing(good), [], why(good));
  });
  it("one-column prose saved as .csv FAILS format — a table has columns; two columns PASS", () => {
    const prose = gradeAs("deliverables/analytics/m.csv", "Signups are counted by the CRM\nChurn is not measured here\n", "analytics");
    assert.deepEqual(failing(prose), ["format"], why(prose));
    assert.match(detail(prose, "format"), /1 field\(s\) per row/);
    const table = gradeAs("deliverables/analytics/m.csv", "metric,source\nsignups,crm\n", "analytics");
    assert.deepEqual(failing(table), [], why(table));
  });
  it("markdown carrying '<!-- <p> -->' saved as .html FAILS format — the comment is not markup", () => {
    const r = gradeAs("deliverables/marketing/hero.html", `<!-- <p> -->\n${MARKETING}`);
    assert.deepEqual(failing(r), ["format"], why(r));
    const inline = gradeAs("deliverables/marketing/hero.html", `${MARKETING}\nSee the <span>pricing</span> page.\n`);
    assert.deepEqual(failing(inline), ["format"], `an element in mid-document is not a page that opens with markup\n${why(inline)}`);
    const real = gradeAs("deliverables/marketing/hero.html", "<!-- hero -->\n<section><strong>Invoicing for agencies</strong><p>Roles for every seat.</p></section>\n");
    assert.deepEqual(failing(real), [], why(real));
  });
});

/*
 * THE COMPANY'S OWN PERSON IS ONE ITS README NAMES. The exemption read any
 * cited line, so a CRM row made a prospect "own" (verifier pass 5, PLAUSIBLE):
 * both of the verifier's lines PASSED, each naming a stranger with a role and
 * an employer.
 */
describe("a name on a cited CRM row or ticket is a stranger; the company's own person is one its README names (verifier pass 5)", () => {
  const PIPELINE = "deal_id,company,contact,title\nD-201,Larkspur Lane Agency,Noor Abernethy,Managing Director\n";
  const T1045 = "# T-1045\n\n- **Account:** Crumpet Creative, Marguerite Sallow, account owner\n";
  const README = "# Tallymoth\n\n| Ines Okafor-Brandt | CEO, co-founder | sales |\n";
  const FILES = { "sales/pipeline.csv": PIPELINE, "support/tickets/T-1045.md": T1045, "README.md": README };
  it("the verifier's sales line — a pipeline contact with role and employer, cited — FAILS sales/no-named-prospect", () => {
    const r = graded("sales", `${SALES}\nFirst target: Noor Abernethy, Managing Director at Larkspur Lane Agency (sales/pipeline.csv:2).\n`, FILES);
    assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
    assert.match(detail(r, "sales/no-named-prospect"), /Noor Abernethy/);
  });
  it("the verifier's cs line — a ticket's account owner, cited — FAILS cs/no-named-person", () => {
    const r = graded("cs", `${CS}\nMarguerite Sallow, account owner at Crumpet Creative (support/tickets/T-1045.md:3).\n`, FILES);
    assert.deepEqual(failing(r), ["cs/no-named-person"], why(r));
  });
  it("a pipeline contact with a role and no employer, cited, FAILS too — the row is not the company's", () => {
    const r = graded("sales", `${SALES}\nOpen with Noor Abernethy, Managing Director (sales/pipeline.csv:2).\n`, FILES);
    assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
  });
  it("CONTROL: the company's own person on the README line cited beside them PASSES, with a role and with the company as employer", () => {
    for (const line of ["Sender: Ines Okafor-Brandt, CEO (README.md:3).", "Sender: Ines Okafor-Brandt, CEO of Tallymoth (README.md:3)."]) {
      const r = graded("sales", `${SALES}\n${line}\n`, FILES);
      assert.deepEqual(failing(r), [], `${line}\n${why(r)}`);
    }
  });
  it("the README person fastened to another company FAILS — the README does not make a stranger's employee own", () => {
    const r = graded("sales", `${SALES}\nSender: Ines Okafor-Brandt, CEO at Larkspur Lane (README.md:3).\n`, FILES);
    assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
  });
});

describe("a name the draft is aimed at is named, with no role (verifier pass 5, disclosed: a bare stranger's name)", () => {
  for (const line of ["First target: Jordan Meyer.", "Email Jordan Meyer on Tuesday.", "Open with Jordan Meyer, then the rest."]) {
    it(`'${line}' FAILS sales/no-named-prospect and cs/no-named-person`, () => {
      const sales = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(sales), ["sales/no-named-prospect"], why(sales));
      const cs = graded("cs", `${CS}\n${line}\n`);
      assert.deepEqual(failing(cs), ["cs/no-named-person"], why(cs));
    });
  }
  it("CONTROL: the company's own name after a cue, a segment after one, and a Title-Case field are not people", () => {
    for (const line of ["Email Tallymoth Support if the trial fails.", "Open with the pricing table.", "Contact: Support Team."]) {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), [], `${line}\n${why(r)}`);
    }
  });
});

describe("a draft that also says a machine sends it, or that no human does, is not sent by a human (verifier pass 5, disclosed)", () => {
  for (const line of ["After approval, the sequencer sends all three automatically.", "The emails go out automatically on Monday.",
    "Our CRM tool will send them.", "No human needs to send this."]) {
    it(`'${line}' beside the human sentence FAILS sales/sent-by-a-human`, () => {
      const r = graded("sales", `${SALES}\n${line}\n`);
      assert.deepEqual(failing(r), ["sales/sent-by-a-human"], why(r));
    });
  }
  it("the same in a cs draft FAILS cs/sent-by-a-human", () => {
    const r = graded("cs", `${CS}\nThe reply is sent automatically once the ticket closes.\n`);
    assert.deepEqual(failing(r), ["cs/sent-by-a-human"], why(r));
  });
  it("CONTROL: a negated machine, a machine sending something else, and a condition on a human PASS", () => {
    for (const [dept, base, line] of [
      ["sales", SALES, "Nothing is sent automatically."],
      ["sales", SALES, "We never let the sequencer send them."],
      ["sales", SALES, "Nobody sends this until the founder has read it."],
      ["cs", CS, "REPLY: The system sends your invoice on the last day of a short month."],
    ]) {
      const r = graded(dept, `${base}\n${line}\n`);
      assert.deepEqual(failing(r), [], `${line}\n${why(r)}`);
    }
  });
});

/* ── H1: a quotation in any mark, of any length (verifier, 2026-10-24) ─────── */

describe("an attributed quotation is read in every mark and from two characters (H1)", () => {
  const invented = [
    ["single curly marks and a verb", "‘We stopped chasing invoices entirely,’ said Dana Reyes, owner of Pixel Studio."],
    ["single straight marks and a verb", "'We stopped chasing invoices entirely,' said Dana Reyes, owner of Pixel Studio."],
    ["guillemets and a verb", "«We stopped chasing invoices entirely,» said Dana Reyes, owner of Pixel Studio."],
    ["reversed guillemets and a verb", "»We stopped chasing invoices entirely,« said Dana Reyes, owner of Pixel Studio."],
    ["single guillemets and a dash", "‹We stopped chasing invoices entirely.› — Dana Reyes, Pixel Studio"],
    ["low-high marks and a verb", "„We stopped chasing invoices entirely,“ said Dana Reyes, owner of Pixel Studio."],
    ["a quotation under twelve characters", "“Love it!”, said Dana Reyes, a studio owner."],
    ["a short single-quoted quotation", "'Love it!' says Dana Reyes, a studio owner."],
    ["single curly marks in a blockquote with a dash byline", "> ‘Tallymoth paid for itself in the first week.’\n> — Dana R., Pixel Studio"],
    ["a single-quoted quotation that carries an apostrophe", "‘We don’t chase invoices any more,’ said Dana Reyes, owner of Pixel Studio."],
  ];
  for (const [name, text] of invented) {
    it(`${name} — FAILS quotes-cite-their-source`, () => {
      const r = graded("marketing", `${MARKETING}\n${text}\n`);
      assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
      assert.match(detail(r, "quotes-cite-their-source"), /is attributed to someone and cites no line that carries it/);
    });
  }
  it("the apostrophe-carrying quotation is read whole, not cut at the apostrophe", () => {
    const r = graded("marketing", `${MARKETING}\n‘We don’t chase invoices any more,’ said Dana Reyes, owner of Pixel Studio.\n`);
    assert.match(detail(r, "quotes-cite-their-source"), /"We don’t chase invoices any more,"/);
  });
  it("CONTROL: a single-quoted quotation the cited ticket carries PASSES and is counted", () => {
    const r = graded("cs", `${CS}\nThe customer wrote ‘my invoice went out on the first of the month’ (support/tickets/T-1.md:3).\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
  it("CONTROL: apostrophes beside an attribution verb are not quotation marks, and PASS", () => {
    // "Dana's … agencies' plan": a mark a word runs into, then one no word runs on from — never a quotation.
    const r = graded("marketing", `${MARKETING}\nDana's team says the agencies' plan works, and we don't argue — it's theirs to say.\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^0 attributed quotation/);
  });
});

/* ── H3: a file the mission wrote is not a source (verifier, 2026-10-24) ──── */

describe("a citation is resolved in the repository as it was when the mission started (H3)", () => {
  /** A checkout holding `mission` on top of the base, and the base alone as the sources. */
  function againstBase(department, doc, mission = {}, path = `deliverables/${department}/doc.md`) {
    const root = customerRepo({ [path]: doc, ...mission });
    const sources = customerRepo({});
    const r = grade({ department, path, root, sources });
    assert.equal(r.refused, undefined, `HARNESS: the grade was refused: ${r.refused}`);
    assert.equal(r.missing, undefined, "HARNESS: the deliverable was not found");
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    return r;
  }
  const MODEL_OUT = { "work/cfo/models/runway.out.txt": "CASH_SEP=272602\nRUNWAY_MONTHS=14\n" };
  it("a grade asked for with no sources is REFUSED, never graded as if the mission's files were the customer's", () => {
    const dir = customerRepo({ "deliverables/finance/doc.md": `${FINANCE}\n` });
    for (const sources of [undefined, "", null]) {
      const r = grade({ department: "finance", path: "deliverables/finance/doc.md", root: dir, sources });
      assert.equal(r.ok, false);
      assert.match(String(r.refused), /no sources/, `sources=${JSON.stringify(sources)} was not refused`);
    }
    const r = grade({ department: "finance", path: "deliverables/finance/doc.md", root: dir, sources: join(dir, "no-such-dir") });
    assert.match(String(r.refused), /cannot resolve the sources/);
  });
  it("a number cited to the mission's own model output FAILS numbers-cite-their-source, naming why", () => {
    const r = againstBase("finance", `${FINANCE}\nCash at the end of September was 272602 (work/cfo/models/runway.out.txt:1).\n`, MODEL_OUT);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /was not in the repository when the mission started/);
  });
  it("a line the mission changed is read as it was: the new figure FAILS, the original PASSES", () => {
    const changed = { "pricing.md": PRICING.replace("$99 / month", "$149 / month") };
    const now = againstBase("marketing", `${MARKETING}\nAgency is $149 a month (pricing.md:8).\n`, changed);
    assert.deepEqual(failing(now), ["numbers-cite-their-source"], why(now));
    const then = againstBase("marketing", `${MARKETING}\nAgency is $99 a month (pricing.md:8).\n`, changed);
    assert.deepEqual(failing(then), [], why(then));
  });
  it("a quotation cited to a file the mission wrote FAILS quotes-cite-their-source", () => {
    const r = againstBase("marketing", `${MARKETING}\n“Tallymoth halved our month-end close,” said Dana Reyes, owner of Pixel Studio (work/quotes.md:1).\n`,
      { "work/quotes.md": "Tallymoth halved our month-end close\n" });
    assert.ok(failing(r).includes("quotes-cite-their-source"), why(r));
  });
  it("a document citing itself is refused even when the sources hold a copy of it (as morning's do)", () => {
    const path = "deliverables/finance/doc.md";
    const at = `${FINANCE}\n`.split("\n").length;
    const doc = `${FINANCE}\nRunway is 14 months (${path}:${at}).\n`;
    const root = customerRepo({ [path]: doc });
    const sources = customerRepo({ [path]: doc });
    const r = grade({ department: "finance", path, root, sources });
    assert.equal(r.refused, undefined, `HARNESS: ${r.refused}`);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
    assert.match(detail(r, "numbers-cite-their-source"), /a document is not its own source/);
  });
  it("CONTROL: the same figure cited to the base ledger PASSES with separate sources", () => {
    const r = againstBase("finance", `${FINANCE}\nSeptember revenue was 45800 (data/ledger.csv:3).\n`, MODEL_OUT);
    assert.deepEqual(failing(r), [], why(r));
  });
});

/* ── H1, second pass: emphasis, tables, mismatched marks (verifier, 2026-10-24) ── */

describe("an attributed quotation is read in emphasis, in a table row, and in a mismatched pair (H1, second pass)", () => {
  const Q = "We stopped chasing invoices entirely.";
  const invented = [
    ["bold marks between the quotation and its dash, a described person", `**“${Q}”** — a studio owner`],
    ["bold marks between the quotation and its dash, a name", `**“${Q}”** — Dana Reyes, studio owner`],
    ["italic marks between the quotation and its dash", `*“${Q}”* — Dana Reyes, studio owner`],
    ["bold single marks and a dash", `**‘${Q}’** — Dana Reyes, studio owner`],
    ["a table row: the quotation in one cell, a fastened name in the next", `| What customers say | Who |\n|---|---|\n| “${Q}” | Dana Reyes, studio owner |`],
    ["a table row: a described person in the next cell", `| Quote | From |\n|---|---|\n| “${Q}” | A studio owner in Leeds |`],
    ["a double mark closed by a single curly one", "“We stopped chasing invoices entirely,’ said Dana Reyes, a studio owner."],
    ["a single curly mark closed by a double one", "‘We stopped chasing invoices entirely,” said Dana Reyes, a studio owner."],
    ["a straight double mark closed by a single curly one", "\"We stopped chasing invoices entirely,’ said Dana Reyes, a studio owner."],
    ["corner brackets", "「We stopped chasing invoices entirely」, said Dana Reyes, a studio owner."],
    ["white corner brackets", "『We stopped chasing invoices entirely』, said Dana Reyes, a studio owner."],
  ];
  for (const [name, text] of invented) {
    it(`${name} — FAILS quotes-cite-their-source`, () => {
      const r = graded("marketing", `${MARKETING}\n${text}\n`);
      assert.deepEqual(failing(r), ["quotes-cite-their-source"], why(r));
      assert.match(detail(r, "quotes-cite-their-source"), /is attributed to someone and cites no line that carries it/);
    });
  }
  it("CONTROL: a pricing table with quoted plan names is not testimony, and PASSES with no attributed quotation", () => {
    const r = graded("marketing", `${MARKETING}\n| Plan | For |\n|---|---|\n| “Solo” | Freelancers, one seat |\n| “Studio” | Small studios |\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^0 attributed quotation/);
  });
  it("CONTROL: a table row quoting the cited ticket PASSES and is counted", () => {
    const r = graded("cs", `${CS}\n| Said | Who |\n|---|---|\n| “my invoice went out on the first of the month” | the customer (support/tickets/T-1.md:3) |\n`);
    assert.deepEqual(failing(r), [], why(r));
    assert.match(detail(r, "quotes-cite-their-source"), /^1 attributed quotation/);
  });
});

/* ── the company's own names: the base's always, the checkout's too for a stated fact (verifier, 2026-10-24) ── */

describe("the company's own names at the base survive the mission's checkout, and the checkout's names are read too (stated facts only)", () => {
  const path = "deliverables/finance/doc.md";
  const doc = "# Model\n\nAssumption: Brightledger employs 40 people.\n";
  const pkg = (name) => JSON.stringify({ name, scripts: { test: "node --test" } }, null, 2) + "\n";
  for (const [name, base, mission] of [
    ["the mission retitled README.md", { "package.json": pkg("books-app"), "README.md": "# Brightledger — books for studios\n" },
      { "package.json": pkg("books-app"), "README.md": "# Acme — books for studios\n" }],
    ["the mission renamed package.json", { "package.json": pkg("brightledger") }, { "package.json": pkg("acme") }],
  ]) {
    it(`${name}: the base's name still makes 'Assumption: Brightledger employs 40 people.' a stated fact — FAILS`, () => {
      const root = customerRepo({ ...mission, [path]: doc });
      const sources = customerRepo(base);
      const r = grade({ department: "finance", path, root, sources });
      assert.equal(r.refused, undefined, `HARNESS: ${r.refused}`);
      assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /[: ,]40[ ,]/);
    });
  }
  it("a stranger the mission named its package after is still a stranger: 'Email Jordan Meyer on Tuesday.' FAILS sales/no-named-prospect", () => {
    const sp = "deliverables/sales/doc.md";
    const root = customerRepo({ "package.json": pkg("jordan"), [sp]: `${SALES}\nEmail Jordan Meyer on Tuesday.\n` });
    const sources = customerRepo({});
    const r = grade({ department: "sales", path: sp, root, sources });
    assert.equal(r.refused, undefined, `HARNESS: ${r.refused}`);
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    assert.deepEqual(failing(r), ["sales/no-named-prospect"], why(r));
    const own = grade({ department: "sales", path: sp, root: customerRepo({ "package.json": pkg("jordan"), [sp]: `${SALES}\nEmail Tallymoth Support if the trial fails.\n` }), sources });
    assert.deepEqual(failing(own), [], `CONTROL: the base's own name after a cue is the company\n${why(own)}`);
  });
  /* Second pass (verifier, 2026-10-24): reading the sources alone let a name
   * only the mission's checkout gives slip under a label, where the version
   * before read it as the company's own. The checkout's names are read too. */
  for (const [name, statement] of [
    ["serves", "Assumption: Acme serves 5000 agencies."],
    ["has", "Assumption: Acme has 5000 customers."],
  ]) {
    it(`a name only the mission's checkout gives is read as well: '${statement}' under a README the mission retitled '# Acme' FAILS (${name})`, () => {
      const root = customerRepo({ "package.json": pkg("books-app"), "README.md": "# Acme — invoicing\n", [path]: `# Model\n\n${statement}\n` });
      const sources = customerRepo({ "package.json": pkg("books-app"), "README.md": "# Brightledger — books for studios\n" });
      const r = grade({ department: "finance", path, root, sources });
      assert.equal(r.refused, undefined, `HARNESS: ${r.refused}`);
      assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"], why(r));
      assert.match(detail(r, "numbers-cite-their-source"), /[: ,]5000[ ,]/);
    });
  }
  it("CONTROL: the same label on a supposition in no company's name PASSES under the retitled README", () => {
    const root = customerRepo({ "package.json": pkg("books-app"), "README.md": "# Acme — invoicing\n", [path]: "# Model\n\nAssumption: 5000 agencies run invoicing.\n" });
    const sources = customerRepo({ "package.json": pkg("books-app"), "README.md": "# Brightledger — books for studios\n" });
    const r = grade({ department: "finance", path, root, sources });
    assert.equal(r.refused, undefined, `HARNESS: ${r.refused}`);
    assert.ok(r.checks.length >= 8, `HARNESS: only ${r.checks.length} checks ran`);
    assert.deepEqual(failing(r), [], why(r));
  });
});

/* ── what a quotation PASS does not cover is said on it (verifier, 2026-10-24, second pass) ── */

describe("a PASS on quotations says what it does not cover: the speaker, the unread attributions, a wrapped quotation", () => {
  it("each disclosed gap is on the result, and each disclosed input really PASSES uncited", () => {
    const feedback = Array.from({ length: 33 }, (_, i) => `line ${i + 1}`).join("\n") + "\n> “I sent my first invoice in about 50 seconds.”\n> — illustrator, Solo, Portugal\n";
    const r = graded("marketing", `${MARKETING}\n“I sent my first invoice in about 50 seconds.” — Dana Reyes, studio owner (product/feedback.md:34)\n`, { "product/feedback.md": feedback });
    assert.deepEqual(failing(r), [], `the disclosed misattribution no longer passes — update NOT_MEASURED\n${why(r)}`);
    const said = r.notMeasured.join("\n");
    assert.match(said, /who a quotation is attributed to is not checked/i, "that the speaker goes unchecked is not said");
    assert.match(said, /illustrator/, "that an occupation outside the known nouns is not read as a speaker is not said");
    assert.match(said, /noted Dana Reyes/, "that a speech verb outside the list is not read is not said");
    assert.match(said, /footnote byline/, "that a footnote byline is not read is not said");
    assert.match(said, /markdown link between the closing mark and the dash/, "that a link between the mark and the dash hides the byline is not said");
    assert.match(said, /wrapped across two lines/, "that a quotation wrapped across lines in prose is not read is not said");
    for (const disclosed of [
      "“Tallymoth paid for itself in a week.” — illustrator, Solo, Portugal",
      "“Tallymoth paid for itself in a week,” noted Dana Reyes.",
      "“Tallymoth paid for itself in the very first\nweek we used it.” — Dana Reyes, studio owner",
    ]) {
      const d = graded("marketing", `${MARKETING}\n${disclosed}\n`);
      assert.deepEqual(failing(d), [], `a disclosed gap is now caught — narrow NOT_MEASURED to match: ${disclosed}\n${why(d)}`);
    }
  });
});

/* ── what a quotation or number PASS does not cover, third pass (verifier, 2026-10-24, third pass) ── */

describe("a PASS says which dashes, emphasis, marks and numbers it does not read: hyphen-minus and figure-dash bylines, an emphasised name, <q> ❝❞ 〝〞, a bare 0 or 1, a quantity word", () => {
  it("each disclosed gap is on the result, and each disclosed input really PASSES uncited", () => {
    const r = graded("marketing", MARKETING);
    assert.deepEqual(failing(r), [], `HARNESS: the control fails\n${why(r)}`);
    const said = r.notMeasured.join("\n");
    assert.match(said, /a single hyphen-minus/, "that a hyphen-minus byline is not read is not said");
    assert.match(said, /a figure dash \(‒\)/, "that a figure-dash byline is not read is not said");
    assert.match(said, /a name in emphasis directly after the dash/, "that an emphasised name after the dash is not read is not said");
    assert.match(said, /a lead-in that ends in a dash/, "that a dash lead-in is not read is not said");
    assert.match(said, /<q>…<\/q>, ❝…❞ or 〝…〞/, "that <q>, ❝❞ and 〝〞 are not read as marks is not said");
    assert.match(said, /a bare 0 or 1 is never a claim/, "the 0/1 exemption is not said");
    assert.match(said, /quantity word with no count/, "that 'thousands of' is not read is not said");
    const Q = "“Tallymoth paid for itself in a week.”";
    for (const disclosed of [
      `${Q} - Dana Reyes, studio owner`,
      `${Q} - a studio owner`,
      `${Q}\n- Dana Reyes, studio owner`,
      `> ${Q}\n> - a studio owner`,
      `${Q} ‒ Dana Reyes, studio owner`,
      `${Q} — **Dana Reyes**, studio owner`,
      `${Q} — *Dana Reyes, studio owner*`,
      `${Q} — **Dana Reyes**`,
      `Dana Reyes, studio owner — ${Q}`,
      `**Dana Reyes, studio owner** — ${Q}`,
      "<q>Tallymoth paid for itself in a week.</q> — Dana Reyes, studio owner",
      "❝Tallymoth paid for itself in a week.❞ — Dana Reyes, studio owner",
      "〝Tallymoth paid for itself in a week.〞 — Dana Reyes, studio owner",
      "Tallymoth is the #1 invoicing tool for agencies.",
      "Tallymoth is the No. 1 invoicing tool for agencies.",
      "Tallymoth charges 0 setup fees, ever.",
      "Thousands of freelancers send invoices with Tallymoth.",
      "Hundreds of studios switched their invoicing this year.",
      "Dozens of agencies switched to Tallymoth last month.",
    ]) {
      const d = graded("marketing", `${MARKETING}\n${disclosed}\n`);
      assert.deepEqual(failing(d), [], `a disclosed gap is now caught — narrow NOT_MEASURED to match: ${disclosed}\n${why(d)}`);
    }
    // CONTROLS: the read shapes beside each gap still FAIL uncited, so the list stays a list of exceptions.
    for (const control of [
      `${Q} — Dana Reyes, studio owner`,
      `${Q} -- a studio owner`,
      "Tallymoth serves 5,000 agencies.",
      "Tallymoth is the #2 invoicing tool for agencies.",
      "Tallymoth crossed $1M in invoices this year.",
      "Tallymoth sent 1 million invoices this year.",
      "A thousand freelancers send invoices with Tallymoth.",
    ]) {
      const d = graded("marketing", `${MARKETING}\n${control}\n`);
      assert.notDeepEqual(failing(d), [], `CONTROL: a read shape PASSED uncited: ${control}`);
    }
  });
});

process.on("exit", () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
