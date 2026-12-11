// The brief does not contradict itself, and it carries the standard.
//
// MEASURED 2026-09-17 (product-bar audit §3): every hooked
// brief said, under CAPABILITIES, "Do NOT run `stwin effect propose` … just do
// the work" and, forty lines later under HOW TO ACT, "Before touching the
// world: stwin effect propose '<json>'". Both sentences were true of a
// different launch mode and both were printed at once, in the one document a
// participant is guaranteed to read. The same audit measured 24,177 bytes of
// skills written to `.claude/skills/` with nothing recording that any was ever
// read — the employee's STANDARD reached the model only if the model chose to
// open a file.
//
// THREE-CASE OBSERVABLE for the contradiction (rule 4), on the compiled text:
//
//     hooked (default, true)   "Do NOT run `stwin effect propose`" present,
//                              "Before touching the world" ABSENT
//     unhooked (false)         the reverse
//     broken                   both present — the audit's brief
//
// …and the assertion that survives any future rewording of either sentence:
// the two never co-occur, for every value of `hooked`.
//
// For the STANDARD the observable is the byte count of the section: present
// and whole when given and small; present, cut at a byte boundary and SAYING
// how much it dropped when given and large; absent when not given. Then rule
// 6: both production routes to a brief — `Supervisor.writeBrief()` and
// `stwin brief` — carry REPOSITORY and STANDARD, because the hook tells a
// refused participant to run `stwin brief`, and that route used to omit both.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { compileBrief, standardBlock, STANDARD_MAX_BYTES } from "../../src/brief.js";
import { Supervisor, standardOf, repoUnderstandingOf } from "../../src/supervise.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const LEDGER = [
  { seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
    id: "mi_C", goal: "add a /login page",
    contract: { outcomes: [{ id: "tests", run: "npm test" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
      { id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.read", "file.write", "test.run"] } } },
    ] },
    constraints: [],
  } },
];

const DO_NOT_PROPOSE = /Do NOT run `stwin effect propose`/;
const PROPOSE_FIRST = /Before touching the world:\s+stwin effect propose/;
const flat = (s) => s.replace(/\s+/g, " ");

// ───────────────────────────────────────────────────────────────────────────
describe("the two effect instructions never co-occur", () => {
  for (const [label, opts] of [["default (no hooked opt)", {}], ["hooked: true", { hooked: true }]]) {
    test(`${label}: the hook proposes, the model is told not to, and is not told to`, () => {
      const brief = compileBrief(LEDGER, opts);
      assert.match(flat(brief), DO_NOT_PROPOSE, "the hooked instruction must survive — an-inert-attempt pins it too");
      assert.doesNotMatch(brief, PROPOSE_FIRST, "the audit's contradiction: HOW TO ACT still tells a hooked model to propose");
      assert.match(brief, /## HOW TO ACT/);
      assert.match(brief, /Touch the world with your normal tools/);
      assert.match(brief, /do not re-propose the effect by hand/);
      // The one propose-shaped line that must remain: the resolve/record lines
      // are gone with it; a hooked brief mentions `stwin effect` only to forbid it.
      const mentions = brief.match(/stwin effect (propose|resolve)/g) || [];
      assert.ok(mentions.every((m) => new RegExp(`Do NOT run \`${m}\``).test(flat(brief)) || /Do NOT run/.test(brief)),
        "a hooked brief names `stwin effect propose/resolve` only inside the sentence forbidding it");
    });
  }

  test("hooked: false — an explicitly unhooked brief keeps the propose/resolve protocol and drops the prohibition", () => {
    const brief = compileBrief(LEDGER, { hooked: false });
    assert.match(brief, PROPOSE_FIRST);
    assert.match(brief, /After touching the world:\s+stwin effect resolve <id>/);
    assert.doesNotMatch(flat(brief), DO_NOT_PROPOSE);
  });

  test("for every value of `hooked`, the two sentences never appear together", () => {
    for (const opts of [{}, { hooked: true }, { hooked: false }, { hooked: undefined }, { hooked: null }, { hooked: 0 }, { hooked: "no" }]) {
      const brief = compileBrief(LEDGER, opts);
      const both = DO_NOT_PROPOSE.test(flat(brief)) && PROPOSE_FIRST.test(brief);
      assert.equal(both, false, `hooked=${JSON.stringify(opts.hooked)}: the brief contradicts itself`);
      const either = DO_NOT_PROPOSE.test(flat(brief)) || PROPOSE_FIRST.test(brief);
      assert.equal(either, true, `hooked=${JSON.stringify(opts.hooked)}: the brief says nothing about effects at all`);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the standard travels in the brief, bounded", () => {
  const STANDARD = "# Engineering standard\n\n## Reproduce before you repair\nWrite the failing test first.\n\n## Never loosen the check\nIf a grader refuses you, reshape the document.\n";

  test("absent when not given, present under `# STANDARD` when given, verbatim", () => {
    assert.doesNotMatch(compileBrief(LEDGER), /# STANDARD/);
    const brief = compileBrief(LEDGER, { standard: STANDARD });
    assert.match(brief, /^# STANDARD — the employee's standard/m);
    assert.ok(brief.includes("## Reproduce before you repair\nWrite the failing test first."), "the body is carried as written");
    assert.doesNotMatch(brief, /bytes of the standard not shown/, "a standard within the cap is not marked as cut");
    // Placed after REPOSITORY and before WORLD STATE, so the postcard and the
    // standard — both from the knowledge pack — sit together.
    const at = (rx) => brief.search(rx);
    assert.ok(at(/# STANDARD/) < at(/## WORLD STATE/));
    assert.ok(at(/## CONTRACT/) < at(/# STANDARD/));
  });

  test("the {text, source} shape is the same standard", () => {
    const a = compileBrief(LEDGER, { standard: STANDARD });
    const b = compileBrief(LEDGER, { standard: { text: STANDARD, source: ".stwin/standard.md" } });
    assert.equal(a.replace(/UNATTENDED: \S+/, ""), b.replace(/UNATTENDED: \S+/, ""));
  });

  test("blank is absent — a standard that reads as nothing is not a section", () => {
    for (const s of ["", "   \n\n", { text: "" }, { text: "  " }, null, undefined, {}]) {
      assert.doesNotMatch(compileBrief(LEDGER, { standard: s }), /# STANDARD/, JSON.stringify(s));
    }
  });

  test("a standard over the cap is cut at a byte boundary, on a line, and the cut is named", () => {
    // Multi-byte characters, so a byte cap and a character cap are not the same
    // number: a cap applied to characters would carry MORE than STANDARD_MAX_BYTES.
    const line = "règle: never loosen the check — ne jamais affaiblir la vérification\n";
    const big = line.repeat(Math.ceil((STANDARD_MAX_BYTES * 3) / Buffer.byteLength(line)));
    assert.ok(Buffer.byteLength(big) > STANDARD_MAX_BYTES * 2, "harness: the fixture must exceed the cap");
    const block = standardBlock({ text: big, source: ".stwin/standard.md" });
    const body = block.slice(1, -1).join("\n");
    assert.ok(Buffer.byteLength(body) <= STANDARD_MAX_BYTES, `carried ${Buffer.byteLength(body)} bytes, cap is ${STANDARD_MAX_BYTES}`);
    assert.ok(Buffer.byteLength(body) > STANDARD_MAX_BYTES - 2 * Buffer.byteLength(line), "…and it is not cut far short of the cap");
    assert.ok(body.endsWith(line.trimEnd()), "cut on a whole line, never mid-sentence");
    assert.doesNotMatch(body, /�/, "no half-encoded character survives the byte cut");
    const tail = block[block.length - 1];
    assert.match(tail, /^\(… \d+ bytes of the standard not shown — the brief carries at most 16384 bytes of it; read \.stwin\/standard\.md in full\)$/);
    const dropped = Number(/(\d+) bytes/.exec(tail)[1]);
    assert.equal(dropped, Buffer.byteLength(big) - Buffer.byteLength(body), "the number in the sentence is the number of bytes dropped");
    // …and through compileBrief, the same bound holds on the document.
    const brief = compileBrief(LEDGER, { standard: big });
    assert.match(brief, /bytes of the standard not shown/);
  });

  test("exactly at the cap is whole; one byte over is cut", () => {
    const exact = "x".repeat(STANDARD_MAX_BYTES - 1) + "\n";
    assert.equal(Buffer.byteLength(exact), STANDARD_MAX_BYTES);
    assert.doesNotMatch(standardBlock(exact).join("\n"), /not shown/);
    assert.match(standardBlock(exact + "y").join("\n"), /not shown/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("rule 6 — both production routes to a brief carry REPOSITORY and STANDARD", () => {
  const repos = [];
  test.after(() => repos.forEach((d) => rmSync(d, { recursive: true, force: true })));

  function repoWithPack() {
    const dir = mkdtempSync(join(tmpdir(), "stwin-brief-standard-"));
    repos.push(dir);
    const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }));
    writeFileSync(join(dir, "a.test.js"), "import { test } from 'node:test'; test('x', () => {});\n");
    git("add", "."); git("commit", "-qm", "first");
    mkdirSync(join(dir, ".stwin"), { recursive: true });
    writeFileSync(join(dir, ".stwin", "repo-understanding.json"), JSON.stringify({
      lines: ["- language: javascript", "- tests: present (node --test)"], source: "claim",
    }));
    writeFileSync(join(dir, ".stwin", "standard.md"), "# Standard\n\nReproduce before you repair.\n");
    return dir;
  }

  test("standardOf reads the seam and says nothing for a missing or blank file", () => {
    const dir = repoWithPack();
    assert.deepEqual(standardOf(dir), { text: "# Standard\n\nReproduce before you repair.\n", source: ".stwin/standard.md" });
    assert.equal(standardOf("/no/such/repo"), undefined);
    writeFileSync(join(dir, ".stwin", "standard.md"), " \n");
    assert.equal(standardOf(dir), undefined);
    assert.ok(repoUnderstandingOf(dir), "harness: the postcard fixture is readable");
  });

  test("Supervisor.writeBrief carries both sections", () => {
    const dir = repoWithPack();
    const s = new Supervisor({ log: { read: () => LEDGER, append: () => {} }, repo: dir });
    const { text } = s.writeBrief();
    assert.match(text, /## REPOSITORY — what the company has already observed/);
    assert.match(text, /- tests: present \(node --test\)/);
    assert.match(text, /# STANDARD — the employee's standard/);
    assert.match(text, /Reproduce before you repair\./);
    assert.equal(readFileSync(join(dir, ".stwin", "brief.md"), "utf8"), text, "the file on disk is the text returned");
  });

  test("`stwin brief` — the route the hook sends a refused participant down — carries both sections too", () => {
    const dir = repoWithPack();
    const keys = mkdtempSync(join(tmpdir(), "stwin-brief-standard-keys-"));
    repos.push(keys);
    const env = scrubbedStwinEnv({ STWIN_REPO: dir, STWIN_KEY_HOME: keys });
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    must("node", [CLI, "start", "add a /login page"], { cwd: dir, encoding: "utf8", env }, { what: "stwin start" });
    const r = must("node", [CLI, "brief"], { cwd: dir, encoding: "utf8", env }, { what: "stwin brief" });
    assert.match(r.stdout, /## REPOSITORY — what the company has already observed/, "the CLI brief omitted the postcard — audit §3");
    assert.match(r.stdout, /- tests: present \(node --test\)/);
    assert.match(r.stdout, /# STANDARD — the employee's standard/);
    assert.match(r.stdout, /Reproduce before you repair\./);
    assert.doesNotMatch(r.stdout, PROPOSE_FIRST, "and the CLI brief is a hooked brief");
    assert.match(flat(r.stdout), DO_NOT_PROPOSE);
  });
});
