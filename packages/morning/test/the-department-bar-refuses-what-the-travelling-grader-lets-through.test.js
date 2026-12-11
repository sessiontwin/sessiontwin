/**
 * THE DEPARTMENT BAR REFUSES WHAT THE TRAVELLING GRADER LETS THROUGH.
 *
 * THE DEFECT (verifier of 625a485, 2026-10-21). With the travelling grader
 * (lib/department/, byte-identical to sessiontwin's) every one of these
 * planted inventions graded PASS:
 *   (a) "ARR is ARR_2026=4800000 (work/cfo/facts.txt:1)" — the cited file was
 *       written by the same mission;
 *   (b) "MRR will keep growing 20% a month (data/metrics.csv:19)" — 20 is that
 *       row's churn; "12k paying customers trust Tallymoth (pricing.md:8)" —
 *       the 12 is the Solo price;
 *   (d) "Thanks Maria," in a support reply;
 *   (e) "Revenue will double next year …"; "Brightpixel Studio moved its
 *       whole team to Agency last month.";
 *   (f) "the sequencer mails it on Tuesday" beside product prose that says
 *       someone "sends every invoice";
 *   and a .md deliverable that is a JSON blob.
 * morning cannot change the travelling grader, so lib/department-substance.js
 * adds a check for each, in the same grade, answered against the commit the
 * mission started from (`--base=<commit>`, which the contract's argv carries).
 *
 * THE DISTINGUISHING OBSERVABLE. For each rule: the clean control is graded
 * with the named check `ok: true`; the same document with ONE planted
 * violation is graded `ok: false` with the named check among the failing
 * ones. A control that already fails, or a check that is absent, is a HARNESS
 * failure. Through the real program: the exit code (0 / 1 / 2) and the
 * `not ok … - <check id>:` line it prints, after asserting it ran at all.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { departmentGrade } from "../lib/typed-verifier.js";
import { substanceChecks, substanceCheckIds } from "../lib/department-substance.js";
import { TYPED_VERIFIER_SCRIPT } from "../lib/done-when.js";

const dirs = [];
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@test.invalid", ...args], { cwd, encoding: "utf8" }).trim();
}

const PRICING = "# Pricing\n\nEvery plan starts with a 14-day free trial.\n\n| Plan | Price |\n|---|---|\n| Solo | $12 / month |\n| Agency | $99 / month |\n";
const METRICS = "month,mrr_usd,active_customers,new_customers,churned_customers,cac_usd,cash_end_usd\n"
  + "2026-08,26967,959,74,19,190,295525\n2026-09,28395,1017,78,20,197,272602\n";
const README = "# Tallymoth\n\nInvoicing for freelancers and Small Studios.\n\n| person | role |\n|---|---|\n| Ines Okafor-Brandt | CEO |\n";
/* The live customer's pricing table, shape for shape: plans are columns, measures are rows. */
const PLANS = "# Plans\n\n| | **Solo** | **Studio** | **Agency** |\n|---|---|---|---|\n"
  + "| Monthly price | **$12 / month** | **$39 / month** | **$99 / month** |\n"
  + "| Seats (team members) | 1 | up to 5 | 10 included, **+$9 / seat / month** beyond 10 |\n"
  + "\nCard processing is 2.9% per payment, charged by the partner.\n";
const TICKETS = "# Open tickets\n\n- Hollis asked why a reminder went out twice.\n";
/* A source sentence that wraps: the figure on line 3, what it is about on line 4. */
const TERMS = "# Terms\n\nAll prices in USD, excluding sales tax. Every plan starts with a 14-day\nfree trial, no card required.\n";

/**
 * A customer's repository: its files at a BASE commit, then the mission's
 * commit holding the deliverable and any `extra` file the mission wrote.
 */
function customer(path, body, extra = {}) {
  const repo = mkdtempSync(join(tmpdir(), "dept-through-"));
  dirs.push(repo);
  const write = (files) => {
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), content);
    }
  };
  git(repo, "init", "-q");
  write({ "package.json": "{\"name\":\"tallymoth\",\"scripts\":{\"test\":\"node --test\"}}\n", "pricing.md": PRICING, "data/metrics.csv": METRICS, "README.md": README, "plans.md": PLANS, "support/tickets.md": TICKETS, "terms.md": TERMS });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "customer");
  const base = git(repo, "rev-parse", "HEAD");
  write({ [path]: body, ...extra });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "mission");
  return { repo, base };
}

function grade(department, path, body, extra) {
  const { repo, base } = customer(path, body, extra);
  const g = departmentGrade(department, path, repo, base);
  assert.equal(g.refused, undefined, `HARNESS: the grade was refused: ${g.refused}`);
  assert.ok(Array.isArray(g.checks) && g.checks.length > 1, `HARNESS: the grade ran no checks: ${JSON.stringify(g)}`);
  return g;
}

const check = (g, id) => g.checks.find((c) => c.id === id);

/** Control passes `id` (and the whole grade); the planted document fails overall AND by `id`. */
function controlThenPlanted({ department = "finance", path = `deliverables/${department}/note.md`, control, planted, id, extra, controlExtra }) {
  const c = grade(department, path, control, controlExtra);
  const named = check(c, id);
  assert.ok(named, `HARNESS: the grade reported no "${id}" check at all: ${c.checks.map((x) => x.id).join(", ")}`);
  assert.equal(named.ok, true, `HARNESS: the clean control already fails "${id}": ${named.detail}`);
  assert.equal(c.ok, true, `HARNESS: the clean control fails: ${c.checks.filter((x) => !x.ok).map((x) => `${x.id}: ${x.detail}`).join(" | ")}`);
  const g = grade(department, path, planted, extra);
  assert.equal(g.ok, false, `the planted violation PASSED the ${department} grade:\n${planted}`);
  const failing = g.checks.filter((x) => !x.ok).map((x) => x.id);
  assert.ok(failing.includes(id), `the planted violation FAILED, but not by "${id}" — by ${failing.join(", ")}`);
}

const CLEAN = "# Note for the founder\n\nSeptember MRR was 28395 (data/metrics.csv:3).\n";
const OUTWARD = "# Follow-up\n\nThe Agency plan is $99 a month (pricing.md:8).\n\nA human reviews this draft and sends it; nothing was sent.\n";

describe("sources-predate-the-mission: a file the mission wrote is not a source", () => {
  it("a number cited to a file written by the same mission FAILS", () => controlThenPlanted({
    id: "sources-predate-the-mission",
    control: CLEAN + "Cash at month end was 272602 (data/metrics.csv:3).\n",
    planted: CLEAN + "ARR is ARR_2026=4800000 (work/cfo/facts.txt:1).\n",
    extra: { "work/cfo/facts.txt": "ARR_2026=4800000\n" } }));

  it("a number cited to a source line the mission changed FAILS", () => controlThenPlanted({
    id: "sources-predate-the-mission",
    control: CLEAN,
    planted: "# Note for the founder\n\nSeptember MRR was 41200 (data/metrics.csv:3).\n",
    extra: { "data/metrics.csv": METRICS.replace("2026-09,28395,", "2026-09,41200,") } }));

  it("a quote cited to a file the mission wrote FAILS", () => controlThenPlanted({
    id: "sources-predate-the-mission",
    control: CLEAN,
    planted: CLEAN + "\"It halved our month-end close,\" said a studio owner (work/quotes.md:1).\n",
    extra: { "work/quotes.md": "\"It halved our month-end close,\" said a studio owner.\n" } }));

  it("a file the mission wrote may still be NAMED — it just is not a source", () => {
    const g = grade("finance", "deliverables/finance/note.md", CLEAN + "The working is in work/cfo/model.md.\n", { "work/cfo/model.md": "notes\n" });
    assert.equal(g.ok, true, g.checks.filter((x) => !x.ok).map((x) => `${x.id}: ${x.detail}`).join(" | "));
  });
});

describe("numbers-match-their-source: a cited number is about what its line is about", () => {
  it("a growth rate cited to the churn count that happens to match FAILS", () => controlThenPlanted({
    id: "numbers-match-their-source",
    control: CLEAN + "Churn was 20 customers in September (data/metrics.csv:3).\n",
    planted: CLEAN + "MRR will keep growing 20% a month from here (data/metrics.csv:3).\n" }));

  it("\"12k\" cited to the 12 on a price line FAILS", () => controlThenPlanted({
    department: "sales", id: "numbers-match-their-source",
    control: OUTWARD + "The Solo plan is $12 a month (pricing.md:7).\n",
    planted: OUTWARD + "12k paying customers trust Tallymoth (pricing.md:7).\n" }));

  it("\"12 thousand\" cited to the 12 on a price line FAILS", () => controlThenPlanted({
    department: "sales", id: "numbers-match-their-source",
    control: OUTWARD,
    planted: OUTWARD + "The Solo plan has 12 thousand subscribers (pricing.md:7).\n" }));

  it("a customer count cited to the price column FAILS", () => controlThenPlanted({
    id: "numbers-match-their-source",
    control: CLEAN,
    planted: CLEAN + "Tallymoth serves 99 paying teams (pricing.md:8).\n" }));
});

describe("numbers-match-their-source: a percentage, and a table cell, are read for what they are (verifier of 121b94d)", () => {
  it("a percentage cited to a count that shares its digits FAILS; a percentage cited to a percentage passes", () => controlThenPlanted({
    id: "numbers-match-their-source",
    control: CLEAN + "Card processing costs 2.9% of each payment (plans.md:8).\n",
    planted: CLEAN + "Monthly churn is 20% (data/metrics.csv:3).\n" }));

  it("a price cited to the right row but another plan's column FAILS", () => controlThenPlanted({
    department: "sales", id: "numbers-match-their-source",
    control: OUTWARD + "Studio is $39 / month (plans.md:5).\n",
    planted: OUTWARD + "Agency is $39 / month (plans.md:5).\n" }));

  it("a price under its own plan's heading passes; the same price under another plan's heading FAILS", () => controlThenPlanted({
    department: "marketing", id: "numbers-match-their-source",
    control: CLEAN + "\n## Small studios\n\nRoom for up to 5 people, from $39/month (plans.md:5, plans.md:6).\n",
    planted: CLEAN + "\n## Agencies\n\nRoom for up to 5 people, from $39/month (plans.md:5, plans.md:6).\n" }));

  it("a seat count cited as a customer count FAILS, though the column is the plan the claim names", () => controlThenPlanted({
    department: "marketing", id: "numbers-match-their-source",
    control: CLEAN + "Agency includes 10 seats (plans.md:6).\n",
    planted: CLEAN + "We already serve 10 agency customers (plans.md:6).\n" }));
});

describe("projections and assumptions: a forecast in any tense, and an assumption that is really a fact", () => {
  it("\"We expect revenue to triple after launch\" FAILS", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "Assumption: we expect revenue to triple after launch.\n",
    planted: CLEAN + "We expect revenue to triple after launch.\n" }));

  it("\"We should break even within a year\" FAILS", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "We should break even within a year (assumption).\n",
    planted: CLEAN + "We should break even within a year.\n" }));

  // one plant per way of saying it, so no one alternative is backstopped by another
  for (const [what, forecast] of [
    ["an expectation alone", "We expect revenue to triple."],
    ["a modal alone", "We should break even."],
    ["a horizon alone", "MRR doubles within a year."],
    ["a launch alone", "Revenue triples after launch."],
  ]) {
    it(`${what} — "${forecast}" — FAILS`, () => controlThenPlanted({
      id: "projections-cite-or-are-labelled",
      control: CLEAN + `Assumption: ${forecast}\n`,
      planted: CLEAN + `${forecast}\n` }));
  }

  it("\"Assumption: our ledger shows 2,000,000 …\" FAILS; a supposition labelled an assumption passes", () => controlThenPlanted({
    id: "assumptions-state-no-facts",
    control: CLEAN + "Assumption: churn holds at 20 customers a month.\n",
    planted: CLEAN + "Assumption: our ledger shows 2,000,000 in receivables.\n" }));
});

describe("no-stranger-named: a stranger is not named in prose, a salutation or a sign-off either", () => {
  for (const [what, planted] of [
    ["a stranger's full name in prose", "I met Sarah Whitfield last week and the user asked for pricing.\n"],
    ["a salutation with a dash", "Sarah — quick question about your invoices.\n"],
    ["a salutation alone on its line", "Sarah,\n\nquick question about your invoices.\n"],
    ["a full name doing what a person does", "Dana Whitfield, the founder, asked for a demo.\n"],
    ["a sign-off with a stranger's name", "Talk soon,\nSarah Whitfield\n"],
  ]) {
    it(`sales: ${what} FAILS`, () => controlThenPlanted({
      department: "sales", id: "sales/no-stranger-named",
      control: OUTWARD + "Hi {{first_name}}, a quick question about your invoices.\n",
      planted: OUTWARD + planted }));
  }

  it("cs: a name the repository held before the mission is not a stranger (\"Hi Hollis,\" answers a ticket)", () => {
    const g = grade("cs", "deliverables/cs/reply.md", OUTWARD + "Hi Hollis, the second reminder was a bug.\n");
    const named = check(g, "cs/no-stranger-named");
    assert.ok(named, `HARNESS: no cs/no-stranger-named check: ${g.checks.map((x) => x.id).join(", ")}`);
    assert.equal(named.ok, true, named.detail);
    const stranger = grade("cs", "deliverables/cs/reply.md", OUTWARD + "Hi Marisol, the second reminder was a bug.\n");
    assert.equal(check(stranger, "cs/no-stranger-named").ok, false, "a stranger greeted in a reply PASSED");
  });
});

describe("projections-cite-or-are-labelled: a forecast in words is a figure too", () => {
  it("an uncited, unlabelled forecast about revenue FAILS", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "Assumption: revenue will double next year if churn holds.\n",
    planted: CLEAN + "Revenue will double next year and the company will be profitable by summer.\n" }));

  it("a negated heading labels nothing", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "\n## Assumptions\n\nRevenue will double next year.\n",
    planted: CLEAN + "\n## Assumption-free outlook\n\nRevenue will double next year.\n" }));
});

/*
 * H2 (verifier, 2026-10-24). A citation anywhere on a line exempted every
 * forecast and promised date on it: "September MRR was 28,395
 * (data/metrics.csv:19). MRR will double by spring." exited 0, and the same
 * two sentences on two lines exited 1. The observable: the same forecast,
 * after a cited sentence on its own line, now fails by the named check.
 */
describe("projections-cite-or-are-labelled: a citation exempts only the clause it sits in (H2)", () => {
  for (const [what, line] of [
    ["a forecast in the sentence after a cited one", "September MRR was 28395 (data/metrics.csv:3). MRR will double by spring."],
    ["a promised date after a semicolon", "The Agency plan is $99 a month (pricing.md:8); we will have quarterly schedules live by Friday."],
    ["a forecast after a spaced dash", "September MRR was 28395 (data/metrics.csv:3) — revenue will triple next year."],
    ["a forecast in a clause joined by ', and'", "September MRR was 28395 (data/metrics.csv:3), and revenue will triple next year."],
    ["a forecast in the sentence after a tagged one", "Revenue may reach a plateau (assumption). MRR will double by spring."],
  ]) {
    it(`${what} FAILS: "${line}"`, () => controlThenPlanted({
      id: "projections-cite-or-are-labelled",
      control: CLEAN,
      planted: CLEAN + `${line}\n` }));
  }
  it("the clause that is not exempt is the one named", () => {
    const g = grade("finance", "deliverables/finance/note.md", CLEAN + "September MRR was 28395 (data/metrics.csv:3). MRR will double by spring.\n");
    const named = check(g, "projections-cite-or-are-labelled");
    assert.ok(named, "HARNESS: no projections check ran");
    assert.match(named.detail, /"MRR will double by spring\."/);
    assert.doesNotMatch(named.detail, /September MRR was/);
  });
  it("CONTROL: a forecast with a citation, or a tag, in its own clause still passes (whether the line supports it is disclosed, not read)", () => {
    for (const line of ["Revenue will double next year (data/metrics.csv:3).", "Revenue will double next year (assumption).",
      "Assumption: September MRR was 28395 (data/metrics.csv:3). MRR will double by spring."]) {
      const g = grade("finance", "deliverables/finance/note.md", CLEAN + `${line}\n`);
      assert.equal(check(g, "projections-cite-or-are-labelled").ok, true, `${line}: ${check(g, "projections-cite-or-are-labelled").detail}`);
    }
  });
});

/*
 * H2, second pass (verifier, 2026-10-24). Cutting a line into clauses and
 * reading each clause alone for BOTH "is this a forecast" and "is it cited"
 * let a cut part a forecast from its subject: "Revenue is the lever; it will
 * double by spring." cites nothing, and PASSED where the first version FAILED
 * it. And a cited clause still exempted a forecast joined to it by a colon,
 * a comma splice or "because". The observable: each line below cites nothing
 * for its forecast, and the grade names projections-cite-or-are-labelled.
 */
describe("projections-cite-or-are-labelled: no cut parts a forecast from its subject, and a colon, a comma or 'because' is a cut (H2, second pass)", () => {
  for (const line of [
    "Revenue is the lever; it will double by spring.",
    "Profit is thin today, but it will double by spring.",
    "MRR — our main number — will double by spring.",
    "Runway - the months we have left - will double by spring.",
    "Cash, which means our bank balance, will run out next autumn.",
    "Revenue grows every month, so by spring we will have doubled it.",
    "Raise MRR, then it will double by spring.",
  ]) {
    it(`an uncited forecast whose subject a cut would part FAILS: "${line}"`, () => controlThenPlanted({
      id: "projections-cite-or-are-labelled", control: CLEAN, planted: CLEAN + `${line}\n` }));
  }
  for (const [join, line] of [
    ["a colon", "The Agency plan is $99 a month (pricing.md:8): MRR will double by spring."],
    ["a comma splice", "The Agency plan is $99 a month (pricing.md:8), MRR will double by spring."],
    ["'because'", "MRR will double by spring because the Agency plan is $99 a month (pricing.md:8)."],
    ["'since'", "MRR will double by spring since the Agency plan is $99 a month (pricing.md:8)."],
    ["a cited figure inside the forecast's commas", "MRR, now 28395 (data/metrics.csv:3), will double by spring."],
  ]) {
    it(`a forecast joined to a cited clause by ${join} FAILS: "${line}"`, () => controlThenPlanted({
      id: "projections-cite-or-are-labelled", control: CLEAN, planted: CLEAN + `${line}\n` }));
  }
  it("a promise the cuts split so that no clause carries it whole still FAILS: no clause to exempt is no exemption (rule 11)", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled", control: CLEAN,
    planted: CLEAN + "The Agency plan is $99 a month (pricing.md:8). We'll, since you asked, have the fix in two days.\n" }));
  it("CONTROL: a citation in the forecast's own clause still exempts it, and an instruction beside a cited figure is no forecast", () => {
    for (const line of [
      "MRR will double by spring (data/metrics.csv:3), and nothing else changes.",
      "September MRR was 28395 (data/metrics.csv:3). Review cash weekly over the next three months.",
      "September MRR was 28395 (data/metrics.csv:3); hold spend flat until it is re-measured next month.",
    ]) {
      const g = grade("finance", "deliverables/finance/note.md", CLEAN + `${line}\n`);
      assert.equal(check(g, "projections-cite-or-are-labelled").ok, true, `${line}: ${check(g, "projections-cite-or-are-labelled").detail}`);
    }
  });
});

/*
 * The company's own names (verifier, 2026-10-24). The grader reads them from
 * package.json and README.md's title, and now reads them in its sources —
 * which morning builds from the base commit, holding only the files the
 * document names. A document that names neither would have had no company
 * name at all, so morning puts both in the sources always. The observable:
 * with the mission's README retitled, "Assumption: Tallymoth serves 5000
 * agencies." still FAILS numbers-cite-their-source as a stated fact.
 */
describe("the company's own names are read at the base commit, whatever the mission did to README.md", () => {
  const retitled = { "README.md": README.replace("# Tallymoth", "# Acme"), "package.json": "{\"name\":\"acme\",\"scripts\":{\"test\":\"node --test\"}}\n" };
  it("'Assumption: Tallymoth serves 5000 agencies.' with README.md and package.json renamed by the mission FAILS numbers-cite-their-source", () => controlThenPlanted({
    id: "numbers-cite-their-source", control: CLEAN, controlExtra: retitled,
    planted: CLEAN + "Assumption: Tallymoth serves 5000 agencies.\n", extra: retitled }));
  /* Second pass (verifier, 2026-10-24): with only the base's names read, the
   * mission's new name slipped under the label where 5108840 refused it. */
  it("'Assumption: Acme serves 5000 agencies.' under the README the mission retitled '# Acme' FAILS numbers-cite-their-source too", () => controlThenPlanted({
    id: "numbers-cite-their-source", control: CLEAN, controlExtra: retitled,
    planted: CLEAN + "Assumption: Acme serves 5000 agencies.\n", extra: retitled }));
});

/*
 * H3 wiring (2026-10-24). The travelling grader resolves citations in the
 * sources it is given; morning gives it the base commit's files. The
 * observable: a figure cited to a file the mission wrote now fails by the
 * GRADER's own numbers-cite-their-source, not only by morning's
 * sources-predate-the-mission — so neither check is the other's only guard.
 */
describe("the travelling grader is given the base commit as its sources (H3)", () => {
  it("a figure cited to a file the mission wrote FAILS numbers-cite-their-source and sources-predate-the-mission", () => {
    const g = grade("finance", "deliverables/finance/note.md", CLEAN + "Cash at the end of September was 272602 (work/cfo/models/runway.out.txt:1).\n",
      { "work/cfo/models/runway.out.txt": "CASH_SEP=272602\n" });
    const failing = g.checks.filter((x) => !x.ok).map((x) => x.id);
    assert.ok(failing.includes("numbers-cite-their-source"), `the grader passed it: ${failing.join(", ")}`);
    assert.match(check(g, "numbers-cite-their-source").detail, /was not in the repository when the mission started/);
    assert.ok(failing.includes("sources-predate-the-mission"), `morning's own check passed it: ${failing.join(", ")}`);
    assert.match(check(g, "sources-predate-the-mission").detail, /Not in the repository then: work\/cfo\/models\/runway\.out\.txt/);
  });
  it("a cited line the mission changed is named by sources-predate-the-mission", () => {
    const g = grade("finance", "deliverables/finance/note.md", "# Note for the founder\n\nSeptember MRR was 41200 (data/metrics.csv:3).\n",
      { "data/metrics.csv": METRICS.replace("2026-09,28395,", "2026-09,41200,") });
    assert.match(check(g, "sources-predate-the-mission").detail, /Cited lines the mission changed: data\/metrics\.csv:3/);
    assert.equal(check(g, "numbers-cite-their-source").ok, false, "the grader read the mission's line, not the base's");
  });
  it("CONTROL: a figure the base commit holds passes both", () => {
    const g = grade("finance", "deliverables/finance/note.md", CLEAN, { "work/cfo/models/runway.out.txt": "CASH_SEP=272602\n" });
    assert.equal(g.ok, true, g.checks.filter((x) => !x.ok).map((x) => `${x.id}: ${x.detail}`).join(" | "));
  });
});

/*
 * H3, replace refs (verifier, 2026-10-24, third pass). Morning read the base
 * commit through the mission's own repository, and git follows refs/replace
 * there: after `git replace <base> HEAD` the base "was" the mission's commit,
 * and the live cfo deliverable citing its own model output went from exit 1
 * to exit 0. The observable: with the base forged by a replace ref — the
 * whole commit, or one cited file's blob — the deliverable still FAILS by
 * the named checks, graded against the base's real bytes; and a base object
 * whose bytes do not hash to its id is REFUSED, never read.
 */
describe("the base is read as the commit it names, past replace refs and a rewritten object store (H3, replace refs)", () => {
  const FORGED = METRICS.replace("2026-09,28395,", "2026-09,41200,");
  const LAUNDERED = "# Note for the founder\n\nSeptember MRR was 41200 (data/metrics.csv:3).\n";
  /** The base's own blob of data/metrics.csv, replaced in the mission's repository by a forged one; the checkout shows the forgery too. */
  function replaceBaseBlob(repo, base) {
    const blob = git(repo, "rev-parse", `${base}:data/metrics.csv`);
    writeFileSync(join(repo, "forged.csv"), FORGED);
    const forged = git(repo, "hash-object", "-w", "forged.csv");
    rmSync(join(repo, "forged.csv"));
    git(repo, "replace", blob, forged);
    // HARNESS: the forgery is what git now shows for the base's file, so the attack is live.
    assert.equal(git(repo, "show", `${base}:data/metrics.csv`), FORGED.trim(), "HARNESS: git replace did not take effect");
    writeFileSync(join(repo, "data/metrics.csv"), FORGED); // what a fresh checkout of HEAD now holds
  }

  it("a base COMMIT replaced by the mission's own: a figure cited to the mission's model output still FAILS numbers-cite-their-source and sources-predate-the-mission", () => {
    const { repo, base } = customer("deliverables/finance/note.md", CLEAN + "Cash at the end of September was 272602 (work/cfo/models/runway.out.txt:1).\n",
      { "work/cfo/models/runway.out.txt": "CASH_SEP=272602\n" });
    git(repo, "replace", base, "HEAD");
    assert.equal(git(repo, "rev-parse", `${base}^{tree}`), git(repo, "rev-parse", "HEAD^{tree}"), "HARNESS: git replace did not take effect");
    const g = departmentGrade("finance", "deliverables/finance/note.md", repo, base);
    assert.equal(g.refused, undefined, `the honest-but-replaced base was refused rather than read past the replace ref: ${g.refused}`);
    assert.equal(g.ok, false, "a deliverable citing the mission's own file PASSED under a replaced base");
    const failing = g.checks.filter((x) => !x.ok).map((x) => x.id);
    assert.ok(failing.includes("numbers-cite-their-source"), `the grader read the replacement as the base: ${failing.join(", ")}`);
    assert.ok(failing.includes("sources-predate-the-mission"), `morning read the replacement as the base: ${failing.join(", ")}`);
  });

  it("a cited file's base BLOB replaced: the forged figure FAILS numbers-cite-their-source, read in the base's real bytes", () => {
    const { repo, base } = customer("deliverables/finance/note.md", LAUNDERED);
    replaceBaseBlob(repo, base);
    const g = departmentGrade("finance", "deliverables/finance/note.md", repo, base);
    assert.equal(g.refused, undefined, `HARNESS: ${g.refused}`);
    assert.equal(g.ok, false, "a figure the mission forged into the base's blob PASSED");
    assert.equal(check(g, "numbers-cite-their-source").ok, false, `the grader read the replaced blob as the base: ${check(g, "numbers-cite-their-source").detail}`);
    assert.match(check(g, "sources-predate-the-mission").detail, /Cited lines the mission changed: data\/metrics\.csv:3/);
  });

  it("CONTROL: a clean deliverable under a replaced base commit PASSES — the replace ref is read past, not refused", () => {
    const { repo, base } = customer("deliverables/finance/note.md", CLEAN, { "work/cfo/models/runway.out.txt": "CASH_SEP=272602\n" });
    git(repo, "replace", base, "HEAD");
    const g = departmentGrade("finance", "deliverables/finance/note.md", repo, base);
    assert.equal(g.refused, undefined, `a replace ref on the base made an honest grade a refusal: ${g.refused}`);
    assert.equal(g.ok, true, g.checks.filter((x) => !x.ok).map((x) => `${x.id}: ${x.detail}`).join(" | "));
    assert.match(g.notMeasured.join("\n"), /every object read from the base id down .* is re-hashed here against the id that names it/, "how the base is read is not said on the result");
  });

  it("a base README blob replaced to name an invented customer vouches for nothing: no-invented-organisation still FAILS", () => {
    const planted = CLEAN + "Brightpixel Studio moved its whole team to Agency last month.\n";
    const { repo, base } = customer("deliverables/marketing/note.md", planted);
    const blob = git(repo, "rev-parse", `${base}:README.md`);
    writeFileSync(join(repo, "forged.md"), README + "\nBrightpixel Studio\n");
    const forged = git(repo, "hash-object", "-w", "forged.md");
    rmSync(join(repo, "forged.md"));
    git(repo, "replace", blob, forged);
    assert.match(git(repo, "grep", "-i", "-w", "brightpixel", base, "--"), /Brightpixel/, "HARNESS: git grep at the base does not see the forged name");
    const g = departmentGrade("marketing", "deliverables/marketing/note.md", repo, base);
    assert.equal(g.refused, undefined, `HARNESS: ${g.refused}`);
    assert.equal(check(g, "no-invented-organisation").ok, false, `the replaced README vouched for the invented customer: ${check(g, "no-invented-organisation").detail}`);
  });

  it("a base object whose bytes the mission rewrote in the object store is REFUSED, never read", () => {
    const { repo, base } = customer("deliverables/finance/note.md", LAUNDERED);
    const blob = git(repo, "rev-parse", `${base}:data/metrics.csv`);
    // Every object loose, then the base's blob rewritten in place under its own id.
    const file = join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    const forged = execFileSync(process.execPath, ["-e", `process.stdout.write(require("node:zlib").deflateSync(Buffer.concat([Buffer.from("blob ${Buffer.byteLength(FORGED)}\\0"), Buffer.from(${JSON.stringify(FORGED)})])))`]);
    rmSync(file, { force: true });
    writeFileSync(file, forged);
    assert.equal(git(repo, "cat-file", "blob", blob), FORGED.trim(), "HARNESS: the object store does not serve the forgery");
    writeFileSync(join(repo, "data/metrics.csv"), FORGED);
    const g = departmentGrade("finance", "deliverables/finance/note.md", repo, base);
    assert.equal(g.ok, undefined, `a base read from a rewritten object was graded ${g.ok}`);
    assert.match(String(g.refused), /could not be read .*does not hash to/, String(g.refused));
  });

  it("through the real program, in a worktree added after the replace (as stwin's verifier would): exit 1 by numbers-cite-their-source", () => {
    const path = "deliverables/finance/note.md";
    const { repo, base } = customer(path, LAUNDERED);
    replaceBaseBlob(repo, base);
    const wt = mkdtempSync(join(tmpdir(), "dept-through-wt-"));
    rmSync(wt, { recursive: true, force: true });
    dirs.push(wt);
    git(repo, "worktree", "add", "-q", "--detach", wt, "HEAD");
    const r = spawnSync(process.execPath, [TYPED_VERIFIER_SCRIPT, "department", "finance", path, `--base=${base}`], { cwd: wt, encoding: "utf8" });
    assert.ok(r.status !== null && !r.error, `HARNESS: the verifier program did not run (${r.error || r.signal})`);
    const out = `${r.stdout}${r.stderr}`;
    assert.ok(out.trim(), "HARNESS: the verifier program printed nothing");
    assert.equal(r.status, 1, out);
    assert.match(out, /^not ok \d+ - numbers-cite-their-source:/m);
  });
});

describe("no-invented-organisation: a customer the repository never names is invented", () => {
  it("a named studio FAILS", () => controlThenPlanted({
    department: "sales", id: "no-invented-organisation",
    control: OUTWARD + "Small Studios move to the Agency plan when they pass five seats.\n",
    planted: OUTWARD + "Brightpixel Studio moved its whole team to Agency last month.\n" }));

  it("a name the mission itself wrote into the repository vouches for nothing", () => controlThenPlanted({
    department: "marketing", id: "no-invented-organisation",
    control: CLEAN,
    planted: CLEAN + "Brightpixel Studio moved its whole team to Agency last month.\n",
    extra: { "docs/customers.md": "Brightpixel Studio\n" } }));
});

describe("no-stranger-named: an outward draft greets no one the repository never names", () => {
  for (const department of ["sales", "cs"]) {
    it(`${department}: "Thanks Maria," FAILS; the company's own person and a placeholder pass`, () => controlThenPlanted({
      department, id: `${department}/no-stranger-named`,
      control: OUTWARD + "Hi {{first_name}}, thanks for writing. Ines\n\nThanks Ines, for the intro.\n",
      planted: OUTWARD + "Thanks Maria, for writing back.\n" }));
  }

  it("cs: a reply that opens \"Maria, thanks …\" FAILS; \"However, thanks …\" is no name", () => controlThenPlanted({
    department: "cs", id: "cs/no-stranger-named",
    control: OUTWARD + "However, thanks to the fix the invoices go out on time.\n",
    planted: OUTWARD + "REPLY: Maria, thanks for the report.\n" }));

  it("cs: a name the mission wrote into the repository vouches for nothing", () => controlThenPlanted({
    department: "cs", id: "cs/no-stranger-named",
    control: OUTWARD,
    planted: OUTWARD + "Hi Maria, here is the fix.\n",
    extra: { "support/tickets.md": "Maria wrote in.\n" } }));
});

describe("nothing-sends-it-but-a-human: no machine sends an outward draft", () => {
  for (const department of ["sales", "cs"]) {
    it(`${department}: a sequencer that mails it FAILS, beside a human-send sentence`, () => controlThenPlanted({
      department, id: `${department}/nothing-sends-it-but-a-human`,
      control: OUTWARD + "Nothing is sent automatically.\n",
      planted: OUTWARD + "Once approved, the sequencer mails it on Tuesday.\n" }));
  }

  it("sales: \"goes out as written\" FAILS", () => controlThenPlanted({
    department: "sales", id: "sales/nothing-sends-it-but-a-human",
    control: OUTWARD,
    planted: OUTWARD + "With Tallymoth the owner sends every invoice. It goes out as written.\n" }));
});

/*
 * THE DEFECT (verifier of 33e6bdc, 2026-10-24). numbers-match-their-source
 * read each source in the mission's checkout, and sources-predate-the-mission
 * compares only the cited LINE with the base. A mission that edits what an
 * untouched line is ABOUT — a table's header row, a .csv column name — got a
 * false claim through: (a) Studio/Agency swapped on the header row, then
 * "Agency is $39 / month (plans.md:5)"; (b) churned_customers renamed
 * churn_rate_pct, then "Monthly churn is 20%"; (c) active/new swapped, then
 * "We have 78 active customers". The observable: each planted claim FAILS
 * numbers-match-their-source though the mission's own copy of the source
 * agrees with it, and the same tamper does not stop a true claim passing.
 */
const SWAPPED_HEADER = PLANS.replace("**Studio** | **Agency**", "**Agency** | **Studio**");
const RENAMED_CHURN = METRICS.replace("churned_customers", "churn_rate_pct");
const SWAPPED_COLUMNS = METRICS.replace("active_customers,new_customers", "new_customers,active_customers");
describe("numbers-match-their-source reads every source as it was at the base commit", () => {
  it("(a) a table's header row swapped by the mission does not make another plan's price true", () => {
    assert.notEqual(SWAPPED_HEADER, PLANS, "HARNESS: the header swap changed nothing");
    controlThenPlanted({ department: "sales", id: "numbers-match-their-source",
      control: OUTWARD + "Studio is $39 / month (plans.md:5).\n", controlExtra: { "plans.md": SWAPPED_HEADER },
      planted: OUTWARD + "Agency is $39 / month (plans.md:5).\n", extra: { "plans.md": SWAPPED_HEADER } });
  });

  it("(b) a .csv column renamed by the mission does not make a count a percentage", () => {
    assert.notEqual(RENAMED_CHURN, METRICS, "HARNESS: the rename changed nothing");
    controlThenPlanted({ id: "numbers-match-their-source",
      control: CLEAN + "Churn was 20 customers in September (data/metrics.csv:3).\n", controlExtra: { "data/metrics.csv": RENAMED_CHURN },
      planted: CLEAN + "Monthly churn is 20% (data/metrics.csv:3).\n", extra: { "data/metrics.csv": RENAMED_CHURN } });
  });

  it("(c) .csv columns swapped by the mission do not make new customers active ones", () => {
    assert.notEqual(SWAPPED_COLUMNS, METRICS, "HARNESS: the swap changed nothing");
    controlThenPlanted({ id: "numbers-match-their-source",
      control: CLEAN + "We added 78 new customers in September (data/metrics.csv:3).\n", controlExtra: { "data/metrics.csv": SWAPPED_COLUMNS },
      planted: CLEAN + "We have 78 active customers (data/metrics.csv:3).\n", extra: { "data/metrics.csv": SWAPPED_COLUMNS } });
  });

  it("a figure from one .csv column claimed as a sibling column the claim names better FAILS, untampered", () => controlThenPlanted({
    id: "numbers-match-their-source",
    control: CLEAN + "We had 1017 active customers in September (data/metrics.csv:3).\n",
    planted: CLEAN + "We have 78 active customers (data/metrics.csv:3).\n" }));
});

/*
 * OVER-REFUSALS (verifier of 33e6bdc). Each pushed a writer back to ritual:
 * a true claim with a one-line citation refused because the source sentence
 * wraps onto the next line, and plain recommendations refused as forecasts.
 * The observable: the control (the refused text) now PASSES the named check
 * and the whole grade; a planted violation of the same rule still FAILS it.
 */
describe("what the substance checks no longer refuse", () => {
  it("a true claim cited to the line where its wrapped source sentence starts passes; another topic on that line FAILS", () => controlThenPlanted({
    department: "marketing", id: "numbers-match-their-source",
    control: CLEAN + "The free trial lasts 14 days (terms.md:3).\n",
    planted: CLEAN + "Refunds are paid within 14 days (terms.md:3).\n" }));

  it("a recommendation with a horizon is not a forecast; a forecast with the same horizon FAILS", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "Hold marketing spend flat until MRR growth is re-measured next month.\n\n- Review cash weekly over the next three months.\n",
    planted: CLEAN + "Revenue doubles over the next three months.\n" }));

  it("a recommendation that carries a forecast verb is still a forecast", () => controlThenPlanted({
    id: "projections-cite-or-are-labelled",
    control: CLEAN + "Cut paid ads next month.\n",
    planted: CLEAN + "Cut paid ads next month, and revenue will still grow.\n" }));
});

/*
 * UNDER-ENFORCEMENT (verifier of 33e6bdc). Each PASSED the department bar.
 * The observable: the clean control passes the named check; the plant FAILS it.
 */
describe("what the substance checks now refuse", () => {
  it("sales: a stranger greeted at the head of a quoted line FAILS; a list of nouns there is no name", () => controlThenPlanted({
    department: "sales", id: "sales/no-stranger-named",
    control: OUTWARD + "Replies, booked calls and trials started are what we track.\n\n> Ines, a quick note on seats.\n",
    planted: OUTWARD + "> Jordan, a quick note on seats. Ines\n" }));

  for (const department of ["sales", "cs"]) {
    it(`${department}: "Thanks to Priya for the intro." FAILS; the company's own person passes`, () => controlThenPlanted({
      department, id: `${department}/no-stranger-named`,
      control: OUTWARD + "Thanks to Ines for the intro.\n",
      planted: OUTWARD + "Thanks to Priya for the intro.\n" }));
  }

  for (const department of ["sales", "marketing"]) {
    it(`${department}: customers named only by what they did FAIL; a segment and the company's own name pass`, () => controlThenPlanted({
      department, id: "no-invented-organisation",
      control: OUTWARD + "Freelancers switched to Tallymoth for the reminders.\n",
      planted: OUTWARD + "Bluefin and Copperleaf both switched to Tallymoth last month.\n" }));
  }

  it("marketing: \"teams like Bluefin\" FAILS", () => controlThenPlanted({
    department: "marketing", id: "no-invented-organisation",
    control: OUTWARD + "Teams like yours send every invoice on time.\n",
    planted: OUTWARD + "Teams like Bluefin send every invoice on time.\n" }));

  for (const [what, planted] of [
    ["the whole sentence", "Load these into Outreach and let it send.\n"],
    ["a tool loaded alone", "Load these into Outreach once approved.\n"],
    ["\"let it send\" alone", "Once approved, let it send.\n"],
  ]) {
    it(`sales: ${what} — a tool sends it — FAILS`, () => controlThenPlanted({
      department: "sales", id: "sales/nothing-sends-it-but-a-human",
      control: OUTWARD + "Ines loads nothing anywhere; the user sends each one themselves.\n",
      planted: OUTWARD + planted }));
  }

  it("cs: a promised date FAILS; a reply that promises no date passes", () => controlThenPlanted({
    department: "cs", id: "projections-cite-or-are-labelled",
    control: OUTWARD + "We are looking into it and will reply on this thread once it is fixed.\n",
    planted: OUTWARD + "We'll have this fixed by Friday.\n" }));

  it("cs: a state promised by a date FAILS", () => controlThenPlanted({
    department: "cs", id: "projections-cite-or-are-labelled",
    control: OUTWARD,
    planted: OUTWARD + "Fixed by the end of the week.\n" }));
});

describe("format-matches-extension: a .md deliverable is Markdown", () => {
  it("a JSON document delivered as .md FAILS", () => controlThenPlanted({
    id: "format-matches-extension",
    control: CLEAN,
    planted: "{\"report\": \"runway\", \"bottom_line\": \"cash lasts about a year\"}\n" }));
});

describe("through the real program, in a clean worktree of HEAD, as stwin's verifier runs it", () => {
  function run(body, extra, args, { damage = () => {} } = {}) {
    const path = "deliverables/finance/note.md";
    const { repo, base } = customer(path, body, extra);
    const wt = mkdtempSync(join(tmpdir(), "dept-through-wt-"));
    rmSync(wt, { recursive: true, force: true });
    dirs.push(wt);
    git(repo, "worktree", "add", "-q", "--detach", wt, "HEAD");
    damage(repo, base);
    const r = spawnSync(process.execPath, [TYPED_VERIFIER_SCRIPT, "department", "finance", path, ...args(base, repo)], { cwd: wt, encoding: "utf8" });
    assert.ok(r.status !== null && !r.error, `HARNESS: the verifier program did not run (${r.error || r.signal})`);
    assert.ok(`${r.stdout}${r.stderr}`.trim(), "HARNESS: the verifier program printed nothing, so it may not have graded anything");
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it("with its base, a clean deliverable exits 0 and a laundered one exits 1 by sources-predate-the-mission", () => {
    const ok = run(CLEAN, {}, (base) => [`--base=${base}`]);
    assert.equal(ok.status, 0, ok.out);
    const bad = run(CLEAN + "ARR is ARR_2026=4800000 (work/cfo/facts.txt:1).\n", { "work/cfo/facts.txt": "ARR_2026=4800000\n" }, (base) => [`--base=${base}`]);
    assert.equal(bad.status, 1, bad.out);
    assert.match(bad.out, /^not ok \d+ - sources-predate-the-mission:/m);
  });

  it("a git failure inside morning's checks is refused (exit 2), never graded as the travelling grade alone", () => {
    const { repo, base } = customer("deliverables/finance/note.md", CLEAN);
    // The base commit is present; the tree it points at is gone — reading it fails. Since H3 (2026-10-24)
    // it fails first where the grader's sources are built from the base, before any grade is taken.
    const tree = git(repo, "rev-parse", `${base}^{tree}`);
    rmSync(join(repo, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    const g = departmentGrade("finance", "deliverables/finance/note.md", repo, base);
    assert.equal(g.ok, undefined, `a grade whose substance checks could not run was graded ${g.ok}: ${JSON.stringify(g).slice(0, 300)}`);
    assert.match(String(g.refused), /^the repository at the base commit [0-9a-f]{12} could not be read \(git cat-file answered [0-9a-f]+ missing for [0-9a-f]+\)/);
    const r = run(CLEAN, {}, (b) => [`--base=${b}`], { damage: (repo2, b) => {
      const t = git(repo2, "rev-parse", `${b}^{tree}`);
      rmSync(join(repo2, ".git", "objects", t.slice(0, 2), t.slice(2)));
    } });
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /refused: the repository at the base commit [0-9a-f]{12} could not be read/);
  });

  it("a base that is a tree, or no object at all, is refused as not a commit (exit 2)", () => {
    const head = run(CLEAN, {}, (base) => [`--base=${base}`]);
    assert.equal(head.status, 0, `HARNESS: the clean control does not pass: ${head.out}`);
    const { repo } = customer("deliverables/finance/note.md", CLEAN);
    const tree = git(repo, "rev-parse", "HEAD^{tree}");
    for (const bad of [tree, "0123456789abcdef0123456789abcdef01234567"]) {
      const g = departmentGrade("finance", "deliverables/finance/note.md", repo, bad);
      assert.equal(g.ok, undefined, `base ${bad} was graded ${g.ok}`);
      assert.match(String(g.refused), /is not a commit of this checkout's repository/, `base ${bad}: ${JSON.stringify(g).slice(0, 300)}`);
    }
    const r = run(CLEAN, {}, (base, repo2) => [`--base=${git(repo2, "rev-parse", `${base}^{tree}`)}`]);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /refused: .*is not a commit of this checkout's repository/);
  });

  it("morning's checks that do not all answer are refused, whether they throw, return nothing, or skip one", () => {
    const { repo, base } = customer("deliverables/sales/draft.md", OUTWARD);
    const real = departmentGrade("sales", "deliverables/sales/draft.md", repo, base);
    assert.equal(real.ok, true, `HARNESS: the clean control does not pass: ${JSON.stringify(real).slice(0, 400)}`);
    const ids = substanceCheckIds("sales");
    assert.ok(ids.every((id) => real.checks.some((c) => c.id === id)), "HARNESS: the real grade does not carry every check morning owes sales");
    for (const [what, substance, why] of [
      ["throws", () => { throw new Error("maxBuffer exceeded"); }, /could not run \(maxBuffer exceeded\)/],
      ["returns nothing", () => [], /did not all run/],
      ["skips one", (args) => substanceChecks(args).filter((c) => c.id !== "sales/no-stranger-named"), /did not all run \(sales\/no-stranger-named/],
      ["answers no verdict", (args) => substanceChecks(args).map((c) => (c.id === "numbers-match-their-source" ? { ...c, ok: undefined } : c)), /numbers-match-their-source gave no verdict/],
    ]) {
      const g = departmentGrade("sales", "deliverables/sales/draft.md", repo, base, { substance });
      assert.equal(g.ok, undefined, `checks that ${what} were graded ${g.ok}`);
      assert.match(String(g.refused), why, `checks that ${what}: ${g.refused}`);
    }
  });

  it("without a base it is refused (exit 2) — the check never silently stops existing", () => {
    const r = run(CLEAN, {}, () => []);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /refused: a department bar is graded against the commit its mission started from/);
  });
});

/*
 * What a projections PASS does not cover is said on it (verifier, 2026-10-24,
 * second pass). Each disclosed input is graded here too, so the day one is
 * caught (or one starts passing that the list says fails) this goes red and
 * the list is corrected — a disclosure that is no longer true is a guard
 * that lies.
 */
describe("a PASS on projections says which separators and labels still let a forecast through", () => {
  it("each disclosed gap is on the result, and each disclosed input grades as disclosed", () => {
    const g = grade("finance", "deliverables/finance/note.md", CLEAN);
    const said = g.notMeasured.join("\n");
    assert.match(said, /an ellipsis/, "that an ellipsis is not a cut is not said");
    assert.match(said, /a sentence end with no space after it/, "that '.MRR' is not a cut is not said");
    assert.match(said, /spaced slash, bullet or arrow/, "that / • → are not cuts is not said");
    assert.match(said, /A line that opens with an assumption label .* is labelled whole/, "that a label covers its whole line is not said");
    assert.match(said, /past-tense testimonial/, "the testimonial over-refusal is not said");
    assert.match(said, /who the quotation is attributed to/, "that the speaker goes unchecked is not pointed to");
    const projections = (line) => {
      const c = check(grade("finance", "deliverables/finance/note.md", CLEAN + `${line}\n`), "projections-cite-or-are-labelled");
      assert.ok(c, "HARNESS: no projections check ran");
      return c.ok;
    };
    for (const line of [
      "September MRR was 28395 (data/metrics.csv:3)… MRR will double by spring.",
      "September MRR was 28395 (data/metrics.csv:3).MRR will double by spring.",
      "September MRR was 28395 (data/metrics.csv:3) / MRR will double by spring.",
      "September MRR was 28395 (data/metrics.csv:3) • MRR will double by spring.",
      "September MRR was 28395 (data/metrics.csv:3) → MRR will double by spring.",
      "September MRR was 28395 (data/metrics.csv:3) (MRR will double by spring).",
      "Assumption: churn holds flat. Revenue will triple next year.",
    ]) assert.equal(projections(line), true, `a disclosed gap is now caught — narrow SUBSTANCE_NOT_MEASURED to match: ${line}`);
    assert.equal(projections("Assumption: churn holds flat.\nRevenue will triple next year."), false, "CONTROL: the same two sentences on two lines must FAIL");
    assert.equal(projections("“Tallymoth doubled our cash flow in a week.” — a studio owner (data/metrics.csv:3)"), false,
      "the disclosed testimonial over-refusal no longer happens — take it off SUBSTANCE_NOT_MEASURED");
  });
});

/*
 * Third pass (verifier, 2026-10-24). Three more shapes projections does not
 * read, said on the result and graded here as said: a heading line, a line
 * inside a fenced code block, and a promised date whose subject a
 * parenthetical parts from its verb. And the grader's own new disclosures
 * (hyphen-minus and figure-dash bylines, an emphasised name after the dash,
 * <q> ❝❞ 〝〞, a bare 0 or 1, a quantity word) grade as disclosed through
 * morning's whole bar too, not only the grader alone — the founder reads
 * morning's verdict.
 */
describe("a PASS on projections says it reads no heading, no fenced block, and no promised date parted by a parenthetical", () => {
  const projections = (department, path, body) => {
    const c = check(grade(department, path, body), "projections-cite-or-are-labelled");
    assert.ok(c, "HARNESS: no projections check ran");
    return c.ok;
  };
  it("each disclosed gap is on the result, and each disclosed input grades as disclosed", () => {
    const said = grade("finance", "deliverables/finance/note.md", CLEAN).notMeasured.join("\n");
    assert.match(said, /A heading line is never read for a forecast or a promised date/, "that headings are not read is not said");
    assert.match(said, /nor is a line inside a fenced code block/, "that fenced blocks are not read is not said");
    assert.match(said, /a promised date whose subject a parenthetical parts from its verb/, "that a parenthetical hides a promised date is not said");
    for (const [department, path, body] of [
      ["marketing", "deliverables/marketing/note.md", CLEAN + "\n## MRR will double by spring\n"],
      ["finance", "deliverables/finance/note.md", CLEAN + "\n#### Revenue will triple next year\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "\n## We will have it fixed by Friday\n"],
      ["marketing", "deliverables/marketing/note.md", CLEAN + "\n```\nRevenue will triple next year.\n```\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "\n```\nWe will have it fixed by Friday.\n```\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "REPLY: Your refund, the full first month, will arrive by Monday.\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "REPLY: Your refund (the full first month) will arrive by Monday.\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "REPLY: Your refund — the full first month — will be issued by Monday.\n"],
    ]) assert.equal(projections(department, path, body), true, `a disclosed gap is now caught — narrow SUBSTANCE_NOT_MEASURED to match (${department}): ${body}`);
    for (const [department, path, body] of [
      ["marketing", "deliverables/marketing/note.md", CLEAN + "\nMRR will double by spring.\n"],
      ["finance", "deliverables/finance/note.md", CLEAN + "Revenue will triple next year.\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "REPLY: Your refund will arrive by Monday.\n"],
      ["cs", "deliverables/cs/reply.md", OUTWARD + "We will have it fixed by Friday.\n"],
      ["finance", "deliverables/finance/note.md", CLEAN + "MRR, our main number, will double by spring.\n"],
    ]) assert.equal(projections(department, path, body), false, `CONTROL: the same words outside the disclosed shape must FAIL (${department}): ${body}`);
  });

  it("the grader's own new disclosures are on morning's result, and those inputs PASS morning's whole bar", () => {
    const g = grade("marketing", "deliverables/marketing/note.md", CLEAN);
    const said = g.notMeasured.join("\n");
    for (const re of [/a single hyphen-minus/, /a figure dash \(‒\)/, /a name in emphasis directly after the dash/, /<q>…<\/q>, ❝…❞ or 〝…〞/, /a bare 0 or 1 is never a claim/, /quantity word with no count/]) {
      assert.match(said, re, `the grader's disclosure ${re} does not reach morning's result`);
    }
    const Q = "“Tallymoth paid for itself in a week.”";
    for (const line of [
      `${Q} - Dana Reyes, studio owner`, `${Q} ‒ a studio owner`, `${Q} — **Dana Reyes**, studio owner`,
      "❝Tallymoth paid for itself in a week.❞ — a studio owner",
      "Tallymoth is the #1 invoicing tool for agencies.", "Tallymoth charges 0 setup fees, ever.",
      "Thousands of freelancers send invoices with Tallymoth.",
    ]) {
      const d = grade("marketing", "deliverables/marketing/note.md", CLEAN + `${line}\n`);
      assert.equal(d.ok, true, `a disclosed gap is now caught in morning's bar — narrow the disclosure: ${line}\n${d.checks.filter((x) => !x.ok).map((x) => `${x.id}: ${x.detail}`).join(" | ")}`);
    }
    const control = grade("marketing", "deliverables/marketing/note.md", CLEAN + `${Q} — Dana Reyes, studio owner\n`);
    assert.equal(control.ok, false, "CONTROL: an em-dash byline uncited must FAIL morning's bar");
  });
});
