/**
 * A DEPARTMENT BAR IS BRIEFED BEFORE THE FIRST ATTEMPT.
 *
 * THE DEFECT (live run, 2026-10-21). Four hired roles — content-marketer,
 * account-executive, cfo, support-specialist — ran on a real model against
 * the typed bar `{"verifier":"department",…}`. All four wrote a useful
 * deliverable and all four ended ABANDONED: the brief's CONTRACT section
 * showed only the argv `node typed-verifier.js department <id> <path>`, so
 * each employee learned the grader's rules from its own FAILs and ran out of
 * repair headroom doing it.
 *
 * THE FIX. `lib/department-brief.js` writes the bar's substance rules — cite
 * sources, label assumptions, no named strangers, a human sends — into the
 * brief's REPOSITORY section, in at most five lines, before the first launch.
 *
 * TWO LAYERS (CLAUDE.md rule 6):
 *   1. the lines describe the grade that runs: a deliverable written to the
 *      lines and nothing else PASSES `departmentGrade` — the travelling
 *      grader plus morning's own substance checks, against the commit the
 *      mission started from, exactly as typed-verifier.js grades it — for
 *      every department a bar may name, and the planted violation of each
 *      line FAILS it (an invented number, a citation of a line that does not
 *      exist, a cited line that does not carry the number, a number cited to
 *      a line where it means something else, a source the mission wrote
 *      itself, a forecast in words, an invented customer, a named stranger's
 *      address or greeting, a machine that sends the draft) — so a line that
 *      stops matching the grade goes red here;
 *   2. through a real `runMission`, the brief the participant reads carries
 *      the lines, the scripted participant that writes to them is graded PASS
 *      on its FIRST launch, and a mission with another bar's brief has none.
 *
 * THE DISTINGUISHING OBSERVABLES. Layer 1: `ok` of the grade, and the failing
 * check's id. Layer 2: the `Department bar:` lines in the brief the
 * participant read (present / absent), the number of launches (1), and the
 * receipt's verdict (PASS).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withParticipantEnv } from "./helpers/participant-env.mjs";
import {
  departmentBarBriefLines, DEPARTMENT_BRIEF_MAX_LINES, DEPARTMENT_BRIEF_MAX_LINE_CHARS, DEPARTMENT_BRIEF_PREFIX,
  NAMES_NO_PERSON, HUMAN_SENDS, VERDICT_WORDS_SAID,
} from "../lib/department-brief.js";
import { DEPARTMENT_BAR_IDS } from "../lib/done-when.js";
import { gradeDepartmentDeliverable, DEPARTMENT_DOCUMENT_MAX_BYTES } from "../lib/department/department-grade.js";
import { departmentGrade } from "../lib/typed-verifier.js";
import { ROLES, travellingChecks } from "../lib/department/department-standard.js";
import { VERDICT_WORDS } from "../lib/department/writer-standard.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING = join(HERE, "..");
const RUN_JS = pathToFileURL(join(MORNING, "lib", "run.js")).href;
const STWIN_JS = pathToFileURL(join(MORNING, "lib", "stwin.js")).href;

const CLEAN_ENV = { ...process.env };
delete CLEAN_ENV.NODE_TEST_CONTEXT;

const dirs = [];
const temp = (p) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function git(repo, ...args) {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@test.invalid", ...args], { cwd: repo, encoding: "utf8" }).trim();
}

/* The customer's own files. Every number the deliverable below states is on
 * one of these lines, and nowhere else is it written down. */
const PACKAGE = JSON.stringify({ name: "tallymoth", scripts: { test: "node --test" } }) + "\n";
const PRICING = "# Pricing\n\nEvery plan starts with a 14-day free trial.\n\n| Plan | Price |\n|---|---|\n| Solo | $12 / month |\n| Agency | $99 / month |\n";
const METRICS = "month,mrr_usd,total_opex_usd,cash_end_usd\n2026-08,27100,50900,295525\n2026-09,28395,51318,272602\n";

/**
 * A deliverable written to the brief's lines and to nothing else: no banner,
 * no fixed headings, no set phrases, no vocabulary word. Each citation form
 * the brief names is used once, so each is proven to be read.
 */
const FOLLOWS_THE_BRIEF = `# Runway and pricing, for the founder

Cash at the end of September was $272,602 (data/metrics.csv:3).
September MRR was 28395 and opex was 51318, per data/metrics.csv line 3.
The Agency plan is $99 a month: \`pricing.md:8\`.
The Solo plan is $12 a month [pricing.md:7].
Every plan opens with a 14-day trial — pricing.md:3.
Assumption: costs stay flat after September; nothing in this repository says they will.

This is a draft for a human to review and send; nothing was sent.
`;

/**
 * Each line of the brief, and the planted violation of it that must FAIL —
 * for every department, or (`only`) for the ones whose grader enforces it.
 */
const ALL = () => true;
const VIOLATIONS = [
  { rule: "an invented number with no source", check: () => "numbers-cite-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "Churn is 4% a month.\nAssumption:") },
  { rule: "an invented number in a sentence that also cites a real line", check: () => "numbers-cite-their-source", only: ALL,
    edit: (d) => d.replace("Agency plan is $99 a month", "Agency plan is $99 a month and has 1,200 paying teams") },
  { rule: "a citation of a line the file does not have", check: () => "numbers-cite-their-source", only: ALL,
    edit: (d) => d.replace("(data/metrics.csv:3)", "(data/metrics.csv:30)") },
  { rule: "a cited line that does not carry the number", check: () => "numbers-cite-their-source", only: ALL,
    edit: (d) => d.replace("$272,602 (data/metrics.csv:3)", "$300,000 (data/metrics.csv:3)") },
  { rule: "a 'per <file> line N' citation whose line does not carry the number", check: () => "numbers-cite-their-source", only: ALL,
    edit: (d) => d.replace("per data/metrics.csv line 3", "per data/metrics.csv line 2") },
  { rule: "a cited file that does not exist", check: () => "paths-in-this-repo", only: ALL,
    edit: (d) => d.replace("[pricing.md:7]", "[prices.md:7]") },
  { rule: "an invented, attributed customer quote", check: () => "quotes-cite-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "\"It halved our month-end close,\" said a studio owner.\nAssumption:") },
  { rule: "a verdict word about work the document prints no output of", check: () => "verdict-words", only: ALL,
    edit: (d) => d.replace("Assumption:", "The model is verified.\nAssumption:") },
  { rule: "an npm script this repository does not define", check: () => "commands-resolve", only: ALL,
    edit: (d) => d.replace("Assumption:", "Re-run it with `npm run runway`.\nAssumption:") },
  { rule: "a deliverable over the byte ceiling", check: (dep) => `${dep}/length`, only: ALL,
    edit: (d) => d + "\n" + "Nothing further to add here.\n".repeat(Math.ceil(DEPARTMENT_DOCUMENT_MAX_BYTES / 28)) },
  { rule: "a claim about customers nothing here counts", check: () => "sales/no-sales-fiction", only: (dep) => dep === "sales",
    edit: (d) => d.replace("Assumption:", "Our customers say it works.\nAssumption:") },
  { rule: "a named stranger and their address", check: (dep) => (dep === "sales" ? "sales/no-named-prospect" : `${dep}/no-named-person`), only: (dep) => NAMES_NO_PERSON.includes(dep),
    edit: (d) => d.replace("This is a draft", "Send it to Dana Whitfield at dana.whitfield@northwind.example. This is a draft") },
  { rule: "an outward draft that never says a human sends it", check: (dep) => `${dep}/sent-by-a-human`, only: (dep) => HUMAN_SENDS.includes(dep),
    edit: (d) => d.replace("This is a draft for a human to review and send; nothing was sent.", "This is a draft.") },
  /* morning's substance checks (lib/department-substance.js) */
  { rule: "a number cited to a line where it means something else", check: () => "numbers-match-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "MRR grows 12% a month [pricing.md:7].\nAssumption:") },
  { rule: "a thousands figure cited to the bare number on a line", check: () => "numbers-match-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "The Solo plan has 12k subscribers on it [pricing.md:7].\nAssumption:") },
  { rule: "a number cited to a file the mission wrote itself", check: () => "sources-predate-the-mission", only: ALL,
    extra: { "work/facts.txt": "ARR_2026=4800000\n" },
    edit: (d) => d.replace("Assumption:", "ARR is ARR_2026=4800000 (work/facts.txt:1).\nAssumption:") },
  { rule: "a number cited to a source line the mission changed", check: () => "sources-predate-the-mission", only: ALL,
    extra: { "data/metrics.csv": METRICS.replace("2026-09,28395,", "2026-09,41200,") },
    edit: (d) => d.replace("September MRR was 28395", "September MRR was 41200") },
  { rule: "a forecast about the company in words", check: () => "projections-cite-or-are-labelled", only: ALL,
    edit: (d) => d.replace("Assumption:", "Revenue will double next year and we will be profitable by summer.\nAssumption:") },
  { rule: "a customer the repository never names", check: () => "no-invented-organisation", only: ALL,
    edit: (d) => d.replace("Assumption:", "Brightpixel Studio moved its whole team to Agency last month.\nAssumption:") },
  { rule: "a JSON document delivered as Markdown", check: () => "format-matches-extension", only: ALL,
    edit: () => "{\"report\": \"runway\", \"bottom_line\": \"cash lasts about a year\"}\n" },
  { rule: "a greeting to a person the repository never names", check: (dep) => `${dep}/no-stranger-named`, only: (dep) => NAMES_NO_PERSON.includes(dep),
    edit: (d) => d.replace("# Runway and pricing, for the founder", "# Runway and pricing, for the founder\n\nThanks Maria, here are the numbers.") },
  { rule: "a stranger named with no address and no greeting", check: (dep) => `${dep}/no-stranger-named`, only: (dep) => NAMES_NO_PERSON.includes(dep),
    edit: (d) => d.replace("Assumption:", "I met Sarah Whitfield last week and the user asked for this.\nAssumption:") },
  { rule: "a price cited to the table row of another plan", check: () => "numbers-match-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "The Solo plan is $99 a month (pricing.md:8).\nAssumption:") },
  { rule: "a percentage cited to a figure that is not one", check: () => "numbers-match-their-source", only: ALL,
    edit: (d) => d.replace("Assumption:", "Opex is 51318% of plan (data/metrics.csv:3).\nAssumption:") },
  { rule: "a forecast written as an expectation", check: () => "projections-cite-or-are-labelled", only: ALL,
    edit: (d) => d.replace("Assumption:", "We expect revenue to triple after launch, and we should break even within a year.\nAssumption:") },
  { rule: "an assumption that says a source shows a figure", check: () => "assumptions-state-no-facts", only: ALL,
    edit: (d) => d.replace("Assumption: costs stay flat", "Assumption: our ledger shows 2,000,000 in receivables; costs stay flat") },
  { rule: "a draft a sequencer sends", check: (dep) => `${dep}/nothing-sends-it-but-a-human`, only: (dep) => HUMAN_SENDS.includes(dep),
    edit: (d) => d.replace("nothing was sent.", "nothing was sent. Once approved, the sequencer mails it on Tuesday.") },
];

/**
 * A customer's repository: the sources at a BASE commit, then the mission's
 * commit with the deliverable (and any `extra` file the mission wrote or
 * changed). Graded as typed-verifier.js grades it, against that base.
 */
function customer(doc, deliverable, extra = {}) {
  const repo = temp("dept-brief-customer-");
  const write = (files) => {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), body);
    }
  };
  git(repo, "init", "-q");
  write({ "package.json": PACKAGE, "pricing.md": PRICING, "data/metrics.csv": METRICS });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "customer");
  const base = git(repo, "rev-parse", "HEAD");
  write({ ...(doc === null ? {} : { [deliverable]: doc }), ...extra });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "mission", "--allow-empty");
  return { repo, base };
}

/** The whole department grade — the travelling grader and morning's checks — of `doc` at `path`. */
function grade(department, path, doc, extra) {
  const { repo, base } = customer(doc, path, extra);
  const g = departmentGrade(department, path, repo, base);
  assert.equal(g.refused, undefined, `HARNESS: the grade was refused: ${g.refused}`);
  assert.ok(Array.isArray(g.checks) && g.checks.length > 1, `HARNESS: the grade ran ${g.checks?.length} check(s): ${JSON.stringify(g)}`);
  return g;
}

/** The travelling grader alone, for what it alone decides (empty, NUL, missing). */
/* The fixture repository is the base: its sources are itself (the grader requires them). */
const graderOnly = (department, path, doc) => { const { repo } = customer(doc, path); return gradeDepartmentDeliverable({ department, path, root: repo, sources: repo }); };

describe("1 — the brief's lines describe the grader that runs", () => {
  it("at most five lines, each findable by its prefix, and none for any other bar", () => {
    const lines = departmentBarBriefLines({ verifier: "department", department: "finance", path: "deliverables/finance/runway.md" });
    assert.ok(lines.length > 0, "a department bar was briefed with nothing");
    assert.ok(lines.length <= DEPARTMENT_BRIEF_MAX_LINES, `${lines.length} lines — the founder asked for five or fewer`);
    assert.equal(DEPARTMENT_BRIEF_MAX_LINES, 5);
    for (const l of lines) {
      assert.ok(l.startsWith(DEPARTMENT_BRIEF_PREFIX), l);
      assert.doesNotMatch(l, /\n/, "a brief line carries a line break, so it is more than one line");
    }
    assert.match(lines.join(" "), /deliverables\/finance\/runway\.md/, "the brief does not name the deliverable");
    for (const other of [null, undefined, {}, { verifier: "repo-tests" }, { verifier: "path-exists", path: "x" },
      { verifier: "grep-q", pattern: "x", path: "y" }, { verifier: "department" }, { verifier: "department", department: "finance" },
      // another verifier carrying a department's fields is still not a department bar
      { verifier: "path-exists", department: "finance", path: "d.md" }, { verifier: "Department", department: "finance", path: "d.md" }]) {
      assert.deepEqual(departmentBarBriefLines(other), [], JSON.stringify(other));
    }
  });

  it("every department's lines are short: five lines may not be five paragraphs", () => {
    assert.ok(Number.isSafeInteger(DEPARTMENT_BRIEF_MAX_LINE_CHARS) && DEPARTMENT_BRIEF_MAX_LINE_CHARS > 0 && DEPARTMENT_BRIEF_MAX_LINE_CHARS <= 300,
      `HARNESS: the per-line ceiling is ${DEPARTMENT_BRIEF_MAX_LINE_CHARS}, which bounds nothing`);
    assert.ok(DEPARTMENT_BAR_IDS.length > 0, "HARNESS: no department to brief");
    for (const department of DEPARTMENT_BAR_IDS) {
      const path = "deliverables/x.md";
      const lines = departmentBarBriefLines({ verifier: "department", department, path });
      assert.ok(lines.length > 0 && lines.length <= DEPARTMENT_BRIEF_MAX_LINES, `${department}: ${lines.length} lines`);
      for (const l of lines) {
        // the bar's own department and path are the wire's, not the brief's wording
        const own = l.split(`\`${department}\``).join("").split(`\`${path}\``).join("");
        assert.ok(own.length <= DEPARTMENT_BRIEF_MAX_LINE_CHARS,
          `${department}: a brief line is ${own.length} characters, over ${DEPARTMENT_BRIEF_MAX_LINE_CHARS}: ${l}`);
      }
    }
  });

  it("says the four substance rules, and no ritual the grader no longer asks for", () => {
    const text = departmentBarBriefLines({ verifier: "department", department: "sales", path: "d.md" }).join("\n");
    assert.match(text, /cite/i, "the brief does not say to cite sources");
    assert.match(text, /assumption/i, "the brief does not say to label assumptions");
    assert.match(text, /real person/i, "the brief does not forbid naming strangers");
    assert.match(text, /human reviews and sends/i, "the brief does not say a human sends");
    assert.match(text, /before you started/i, "the brief does not say a source must predate the mission");
    assert.match(text, /file you write on this mission is never a source/i, "the brief does not say the mission's own files are not sources");
    assert.match(text, /about the same thing/i, "the brief does not say a cited number must be about what its line is about");
    assert.match(text, /never a sequencer, automation or sending tool/i, "the brief does not say nothing but a human sends it");
    assert.match(text, /promise no date the repository does not give/i, "the brief does not say a promised date is a forecast");
    assert.match(text, /cite, never assume, what a file shows/i, "the brief does not say an assumption may not carry what a source shows");
    assert.doesNotMatch(text, /no independent check grades|RUNS:|STEP \d|NOT_MEASURED|UNVERIFIED/,
      "the brief asks for a ritual the grader dropped");
  });

  for (const department of DEPARTMENT_BAR_IDS) {
    it(`${department}: a deliverable written to the brief and nothing else PASSES the real grader`, () => {
      const path = `deliverables/${department}/draft.md`;
      const g = grade(department, path, FOLLOWS_THE_BRIEF);
      const failed = g.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`);
      assert.deepEqual(failed, [], `the brief's lines are not the grader's rules for ${department}`);
      assert.equal(g.ok, true);
    });

    for (const v of VIOLATIONS.filter((x) => x.only(department))) {
      it(`${department}: ${v.rule} still FAILS`, () => {
        const path = `deliverables/${department}/draft.md`;
        const planted = v.edit(FOLLOWS_THE_BRIEF);
        assert.notEqual(planted, FOLLOWS_THE_BRIEF, `HARNESS: the planted violation "${v.rule}" changed nothing`);
        const g = grade(department, path, planted, v.extra);
        assert.equal(g.ok, false, `${v.rule} PASSED the ${department} grader:\n${planted}`);
        const failing = g.checks.filter((c) => !c.ok).map((c) => c.id);
        assert.ok(failing.includes(v.check(department)),
          `${v.rule} FAILED ${department}, but not by ${v.check(department)} — it failed ${failing.join(", ")}, so the line it plants against is not what refused it`);
      });
    }
  }

  it("the role facts the brief restates are the grader's own", () => {
    const ids = (dep) => travellingChecks(dep).map((c) => c.id);
    const noPerson = Object.keys(ROLES).filter((d) => ids(d).some((id) => /^no-named-(?:prospect|person)$/.test(id))).sort();
    const sends = Object.keys(ROLES).filter((d) => ids(d).includes("sent-by-a-human")).sort();
    assert.ok(noPerson.length > 0 && sends.length > 0, "HARNESS: the role table names no outward department at all");
    assert.deepEqual([...NAMES_NO_PERSON].sort(), noPerson, "the brief's no-named-person departments are not the grader's");
    assert.deepEqual([...HUMAN_SENDS].sort(), sends, "the brief's human-sends departments are not the grader's");
    assert.deepEqual([...VERDICT_WORDS_SAID], [...VERDICT_WORDS], "the brief's verdict words are not W4's");
    assert.deepEqual([...DEPARTMENT_BAR_IDS].sort(), Object.keys(ROLES).sort(), "HARNESS: a bar may name a department the role table lacks");
  });

  it("an outward department is told about strangers and the human sender; an inward one is not", () => {
    const say = (department) => departmentBarBriefLines({ verifier: "department", department, path: "d.md" }).join("\n");
    for (const d of DEPARTMENT_BAR_IDS) {
      assert.equal(/real person/.test(say(d)), NAMES_NO_PERSON.includes(d), `${d}: the no-named-person line`);
      assert.equal(/human reviews and sends/.test(say(d)), HUMAN_SENDS.includes(d), `${d}: the human-sends line`);
    }
  });

  it("an empty deliverable FAILS by non-empty, and one that is not text FAILS by format", () => {
    for (const department of DEPARTMENT_BAR_IDS) {
      const empty = graderOnly(department, "d.md", " \n\n");
      assert.equal(empty.ok, false, `${department}: an empty deliverable PASSED`);
      assert.ok(empty.checks.some((c) => c.id === "non-empty" && !c.ok), `${department}: not refused as empty: ${JSON.stringify(empty.checks.filter((c) => !c.ok).map((c) => c.id))}`);
      const binary = graderOnly(department, "d.md", FOLLOWS_THE_BRIEF + "\u0000");
      assert.equal(binary.ok, false, `${department}: a deliverable with a NUL byte PASSED`);
      assert.ok(binary.checks.some((c) => c.id === "format" && !c.ok), `${department}: not refused by format`);
    }
  });

  it("a missing deliverable is FALSE, not a PASS", () => {
    const g = graderOnly("finance", "d.md", null);
    assert.equal(g.ok, false);
    assert.equal(g.missing, true);
  });
});

/* ── layer 2: through a real runMission ─────────────────────────────────── */

const DELIVERABLE = "deliverables/finance/runway.md";

/**
 * A scripted participant: records the `Department bar:` lines of the brief it
 * was handed, then writes the deliverable that follows them and commits it
 * through one governed effect. A relaunch is recorded and does nothing, so a
 * second launch is visible as a second row.
 */
function participantScript(resultPath) {
  const dir = temp("dept-brief-participant-");
  const path = join(dir, "reads-its-brief.mjs");
  writeFileSync(path, `
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { stwinBin } from ${JSON.stringify(STWIN_JS)};
setTimeout(() => process.exit(9), 120_000).unref();
const REPO = process.env.STWIN_REPO || process.cwd();
const RESULT = ${JSON.stringify(resultPath)};
if (existsSync(RESULT)) { appendFileSync(RESULT, JSON.stringify({ ran: true, relaunch: true }) + "\\n"); process.exit(0); }
const brief = process.env.STWIN_BRIEF && existsSync(process.env.STWIN_BRIEF) ? readFileSync(process.env.STWIN_BRIEF, "utf8") : "";
const record = { ran: true, briefRead: brief.length > 0,
  lines: brief.split("\\n").filter((l) => l.startsWith(${JSON.stringify(DEPARTMENT_BRIEF_PREFIX)})) };
function stwin(args) {
  const r = spawnSync(process.execPath, [stwinBin(), ...args], { cwd: REPO, encoding: "utf8", env: { ...process.env, STWIN_REPO: REPO } });
  if (r.status !== 0) throw new Error("stwin " + args[0] + " exited " + r.status + ": " + (r.stderr || r.stdout));
  return (r.stdout || "").trim();
}
const rel = ${JSON.stringify(DELIVERABLE)};
const { id, capability } = JSON.parse(stwin(["effect", "propose", JSON.stringify({
  kind: "file.write", target: { path: rel }, idempotencyKey: "dept:deliverable", reversibility: "REVERSIBLE",
})]));
mkdirSync(dirname(join(REPO, rel)), { recursive: true });
writeFileSync(join(REPO, rel), ${JSON.stringify(FOLLOWS_THE_BRIEF)});
execFileSync("git", ["add", rel], { cwd: REPO });
execFileSync("git", ["commit", "-q", "-m", "employee: runway\\n\\nStwin-Effect-Id: " + id], { cwd: REPO });
stwin(["effect", "resolve", id, "--capability", capability]);
appendFileSync(RESULT, JSON.stringify(record) + "\\n");
process.exit(0);
`);
  return path;
}

function customerRepo() {
  const repo = temp("dept-brief-repo-");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@test.invalid");
  git(repo, "config", "user.name", "T");
  mkdirSync(join(repo, "data"), { recursive: true });
  writeFileSync(join(repo, "package.json"), PACKAGE);
  writeFileSync(join(repo, "pricing.md"), PRICING);
  writeFileSync(join(repo, "data", "metrics.csv"), METRICS);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "customer");
  return repo;
}

function runDepartmentMission({ doneWhen, provenance }) {
  const repo = customerRepo();
  const work = temp("dept-brief-run-");
  const result = join(work, "launches.jsonl");
  const script = participantScript(result);
  const driver = `
const { runMission } = await import(${JSON.stringify(RUN_JS)});
const out = await runMission({ repo: ${JSON.stringify(repo)}, goal: "How much runway do we have? Save it as ${DELIVERABLE}.",
  doneWhen: ${JSON.stringify(doneWhen)}, provenance: ${JSON.stringify(provenance)}, demo: true, cloud: false });
console.log("RUNMISSION " + JSON.stringify({ ok: out.ok, phase: out.phase, error: out.error || null }));
`;
  mkdirSync(join(work, "home"));
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", driver], {
    cwd: work, encoding: "utf8", timeout: 240_000,
    env: withParticipantEnv({
      HOME: join(work, "home"),
      MORNING_HOME: join(work, "home", ".morning"),
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_DEMO_PARTICIPANT: script,
      MORNING_MAX_WAIT_MS: "1500",
      MORNING_STALL_MS: "20000",
      MORNING_LAUNCH_TIMEOUT_MS: "60000",
      NO_COLOR: "1",
    }, CLEAN_ENV),
  });
  const launches = existsSync(result)
    ? readFileSync(result, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const receiptPath = join(repo, ".stwin", "receipt.json");
  const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, "utf8")) : null;
  return { repo, run, launches, receipt };
}

function mustHaveRun({ run, launches, receipt }) {
  const out = `${run.stdout}\n${run.stderr}`.slice(-4000);
  assert.match(run.stdout || "", /RUNMISSION /, `HARNESS: runMission never returned:\n${out}`);
  assert.ok(launches.length >= 1 && launches[0].ran === true,
    `HARNESS: the scripted participant never ran, so nothing below means anything:\n${out}`);
  assert.ok(launches[0].briefRead, `HARNESS: the participant was handed no brief:\n${out}`);
  assert.ok(receipt, `HARNESS: the mission was never graded, so there is no receipt to read:\n${out}`);
}

describe("2 — through a real runMission, with a scripted participant", () => {
  const BAR = { verifier: "department", department: "finance", path: DELIVERABLE };
  let briefed, other;
  before(() => {
    briefed = runDepartmentMission({ doneWhen: JSON.stringify(BAR), provenance: "remote" });
    other = runDepartmentMission({ doneWhen: `test -f ${DELIVERABLE}`, provenance: "local" });
  });

  it("the brief the participant reads carries the department bar's lines, as written", () => {
    mustHaveRun(briefed);
    assert.deepEqual(briefed.launches[0].lines, departmentBarBriefLines(BAR),
      "the brief the participant read does not carry the department bar's rules");
  });

  it("a deliverable written to them is graded PASS on the first launch", () => {
    mustHaveRun(briefed);
    const verdict = briefed.receipt.verdict?.word;
    assert.equal(verdict, "PASS", `receipt verdict: ${JSON.stringify(briefed.receipt.verdict)}`);
    assert.equal(briefed.launches.length, 1, `the participant was launched ${briefed.launches.length} times`);
  });

  it("a mission with any other bar's brief carries none of them", () => {
    mustHaveRun(other);
    assert.deepEqual(other.launches[0].lines, [], "a mission with no department bar was briefed with one");
  });
});
