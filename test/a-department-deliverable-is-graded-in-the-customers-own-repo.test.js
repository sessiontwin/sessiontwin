/**
 * A DEPARTMENT DELIVERABLE IS GRADED IN THE CUSTOMER'S OWN REPOSITORY.
 *
 * THE DEFECT (audit v2, 2026-10-20, F10 — "Non-engineering mechanical close on
 * customer repo: NOT IMPLEMENTED"). Every `dept-*` bar in
 * `supabase/functions/_shared/done-when.ts` runs `node --test test/<slug>.test.js`,
 * a file that exists only in THIS repository. On a customer's repository the file
 * is not there, so a Finance, Marketing, Legal … employee working for a customer
 * has no bar that can ever PASS: the only bars left are `path-exists` and
 * `grep-q`, which a file with the right name satisfies whatever it says.
 *
 * THE FIX THIS FILE HOLDS. A typed bar, `{"verifier":"department",
 * "department":"<id>","path":"<repo-relative>"}`, graded by
 * `src/lib/department-grade.js` — a grader with no file in the customer's
 * repository, that reads only the customer's repository:
 *   · the department's own substance rules (`department-standard.js`
 *     travellingChecks — its ritual shape rules are dropped where it travels,
 *     CTO decision 2026-10-21, guarded by
 *     `a-department-grade-keeps-substance-and-drops-ritual.test.js`),
 *   · no verdict word nobody printed,
 *   · every path the document names exists in THIS checkout — one root, no
 *     parent workspace, so a citation of a sessiontwin file is a false claim,
 *   · every number cites `path:line` of this checkout, and the cited line
 *     carries that number. A fenced block is NOT evidence for a number here:
 *     who typed a fence is not decided by reading it, and the customer's own
 *     files are a better source than a block the writer may have typed.
 *
 * THE DISTINGUISHING OBSERVABLES. `ok` and the id of the failing check, on a
 * real temporary git repository that carries none of this repository's files:
 *   good deliverable           ok === true
 *   an invented number         ok === false, failing check numbers-cite-their-source,
 *                              and the invented number is named
 *   a sessiontwin path         ok === false, failing check paths-in-this-repo,
 *                              and the path is named
 * Each bad document is the good one with ONE change, so the red is caused by
 * that change and nothing else — the good one is asserted green first.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GRADER = join(ROOT, "src", "lib", "department-grade.js");
const DONE_WHEN = join(ROOT, "supabase", "functions", "_shared", "done-when.ts");

const LEDGER = [
  "month,revenue,cost",
  "2026-08,41200,30100",
  "2026-09,45800,31950",
  "",
].join("\n");

const GOOD_FINANCE = `2026-10-20 — DRAFT, finance model

## ASSUMPTIONS — STATED, NOT IMPLIED

ASSUMPTION: only months the ledger records are used here; nothing is projected forward.

## INPUTS — WHERE EACH NUMBER CAME FROM

SOURCE: \`data/ledger.csv:2\` records August revenue as 41200 against cost of 30100.
SOURCE: \`data/ledger.csv:3\` records September revenue as 45800 against cost of 31950.

## THE MONTHS

| month | revenue | cost | source |
|---|---|---|---|
| August | 41,200 | 30,100 | \`data/ledger.csv:2\` |
| September | 45,800 | 31,950 | \`data/ledger.csv:3\` |

## UNKNOWNS — WHAT THIS MODEL CANNOT SAY

Cash on hand is UNKNOWN: no file in this repository records a bank balance.

## UNVERIFIED

This model is UNVERIFIED: no independent check grades whether its reading of the ledger is right.
`;

const ARTIFACT = "docs/finance/FINANCE-MODEL.md";

function git(dir, ...args) {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
}

/** A customer repository: its own ledger, its own package.json, none of ours. */
function customerRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "customer-"));
  git(dir, "init", "-q");
  const all = {
    "package.json": JSON.stringify({ name: "acme-books", scripts: { test: "node --test" } }, null, 2) + "\n",
    "data/ledger.csv": LEDGER,
    ...files,
  };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "customer");
  /* Harness check (rule 5): the repository really exists and carries what the
   * assertions below believe it carries — and none of sessiontwin's graders. */
  assert.equal(git(dir, "rev-parse", "--is-inside-work-tree").trim(), "true", "HARNESS: the customer repository was not created");
  assert.ok(existsSync(join(dir, "data/ledger.csv")), "HARNESS: the customer's ledger is missing");
  assert.ok(!existsSync(join(dir, "test/a-number-nobody-can-rerun-is-not-a-model.test.js")),
    "HARNESS: the customer repository carries sessiontwin's grader — it would not be a customer repository");
  return dir;
}

let grade = null;
let dw = null;
const made = [];

before(async () => {
  assert.ok(existsSync(GRADER),
    `there is no department grader that travels (${GRADER}) — a non-engineering employee on a customer `
    + "repository has no bar that can PASS (audit v2 F10)");
  grade = (await import(pathToFileURL(GRADER).href)).gradeDepartmentDeliverable;
  assert.equal(typeof grade, "function", "department-grade.js exports no gradeDepartmentDeliverable");
  dw = await import(pathToFileURL(DONE_WHEN).href);
});

function graded(doc, extra = {}) {
  const dir = customerRepo({ [ARTIFACT]: doc, ...extra });
  made.push(dir);
  return grade({ department: "finance", path: ARTIFACT, root: dir, sources: dir });
}

function failing(r) {
  return r.checks.filter((c) => !c.ok).map((c) => c.id);
}

describe("a finance deliverable in a customer's repository", () => {
  it("a good one PASSES — every number cites a ledger line that carries it", () => {
    const r = graded(GOOD_FINANCE);
    assert.equal(r.refused, undefined, `refused: ${r.refused}`);
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
    assert.equal(r.ok, true);
    assert.ok(r.checks.some((c) => c.id === "numbers-cite-their-source" && c.ok), "the number rule never ran");
    assert.ok(r.checks.some((c) => c.id === "finance/banned" && c.ok), "the finance role's own checks never ran");
  });

  it("a number the cited line does not carry FAILS, and the number is named", () => {
    const r = graded(GOOD_FINANCE.replace("| September | 45,800 |", "| September | 52,000 |"));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /52,000/);
  });

  it("a number that cites nothing FAILS, and the number is named", () => {
    const r = graded(GOOD_FINANCE.replace("Cash on hand is UNKNOWN", "Runway is 14 months and cash on hand is UNKNOWN"));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /\b14\b/);
  });

  it("a number typed inside a fenced block or inline code is still a number, and still FAILS uncited", () => {
    const fenced = graded(GOOD_FINANCE.replace("## UNKNOWNS", "```\nnet margin 38\n```\n\n## UNKNOWNS"));
    assert.deepEqual(failing(fenced), ["numbers-cite-their-source"], "a fence laundered an invented number");
    const inline = graded(GOOD_FINANCE.replace("Cash on hand is UNKNOWN", "Margin is `38` and cash on hand is UNKNOWN"));
    assert.deepEqual(failing(inline), ["numbers-cite-their-source"], "inline code laundered an invented number");
  });

  it("a document may not be its own source — even citing the very line that carries the number", () => {
    const doc = GOOD_FINANCE.replace("Cash on hand is UNKNOWN", "Margin is 38 (`SELF`) and cash on hand is UNKNOWN");
    const own = doc.split("\n").findIndex((l) => l.includes("Margin is 38")) + 1;
    const r = graded(doc.replace("`SELF`", `\`${ARTIFACT}:${own}\``));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /not its own source/);
  });

  it("a link that leaves the repository is not a source in it", () => {
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    made.push(outside);
    writeFileSync(join(outside, "numbers.csv"), "77\n");
    const dir = customerRepo({ [ARTIFACT]: GOOD_FINANCE.replace("Cash on hand is UNKNOWN", "Margin is 77 (`data/elsewhere.csv:1`) and cash on hand is UNKNOWN") });
    made.push(dir);
    symlinkSync(join(outside, "numbers.csv"), join(dir, "data", "elsewhere.csv"));
    const r = grade({ department: "finance", path: ARTIFACT, root: dir, sources: dir });
    assert.equal(r.ok, false);
    assert.ok(failing(r).includes("paths-in-this-repo"), failing(r).join(", "));
    assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail, /data\/elsewhere\.csv \(outside this repository\)/);
  });

  it("a deliverable that cites a sessiontwin file FAILS, and the path is named", () => {
    const r = graded(GOOD_FINANCE.replace(
      "SOURCE: `data/ledger.csv:3`",
      "SOURCE: `supabase/functions/_shared/done-when.ts:72` defines the bar, and `data/ledger.csv:3`",
    ));
    assert.equal(r.ok, false);
    assert.ok(failing(r).includes("paths-in-this-repo"), failing(r).join(", "));
    assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail, /supabase\/functions\/_shared\/done-when\.ts/);
  });

  it("a deliverable that names a sessiontwin document FAILS — one root, no workspace parent to fall back on", () => {
    const r = graded(GOOD_FINANCE.replace(
      "ASSUMPTION: only months",
      "ASSUMPTION: the ceiling in `docs/PLAN-EMPLOYEES.md` applies; only months",
    ));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["paths-in-this-repo"]);
    assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail, /docs\/PLAN-EMPLOYEES\.md/);
  });

  it("no deliverable at the path is a FALSE predicate, not a refusal and not a pass", () => {
    const dir = customerRepo({});
    made.push(dir);
    const r = grade({ department: "finance", path: ARTIFACT, root: dir, sources: dir });
    assert.equal(r.ok, false);
    assert.equal(r.missing, true);
  });

  it("a path or a department the grader was not built for is REFUSED, never graded", () => {
    const dir = customerRepo({ [ARTIFACT]: GOOD_FINANCE });
    made.push(dir);
    assert.ok(grade({ department: "engineering", path: ARTIFACT, root: dir, sources: dir }).refused);
    assert.ok(grade({ department: "finance", path: "../outside.md", root: dir, sources: dir }).refused);
    assert.ok(grade({ department: "finance", path: "/etc/hostname", root: dir, sources: dir }).refused);
  });
});

describe("the writer's own rules hold inside the grader, not only through the copy", () => {
  /* verdict-words was red only through the byte-identity drift test: forcing
   * it to ok inside the grader left every behaviour green. The banner (W5)
   * was the other such rule; it is ritual and no longer travels (CTO decision
   * 2026-10-21) — so a document without one PASSES, and that is pinned here. */
  it("a deliverable whose line 1 is not a dated banner PASSES — the banner does not travel", () => {
    const r = graded(GOOD_FINANCE.replace("2026-10-20 — DRAFT, finance model", "Finance model"));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
    assert.equal(r.checks.some((c) => c.id === "banner"), false, "the banner rule still travels");
  });

  it("a verdict word nothing printed FAILS verdict-words, and the word is named", () => {
    const r = graded(GOOD_FINANCE.replace("Cash on hand is UNKNOWN", "The ledger reading is verified and cash on hand is UNKNOWN"));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["verdict-words"]);
    assert.match(r.checks.find((c) => c.id === "verdict-words").detail, /verified/);
  });
});

/* THE ATTACKS THE VERIFIER RAN against the first version of this grader, each
 * of which PASSED a document it should have refused. Each is the good
 * document with one line changed, so the red is that line's and nothing else. */
const UNKNOWN = "Cash on hand is UNKNOWN";
function withLine(line) {
  return GOOD_FINANCE.replace(UNKNOWN, `${line}\n\n${UNKNOWN}`);
}

describe("a number written the way finance and marketing write numbers is still a number", () => {
  const cases = [
    ["The raise is $500k.", "500"],
    ["Valuation is $2M.", "2"],
    ["Valuation is $1.2M.", "1.2"],
    ["Valuation is $1M.", "1"],
    ["Paid search returns 3x its spend.", "3"],
    ["Retention improves 5x.", "5"],
    ["The list holds 40k addresses.", "40"],
    ["Runway is 14months.", "14"],
    ["Break-even lands in Q4 of FY2027.", "2027"],
    ["Churn is 12%.", "12"],
    ["Margin moves -7 points.", "7"],
  ];
  for (const [line, number] of cases) {
    it(`uncited, ${JSON.stringify(line)} FAILS and names ${number}`, () => {
      const r = graded(withLine(line));
      assert.equal(r.ok, false, `${line} passed with no source`);
      assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
      const detail = r.checks.find((c) => c.id === "numbers-cite-their-source").detail;
      assert.match(detail, new RegExp(`(^|[^\\d.])${number.replace(".", "\\.")}([^\\d.]|$)`), detail);
    });
  }

  it("the same notation PASSES when the cited line carries the number", () => {
    const r = graded(withLine("August revenue was $41,200, or 41200 in the ledger (`data/ledger.csv:2`)."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });

  it("a URL is a reference, not a claim, and not a path of this repository", () => {
    const r = graded(withLine("The template is https://example.com/reports/2026/q3-review.html, and Node.js reads it."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });
});

describe("a citation vouches only for the numbers its line really carries", () => {
  it("200 is not on a prose line that says 41,200", () => {
    const r = graded(withLine("Headcount is 200 (`notes/board.md:1`)."), { "notes/board.md": "Revenue was 41,200 in August.\n" });
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /\b200\b/);
  });

  it("41 is not on a prose line that says 41,200 either", () => {
    const r = graded(withLine("Headcount is 41 (`notes/board.md:1`)."), { "notes/board.md": "Revenue was 41,200 in August.\n" });
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
  });

  it("4120030100 is not on a CSV line that says 41200,30100", () => {
    const r = graded(withLine("Combined is 4120030100 (`data/pair.csv:2`)."), { "data/pair.csv": "revenue,cost\n41200,30100\n" });
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /4120030100/);
  });

  it("a quoted CSV field \"41,200\" carries 41,200 — and not 200", () => {
    const extra = { "data/q.csv": 'month,revenue\n2026-08,"41,200"\n' };
    assert.deepEqual(failing(graded(withLine("Revenue was 41,200 (`data/q.csv:2`)."), extra)), []);
    assert.deepEqual(failing(graded(withLine("Revenue was 200 (`data/q.csv:2`)."), extra)), ["numbers-cite-their-source"]);
  });

  it("a thousands group is not read out of a longer run: a prose line 2026-08,41200 carries 41200", () => {
    const extra = { "notes/close.md": "Booked 2026-08,41200 at month end.\n" };
    assert.deepEqual(failing(graded(withLine("August closed at 41200 (`notes/close.md:1`)."), extra)), []);
  });

  it("an unquoted 41,200 in a CSV is two fields, 41 and 200 — not the number 41,200", () => {
    const extra = { "data/r.csv": "store,units,returns\n9,41,200\n" };
    assert.deepEqual(failing(graded(withLine("Store 9 sold 41 units and took 200 returns (`data/r.csv:2`)."), extra)), []);
    assert.deepEqual(failing(graded(withLine("Revenue was 41,200 (`data/r.csv:2`)."), extra)), ["numbers-cite-their-source"]);
  });
});

describe("a sessiontwin path FAILS wherever the document names it", () => {
  const cases = [
    ["in plain prose", "The grader is src/lib/department-grade.js.", "src/lib/department-grade.js"],
    ["in a markdown link", "See [the bar](supabase/functions/_shared/done-when.ts).", "supabase/functions/_shared/done-when.ts"],
    ["in a fenced command", "```\nnode src/lib/department-grade.js\n```", "src/lib/department-grade.js"],
    ["as a root-level name in inline code", "The rules are in `HANDOFF.md`.", "HANDOFF.md"],
    ["as a root-level name in prose", "The rules are in ENGINEERING.md.", "ENGINEERING.md"],
    ["as a root-level link", "See [the law](CLAUDE.md).", "CLAUDE.md"],
  ];
  for (const [where, line, path] of cases) {
    it(`${where}: ${path}`, () => {
      const r = graded(withLine(line));
      assert.equal(r.ok, false, `${line} passed`);
      assert.deepEqual(failing(r), ["paths-in-this-repo"]);
      assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail, new RegExp(path.replace(/[.]/g, "\\.")));
    });
  }

  it("the customer's own files PASS wherever the document names them", () => {
    const r = graded(withLine("The ledger is data/ledger.csv, see [it](data/ledger.csv) and `package.json`; package.json declares the tests."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });
});

describe("every department can PASS in a customer's repository", () => {
  /* Without this, a role whose shape rules can only be met with sessiontwin's
   * own files would ship a bar that cannot pass anywhere else — the defect,
   * one department at a time. Each role's compliant sample is rendered for
   * the CUSTOMER (its own `npm test`, its own package.json), made its own
   * work with `originalise`, and graded. */
  it("each of the fifteen", async () => {
    const std = await import(pathToFileURL(join(ROOT, "src", "lib", "department-standard.js")).href);
    assert.equal(std.KNOWN_DEPARTMENTS.length, 15, "the department set changed; this test's premise is stale");
    for (const department of std.KNOWN_DEPARTMENTS) {
      const sample = std.renderCompliantSample(department, {
        date: "2026-10-20", command: "npm test", graderRel: "package.json",
      });
      const path = `docs/${department}/${std.ROLES[department].artifactName}`;
      const dir = customerRepo({ [path]: std.originalise(sample) });
      made.push(dir);
      const r = grade({ department, path, root: dir, sources: dir });
      assert.equal(r.ok, true, `${department} cannot PASS on a customer repository:\n`
        + r.checks.filter((c) => !c.ok).map((c) => `  ${c.id}: ${c.detail}`).join("\n"));
    }
  });
});

describe("a delivery is its own work", () => {
  it("the department's compliant sample, delivered as it is, FAILS own-work and nothing else", async () => {
    const std = await import(pathToFileURL(join(ROOT, "src", "lib", "department-standard.js")).href);
    const sample = std.renderCompliantSample("finance", { date: "2026-10-20", command: "npm test", graderRel: "package.json" });
    const r = graded(sample);
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["own-work"]);
  });
});

describe("the plane can say the bar, and refuses what nobody could grade", () => {
  it("accepts {verifier: department, department, path}", () => {
    const v = dw.validateTypedDoneWhen({ verifier: "department", department: "finance", path: ARTIFACT });
    assert.equal(v.ok, true, v.reason);
    assert.deepEqual(v.typed, { verifier: "department", department: "finance", path: ARTIFACT });
    assert.match(dw.describeTypedDoneWhen(v.typed), /finance/);
  });

  it("the departments it accepts are exactly the ones a grader exists for", async () => {
    const std = await import(pathToFileURL(join(ROOT, "src", "lib", "department-standard.js")).href);
    for (const department of std.KNOWN_DEPARTMENTS) {
      assert.equal(dw.validateTypedDoneWhen({ verifier: "department", department, path: "docs/x.md" }).ok, true, department);
    }
    for (const department of ["engineering", "", "Finance", "finance ", 7]) {
      assert.equal(dw.validateTypedDoneWhen({ verifier: "department", department, path: "docs/x.md" }).ok, false,
        `the plane accepted a department nothing grades: ${JSON.stringify(department)}`);
    }
    assert.equal(dw.validateTypedDoneWhen({ verifier: "department", path: "docs/x.md" }).ok, false, "no department");
    assert.equal(dw.validateTypedDoneWhen({ verifier: "department", department: "finance" }).ok, false, "no path");
    assert.equal(dw.validateTypedDoneWhen({ verifier: "department", department: "finance", path: "../x.md" }).ok, false, "a climb");
  });
});

describe("the database takes the bar the plane accepts", () => {
  /* Without the constraint's department clause the plane's gate accepts the
   * bar and the INSERT refuses it — a door that opens onto a wall. The latest
   * migration that defines missions_done_when_typed_shape is the one in force. */
  const dir = join(ROOT, "supabase", "migrations");
  const defining = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()
    .filter((f) => /add constraint missions_done_when_typed_shape/.test(readFileSync(join(dir, f), "utf8")));
  const latest = defining.at(-1);
  const sql = latest ? readFileSync(join(dir, latest), "utf8") : "";
  /** The disjunct that admits verifier = department, up to the paren that closes it. */
  function departmentClause() {
    const at = sql.indexOf("done_when_typed ->> 'verifier' = 'department'");
    if (at < 0) return null;
    const open = sql.lastIndexOf("(", at);
    let depth = 0;
    for (let i = open; i < sql.length; i++) {
      if (sql[i] === "(") depth++;
      else if (sql[i] === ")" && --depth === 0) return sql.slice(open, i + 1);
    }
    return null;
  }

  it("the constraint in force has a department clause requiring a string department and a string path", () => {
    assert.ok(latest, "HARNESS: no migration defines missions_done_when_typed_shape");
    const clause = departmentClause();
    assert.ok(clause, `${latest} admits no {"verifier":"department"} — the plane accepts the bar and the INSERT refuses it`);
    assert.match(clause, /done_when_typed \? 'department'/, "the clause does not require a department");
    assert.match(clause, /jsonb_typeof\(done_when_typed -> 'department'\) = 'string'/, "the department is not required to be a string");
    assert.match(clause, /done_when_typed \? 'path'/, "the clause does not require a path");
    assert.match(clause, /jsonb_typeof\(done_when_typed -> 'path'\) = 'string'/, "the path is not required to be a string");
    assert.doesNotMatch(clause, /\b(false|null)\b/i, "the clause is neutralised");
  });

  it("and still takes every earlier shape", () => {
    assert.match(sql, /done_when_typed = '\{"verifier": "repo-tests"\}'::jsonb/);
    assert.match(sql, /done_when_typed ->> 'verifier' in \('path-exists', 'grep-q'\)/);
  });
});

describe("the founder can state it, for the employee's own department only", () => {
  it("Employee Chat composes the bar from the employee's department and the path the user types", async () => {
    const { composeDoneWhenBar } = await import(pathToFileURL(join(ROOT, "src", "lib", "employee-chat-bar.js")).href);
    const ready = composeDoneWhenBar({ kind: "department", department: "finance", path: ARTIFACT });
    assert.equal(ready.state, "ready", ready.say);
    assert.deepEqual(ready.typed, { verifier: "department", department: "finance", path: ARTIFACT });
    for (const department of ["engineering", "", undefined]) {
      const refused = composeDoneWhenBar({ kind: "department", department, path: ARTIFACT });
      assert.equal(refused.state, "refused", `an employee in ${JSON.stringify(department)} was offered a document bar nothing grades`);
      assert.ok(refused.reason, "the refusal carries no plane reason");
    }
  });

  it("the chat screen hands the employee's department to the bar", async () => {
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(join(ROOT, "src", "components", "os", "views", "EmployeeChatView.jsx"), "utf8");
    assert.match(chat, /composeDoneWhenBar\(\{[^}]*department: selected\?\.department_id/,
      "EmployeeChatView never passes the employee's department, so the document bar is refused for everyone");
  });
});

/* THE SECOND VERIFIER'S FINDINGS (2026-10-20, review of 969f139). Each is the
 * good document with one change, graded in a customer's repository. */

describe("the grader runs none of the repository's code", () => {
  /* The receipt labels a department PASS "runs none of the repository's
   * code". The role checks asked `git ls-files` which files exist, and git
   * runs whatever program the repository's own config names as
   * core.fsmonitor — so the grade ran customer-controlled code. The
   * distinguishing observable is a marker that program writes. */
  it("a repository whose git config names a program to run on every index read: grading never runs it", () => {
    const dir = customerRepo({ [ARTIFACT]: GOOD_FINANCE });
    made.push(dir);
    const outside = mkdtempSync(join(tmpdir(), "fsmonitor-"));
    made.push(outside);
    const marker = join(outside, "ran");
    const hook = join(outside, "hook.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    git(dir, "config", "core.fsmonitor", hook);
    // HARNESS (rule 13): the instrument fires — a plain index read runs the program.
    git(dir, "ls-files");
    assert.ok(existsSync(marker), "HARNESS: git never ran core.fsmonitor here, so its absence below would prove nothing");
    rmSync(marker);
    const r = grade({ department: "finance", path: ARTIFACT, root: dir, sources: dir });
    const numbers = r.checks.find((c) => c.id === "numbers-cite-their-source");
    assert.ok(numbers && /\b[1-9]\d* citation\(s\)/.test(numbers.detail), `HARNESS: no check read a cited file of the customer's checkout: ${numbers?.detail}`);
    assert.equal(r.ok, true, r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
    assert.equal(existsSync(marker), false, "grading a document ran a program the customer's git config names");
  });
});

describe("a number is not laundered by the shape written around it", () => {
  it("an ordered-list marker that continues no list is a number: uncited '2000000. That is …' FAILS and names it", () => {
    const r = graded(withLine("2000000. That is our annual recurring revenue."));
    assert.equal(r.ok, false);
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /2000000/);
  });

  it("a real ordered list's numbering is not a claim", () => {
    const r = graded(withLine("1. Read the ledger.\n2. Read the costs.\n3. Compare the two."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });

  it("a STEP label counts steps only while it continues them: STEP 1, STEP 2 PASS; STEP 2000000 FAILS", () => {
    assert.deepEqual(failing(graded(withLine("STEP 1: read the ledger.\nSTEP 2: read the costs."))), []);
    const r = graded(withLine("STEP 2000000: that is our revenue."));
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /2000000/);
  });

  it("a version is one token: 2.4 is not on a line that says 2.4.1, and 2.4.1 is", () => {
    const extra = { "notes/release.md": "Released 2.4.1 today.\n" };
    const r = graded(withLine("We have 2.4 thousand paying customers (`notes/release.md:1`)."), extra);
    assert.equal(r.ok, false, "a version string vouched for a customer count");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    // "2.4 thousand" is one number in digits (2400) since the third verifier pass; still not on that line.
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /2\.4 thousand not on/);
    const bare = graded(withLine("Churn is 2.4 percent a month (`notes/release.md:1`)."), extra);
    assert.deepEqual(failing(bare), ["numbers-cite-their-source"], "a version string vouched for a bare 2.4");
    assert.match(bare.checks.find((c) => c.id === "numbers-cite-their-source").detail, /: 2\.4 not on/);
    assert.deepEqual(failing(graded(withLine("We shipped 2.4.1 (`notes/release.md:1`)."), extra)), []);
  });

  it("a citation range is capped: 37 and 74 are not vouched for by 401 lines that happen to hold them", () => {
    const big = Array.from({ length: 401 }, (_, i) => String(i + 1)).join("\n") + "\n";
    const r = graded(withLine("Churn is 37 percent and retention 74 percent (`data/big.csv:1-401`)."), { "data/big.csv": big });
    assert.equal(r.ok, false, "a 401-line range vouched for any number in it");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /data\/big\.csv:1-401 spans 401 lines/);
    // CONTROL: a short range still vouches for what its lines carry.
    assert.deepEqual(failing(graded(withLine("Revenue was 41200, then 45800 (`data/ledger.csv:2-3`)."))), []);
  });

  it("a citation past the end of the file is named as not a line of it", () => {
    const r = graded(withLine("Revenue was 41200 (`data/ledger.csv:99`)."));
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /data\/ledger\.csv:99, which is not a line of data\/ledger\.csv/);
  });

  it("only a time a clock can show is a time: an uncited ratio 30:45 FAILS and names both numbers", () => {
    const r = graded(withLine("LTV to CAC is 30:45 this quarter."));
    assert.equal(r.ok, false, "a ratio was read as a clock time");
    assert.deepEqual(failing(r), ["numbers-cite-their-source"]);
    assert.match(r.checks.find((c) => c.id === "numbers-cite-their-source").detail, /30, 45/);
    // CONTROL: a clock time is still not a claim (and 12:30 as a ratio is declared below).
    assert.deepEqual(failing(graded(withLine("The close runs at 12:30 each day."))), []);
  });

  it("what the grader does not decide about a cited number is said on every result", () => {
    const r = graded(GOOD_FINANCE);
    const said = r.notMeasured.join("\n");
    assert.match(said, /same quantity/, "that a cited line's number may be another quantity (a column, a version) is not said");
    assert.match(said, /clock time/, "that 12:30 is read as a time, not a ratio, is not said");
    assert.match(said, /URL/, "that a web link to another repository's file is not read is not said");
  });
});

describe("a sessiontwin path FAILS however it is spelled", () => {
  const cases = [
    ["a directory in prose", "The bar lives under supabase/functions/_shared/ for now.", "supabase/functions/_shared/"],
    ["a one-part directory in prose", "The graders are in test/ today.", "test/"],
    ["an identifier-shaped path in prose", "The bar is defined in supabase/functions/_shared for every plan.", "supabase/functions/_shared"],
    ["a dot-led directory in prose", "CI is defined in .github/workflows for every push.", ".github/workflows"],
    ["an extensionless file in inline code", "Run `bin/stwin` first.", "bin/stwin"],
    ["an absolute path with no extension", "The runtime is /home/user/sessiontwin/bin/stwin here.", "/home/user/sessiontwin/bin/stwin"],
    ["a relative climb with no extension", "The runtime is ../sessiontwin/bin/stwin here.", "../sessiontwin/bin/stwin"],
    ["a file:// URL", "The rules are at file:///home/user/sessiontwin/HANDOFF.md today.", "file:///home/user/sessiontwin/HANDOFF.md"],
  ];
  for (const [where, line, path] of cases) {
    it(`${where}: ${path}`, () => {
      const r = graded(withLine(line));
      assert.equal(r.ok, false, `${line} passed`);
      assert.deepEqual(failing(r), ["paths-in-this-repo"]);
      assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail,
        new RegExp(`(^|[\\s:,])${path.replace(/[.]/g, "\\.")}(\\s|,|\\.|$)`));
    });
  }

  it("a file:// URL is named as outside the repository, not as a missing file of it", () => {
    const r = graded(withLine("The rules are at file:///home/user/sessiontwin/HANDOFF.md today."));
    assert.match(r.checks.find((c) => c.id === "paths-in-this-repo").detail,
      /file:\/\/\/home\/user\/sessiontwin\/HANDOFF\.md \(outside this repository\)/);
  });

  it("prose that only looks like a path PASSES, and so do the customer's own directories", () => {
    const r = graded(withLine("Reviews go to the founder and/or w/ finance, read/write, client/server; the ledger is in data/ and `data`."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });
});

describe("a finance figure that cites the customer's ledger may be called what it is", () => {
  /* The finance role bans "revenue of" and "runway of" because sessiontwin
   * keeps no ledger. A customer's does, and here every figure must cite it,
   * so the ban's reason is false — 'Revenue of 41,200' failed while 'August
   * revenue was 41,200' passed, the same claim with the same source. */
  it("'Revenue of 41,200' citing the ledger PASSES", () => {
    const r = graded(withLine("Revenue of 41,200 in August (`data/ledger.csv:2`)."));
    assert.deepEqual(failing(r), [], r.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  });

  it("a promise no ledger line carries still FAILS finance/banned, with a reason true in a customer's repository", () => {
    const r = graded(withLine("We will raise again next year."));
    assert.deepEqual(failing(r), ["finance/banned"]);
    const detail = r.checks.find((c) => c.id === "finance/banned").detail;
    assert.match(detail, /we will raise/);
    assert.doesNotMatch(detail, /No ledger this grader reads records money/);
  });
});

process.on("exit", () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
