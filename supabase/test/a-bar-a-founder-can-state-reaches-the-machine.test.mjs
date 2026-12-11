/**
 * A BAR A FOUNDER CAN STATE REACHES THE MACHINE.
 *
 * THE GAP. `done_when` was a closed vocabulary of fourteen whole-suite
 * commands. A founder asking for a login page had two honest options: name a
 * suite that has nothing to do with the work, or send no bar and let the
 * mission close on the worker's own word. `morning` grew parameterised
 * verifiers on 2026-09-17 — `path-exists` and `grep-q`, run by a node program
 * in a clean checkout, never a shell — and the cloud could not SAY them: there
 * was nowhere to put the parameters.
 *
 * WHAT THIS PROVES, by executing the shared modules and reading the migration:
 *   · the plane accepts a typed bar and refuses the same shapes the machine
 *     refuses, reason for reason — the cloud is never laxer than the program
 *     that will run it;
 *   · a typed bar is stored with its parameters AND its verifier name, so the
 *     readers that expect a name keep reading one;
 *   · the claim hands the worker both, re-validated rather than trusted for
 *     having been in our own database;
 *   · a stored bar that no longer validates is REJECTED to the worker, never
 *     silently dropped — "no bar" and "a bar we cannot grade" are different
 *     sentences;
 *   · the database refuses a shape nobody could grade.
 *
 * WHAT IT DOES NOT PROVE: that the verifier's verdict is right. That is
 * stwin's and morning/lib/typed-verifier.js's, graded there.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requirePackage } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const dw = await import(pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href);
const MIGRATION = readFileSync(join(ROOT, "migrations/20260917150000_a_bar_a_founder_can_actually_state.sql"), "utf8");
const WORKSPACE = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const REPORT = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");

/* The machine's own copy, so "the two agree" is measured from both sides and
 * not asserted from one. Absent when morning is not checked out beside this
 * repository, which is NOT_MEASURED and says so rather than passing quietly. */
let morning = null;
try {
  morning = await import(pathToFileURL(requirePackage("morning", "lib", "done-when.js")).href);
} catch {
  morning = null;
}

const GOOD = [
  { verifier: "path-exists", path: "src/login.jsx" },
  { verifier: "path-exists", path: "docs/a/b/c.md" },
  { verifier: "grep-q", path: "README.md", pattern: "supabase-participant-ok" },
  /* The strong bar (2026-10-07): a name and nothing else. */
  { verifier: "repo-tests" },
  /* The document bar (audit v2 F10, 2026-10-20): a department and a path. */
  { verifier: "department", department: "finance", path: "docs/finance/FINANCE-MODEL.md" },
  { verifier: "department", department: "founder-brand", path: "docs/VOICE.md" },
];

const BELL = String.fromCharCode(7);
const NEWLINE = String.fromCharCode(10);

const BAD = [
  ["an absolute path", { verifier: "path-exists", path: "/etc/passwd" }],
  ["a climb out", { verifier: "path-exists", path: "../../etc/passwd" }],
  ["a climb in the middle", { verifier: "path-exists", path: "src/../../etc" }],
  ["a home path", { verifier: "path-exists", path: "~/.ssh/id_rsa" }],
  ["an unknown verifier", { verifier: "rm-rf", path: "src" }],
  ["a shell verifier", { verifier: "npm-test; rm -rf /", path: "src" }],
  ["an extra key", { verifier: "path-exists", path: "src", extra: "curl evil" }],
  ["a missing path", { verifier: "path-exists" }],
  ["a non-string path", { verifier: "path-exists", path: 42 }],
  ["a control character in the path", { verifier: "path-exists", path: `src/${BELL}x` }],
  ["an empty pattern", { verifier: "grep-q", path: "a.md", pattern: "" }],
  ["a newline in the pattern", { verifier: "grep-q", path: "a.md", pattern: `a${NEWLINE}b` }],
  ["a pattern without a path", { verifier: "grep-q", pattern: "x" }],
  ["repo-tests with a path", { verifier: "repo-tests", path: "test" }],
  ["repo-tests with a command smuggled in", { verifier: "repo-tests", command: "rm -rf /" }],
  ["a department bar with no department", { verifier: "department", path: "docs/a.md" }],
  ["a department bar with no path", { verifier: "department", department: "finance" }],
  ["a department nothing grades", { verifier: "department", department: "engineering", path: "docs/a.md" }],
  ["a department in the wrong case", { verifier: "department", department: "Finance", path: "docs/a.md" }],
  ["a department bar that climbs out", { verifier: "department", department: "finance", path: "../a.md" }],
  ["a department bar with a pattern smuggled in", { verifier: "department", department: "finance", path: "docs/a.md", pattern: "x" }],
  ["an array", ["path-exists", "src"]],
  ["null", null],
];

describe("the plane accepts exactly the typed bars the machine will run", () => {
  it("CONTROL — the good ones really are accepted, so the refusals below mean something", () => {
    for (const good of GOOD) {
      const r = dw.validateTypedDoneWhen(good);
      assert.equal(r.ok, true, `${JSON.stringify(good)} was refused: ${r.reason}`);
      assert.deepEqual(r.typed, good, "validation changed the bar it accepted");
    }
  });

  for (const [what, bad] of BAD) {
    it(`refuses ${what}, by name`, () => {
      const r = dw.validateTypedDoneWhen(bad);
      assert.equal(r.ok, false, `${JSON.stringify(bad)} was ACCEPTED`);
      assert.ok(r.reason && r.reason.length > 10, "the refusal does not say why");
    });
  }

  it("and agrees with morning, verdict for verdict, over the same corpus", () => {
    assert.ok(morning, "NOT_MEASURED — morning is not checked out beside this repository, so the two copies were not compared");
    for (const good of GOOD) {
      const mine = dw.validateTypedDoneWhen(good);
      const theirs = morning.validateTypedDoneWhen(good);
      assert.equal(mine.ok, theirs.ok, `verdict drift on ${JSON.stringify(good)}`);
      assert.deepEqual(mine.typed, theirs.typed, `meaning drift on ${JSON.stringify(good)}`);
    }
    for (const [what, bad] of BAD) {
      const mine = dw.validateTypedDoneWhen(bad);
      const theirs = morning.validateTypedDoneWhen(bad);
      assert.equal(mine.ok, theirs.ok, `verdict drift on ${what}: cloud=${mine.ok} machine=${theirs.ok}`);
    }
  });

  it("the caps are the same numbers, not merely both 'capped'", () => {
    assert.ok(morning, "NOT_MEASURED — morning is not checked out beside this repository");
    assert.equal(dw.TYPED_PATH_CAP, morning.TYPED_PATH_CAP);
    assert.equal(dw.TYPED_PATTERN_CAP, morning.TYPED_PATTERN_CAP);
    assert.deepEqual(
      Object.keys(dw.TYPED_DONE_WHEN_VERIFIERS).sort(),
      Object.keys(morning.TYPED_VERIFIERS).sort(),
    );
  });

  it("a path exactly at the cap is accepted and one character more is not", () => {
    const at = `src/${"a".repeat(dw.TYPED_PATH_CAP - 4)}`;
    assert.equal(at.length, dw.TYPED_PATH_CAP);
    assert.equal(dw.validateTypedDoneWhen({ verifier: "path-exists", path: at }).ok, true);
    assert.equal(dw.validateTypedDoneWhen({ verifier: "path-exists", path: `${at}a` }).ok, false);
  });
});

describe("the gate, the column and the claim", () => {
  it("doneWhenGate takes an object and keeps the parameters beside the name", () => {
    const g = dw.doneWhenGate({ verifier: "path-exists", path: "src/login.jsx" });
    assert.equal(g.error, undefined);
    assert.equal(g.verifier, "path-exists");
    assert.deepEqual(g.typed, { verifier: "path-exists", path: "src/login.jsx" });
  });

  it("and still takes the string vocabulary, with no typed bar", () => {
    const g = dw.doneWhenGate("npm test");
    assert.equal(g.verifier, "npm-test");
    assert.equal(g.typed, null);
  });

  it("a refused typed bar is a 400 that says what to send instead", async () => {
    const g = dw.doneWhenGate({ verifier: "path-exists", path: "../../etc/passwd" });
    assert.ok(g.error, "a path climbing out of the repository was accepted");
    assert.equal(g.error.status, 400);
    const body = await g.error.json();
    assert.match(body.error, /climbs out/);
    assert.match(body.blocked.do, /path-exists/);
    /* Was ["path-exists", "grep-q"] until 2026-10-07, when the strong bar
     * joined the table on both sides (morning's TYPED_VERIFIERS first). The
     * list is the table's keys, so it grows with the table — an expectation
     * that changed, not a loosening. `department` joined 2026-10-20 (audit v2
     * F10), on both sides, the same way. */
    assert.deepEqual(body.accepted, ["path-exists", "grep-q", "repo-tests", "department"]);
    assert.match(body.blocked.do, /"verifier":"department"/, "the refusal does not show the department shape");
  });

  /**
   * EVERY CALL SITE, NOT TWO SPELLINGS.
   *
   * The first version of this test scanned `workspace/index.ts` for two
   * hard-coded strings and called them "both mission writers". An independent
   * review found three more writers that take a typed bar and cannot store it
   * — `report`'s `start`, the fleet PARENT, and every fleet STREAM — and this
   * test stayed green over all three, because none of them is spelled like the
   * two literals. A check that names the lines it expects instead of the
   * property it wants is a check the next writer walks past.
   *
   * The property: `doneWhenGate` accepts an object at EVERY call site, so
   * every call site must either store the parameters or refuse them by name.
   * Silently keeping the verifier name is the one thing that must not happen —
   * "path-exists" is not in the string vocabulary, so the founder is answered
   * 200 at the door and the worker is told the bar was rejected.
   */
  const GATE_CALL = /\b(?:const|let)\s+(\w+)\s*=\s*doneWhenGate\(/g;

  /**
   * Every `x = doneWhenGate(...)` in a file, with everything from it up to the
   * NEXT gate call (or the end of the file).
   *
   * The window matters and was measured: the first version read 3,000
   * characters, and `report`'s `start` gates at one line and inserts 118 lines
   * later — so removing its `done_when_typed` left this test GREEN. A window
   * that stops short is a scan that reports on the part of the code it
   * happened to reach. Bounding at the next gate call instead keeps two sites
   * from covering for each other.
   */
  function gateCallSites(src, file) {
    const starts = [...src.matchAll(GATE_CALL)];
    return starts.map((m, i) => ({
      file,
      name: m[1],
      at: m.index,
      after: src.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : src.length),
    }));
  }

  const SITES = [
    ...gateCallSites(WORKSPACE, "workspace/index.ts"),
    ...gateCallSites(REPORT, "report/index.ts"),
    ...gateCallSites(readFileSync(join(ROOT, "functions/_shared/fleet-streams.ts"), "utf8"), "_shared/fleet-streams.ts"),
    ...gateCallSites(readFileSync(join(ROOT, "functions/_shared/scheduled-instructions.ts"), "utf8"), "_shared/scheduled-instructions.ts"),
  ];

  it("CONTROL — the scan finds the gate's call sites at all", () => {
    /* Rule 11: every assertion below is vacuously true over an empty list, so
     * a regex that stopped matching would turn this file green while nothing
     * was graded. Eight is under the real count and well over zero. */
    assert.ok(SITES.length >= 8, `only ${SITES.length} doneWhenGate call sites found — the scan is broken, not the code`);
    assert.ok(new Set(SITES.map((s) => s.file)).size >= 2, "the scan is reading one file");
  });

  it("every call site either STORES the parameters or REFUSES them by name", () => {
    const silent = [];
    for (const site of SITES) {
      const stores = new RegExp(`done_when_typed:\\s*${site.name}\\.typed`).test(site.after);
      const refuses = new RegExp(`if \\(${site.name}\\.typed\\)`).test(site.after);
      /* A site that reads the verifier but never writes a row (a validity
       * check, a template) is neither, and is fine — it is only a defect when
       * the name is PERSISTED without the parameters. */
      const persists = new RegExp(`done_when:\\s*(?:String\\()?${site.name}\\.verifier`).test(site.after);
      if (persists && !stores && !refuses) silent.push(`${site.file} (${site.name})`);
    }
    assert.deepEqual(silent, [],
      "these call sites persist the verifier NAME from a gate that accepts a typed bar, and drop the parameters — "
      + "the founder is answered 200 and the worker is told the bar was rejected");
  });

  it("a fleet stream refuses a typed bar rather than storing a name it cannot grade", async () => {
    const fs = await import(pathToFileURL(join(ROOT, "functions/_shared/fleet-streams.ts")).href);
    const stream = (dw, key) => ({ stream_key: key, goal: "add the login page and its test", path_prefix: `src/${key}`, done_when: dw });
    const typed = fs.validateFleetStreams([
      stream({ verifier: "path-exists", path: "src/a/login.jsx" }, "a"),
      stream("npm test", "b"),
    ]);
    assert.equal(typed.ok, false, "a typed bar was accepted onto a fleet stream, whose column is text");
    assert.equal(typed.reason, "typed_done_when_not_on_streams");
    /* CONTROL: the ordinary vocabulary still works, so the refusal above is
     * about the shape and not about a validator that now refuses everything. */
    const strings = fs.validateFleetStreams([stream("npm test", "a"), stream("npm test", "b")]);
    assert.equal(strings.ok, true, JSON.stringify(strings));
    assert.deepEqual(strings.streams.map((x) => x.done_when), ["npm-test", "npm-test"]);
  });

  it("the worker is told when a stored bar no longer validates, instead of being told there is none", () => {
    const out = dw.doneWhenForWorker("npm-test", { verifier: "path-exists", path: "/etc/passwd" });
    assert.equal(out.done_when, null);
    assert.equal(out.done_when_typed, null);
    assert.ok(out.done_when_rejected, "a bar that cannot be graded was silently dropped");
    assert.match(out.done_when_rejected.why, /absolute/);
  });

  it("a mission with no typed bar is unchanged — every row written before today", () => {
    const out = dw.doneWhenForWorker("npm-test", null);
    assert.equal(out.done_when, "npm-test");
    assert.equal(out.done_when_typed, null);
    assert.equal(out.done_when_rejected, null);
  });

  it("a standing instruction refuses a typed bar by name, rather than dropping its parameters", () => {
    /* The schedule table stores done_when as text. Keeping the verifier name
     * and dropping the path would grade nothing, every morning, for ever —
     * which is worse than refusing at the keyboard. */
    /* TWO doors write a `scheduled_instructions` row — `schedule_create` and
     * the schedule template a hire can carry — and the second was found by
     * review still dropping the parameters. Both are asserted, by their own
     * gate variable, so closing one and forgetting the other is red. */
    for (const gateVar of ["createDw", "templateDw"]) {
      const re = new RegExp(`if \\(${gateVar}\\.typed\\)[\\s\\S]{0,900}?typed_done_when_not_on_schedules`);
      assert.match(WORKSPACE, re,
        `the door whose gate is ${gateVar} does not refuse a typed bar — it would keep the verifier name and drop the path`);
    }
    const at = WORKSPACE.indexOf("typed_done_when_not_on_schedules");
    assert.match(WORKSPACE.slice(at, at + 900), /start_machine_mission/,
      "the refusal does not say where a typed bar DOES work");
  });

  it("the database refuses a shape nobody could grade", () => {
    assert.match(MIGRATION, /add column if not exists done_when_typed jsonb/);
    assert.match(MIGRATION, /jsonb_typeof\(done_when_typed\) = 'object'/);
    assert.match(MIGRATION, /done_when_typed ->> 'verifier' in \('path-exists', 'grep-q'\)/);
    assert.match(MIGRATION, /comment on column public\.missions\.done_when_typed is/);
    /* It must NOT re-validate the parameters: a third copy of the path rules in
     * SQL is a third place to drift, and the migration says so in its own
     * header. The boundary and the program that runs them are the two copies
     * that exist, and the drift test above holds them together. */
    assert.doesNotMatch(MIGRATION, /char_length\(done_when_typed ->> 'path'\)/);
  });
});
