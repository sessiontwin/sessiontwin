// A decision the founder already made is not a question, and a repository's
// failures are not a blank page.
//
// MEASURED: `founder_rulings` has had rows since 2026-08-30 and the SPA has
// had a `FounderRulingPanel` to write them. `mission_outcomes` has recorded
// how every finished mission ended since 2026-09-01. The brief — the ONE
// document a participant is guaranteed to read — carried NEITHER. So a model
// re-litigated a decision the founder had written down last week, and a model
// starting the fourth attempt at an objective was told nothing about the three
// that failed.
//
// THE OBSERVABLE, on the compiled text, for each of the two sections:
//
//     rows present   the heading, and every row, as rows — no gloss, no
//                    summary, the founder's own sentence verbatim
//     nothing given  NO HEADING AT ALL. Not a heading over "none": this
//                    runtime cannot tell "the company has no rulings" from
//                    "no rulings reached this brief", so it asserts neither.
//     over the cap   whole rows dropped from the end, never a partial row,
//                    and the count of dropped rows printed
//
// …and rule 6: BOTH production routes to a brief — `Supervisor.writeBrief()`
// and `stwin brief` — carry both sections, because the hook tells a refused
// participant to run `stwin brief` and a section only one route carries is a
// section the model may never see.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import {
  compileBrief, rulingsBlock, historyBlock, RULINGS_MAX_BYTES, HISTORY_MAX_BYTES,
} from "../../src/brief.js";
import { Supervisor, founderRulingsOf, missionHistoryOf } from "../../src/supervise.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const LEDGER = [
  { seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
    id: "mi_R", goal: "add a /login page",
    contract: { outcomes: [{ id: "tests", run: "npm test" }], invariants: [], maxRepairs: 3 },
    policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
    constraints: [],
  } },
];

// `founder_rulings` rows, in the shape the context pack sends them:
// subject_kind, ruling, reason — newest first.
const RULINGS = [
  { subject_kind: "verdict", ruling: "overridden", reason: "the suite passed and the page renders blank; this is not done" },
  { subject_kind: "document", ruling: "edited", reason: "cut the second paragraph, it claimed a capability nobody ran" },
  { subject_kind: "skill", ruling: "accepted" },
];

// `mission_outcomes` joined to `missions`, newest first.
const HISTORY = [
  { mission_id: "mi_3", goal: "add a /login page", verdict: "FAIL", attempts: 3, human_touches: 2, regressions: 1, ended_at: "2026-09-14T09:00:00.000Z" },
  { mission_id: "mi_2", goal: "add a /login page", verdict: "ABANDONED", attempts: 0, human_touches: 1, regressions: 0, ended_at: "2026-09-11T09:00:00.000Z" },
  { mission_id: "mi_1", goal: "add a /login page", verdict: "INCONCLUSIVE", attempts: 1, human_touches: 0, regressions: 0, ended_at: "2026-09-08T09:00:00.000Z" },
];

const RULINGS_HEAD = /^## THE FOUNDER HAS ALREADY RULED ON THESE/m;
const HISTORY_HEAD = /^## EARLIER MISSIONS ON THIS REPOSITORY/m;

// ───────────────────────────────────────────────────────────────────────────
describe("the founder's rulings reach the brief, as rows", () => {
  test("present: every row, their sentence verbatim, nothing summarised", () => {
    const brief = compileBrief(LEDGER, { rulings: { rows: RULINGS, source: ".stwin/founder-rulings.json" } });
    assert.match(brief, RULINGS_HEAD);
    assert.ok(brief.includes("- verdict overridden — the suite passed and the page renders blank; this is not done"));
    assert.ok(brief.includes("- document edited — cut the second paragraph, it claimed a capability nobody ran"));
    // No reason on the row ⇒ two words and stop. Not "no reason given", which
    // would be a sentence this runtime wrote rather than a column it read.
    assert.ok(brief.includes("- skill accepted\n"));
    assert.doesNotMatch(brief, /no reason (given|recorded)/i);
    assert.doesNotMatch(brief, /not shown/, "three short rulings are nowhere near the cap");
  });

  test("absent: no heading at all when there is nothing to say", () => {
    for (const r of [undefined, null, [], {}, { rows: [] }, { rows: null }, "", 0, { rows: [{}, { ruling: "accepted" }, { subject_kind: "skill" }] }]) {
      assert.doesNotMatch(compileBrief(LEDGER, { rulings: r }), RULINGS_HEAD, JSON.stringify(r));
    }
    // …and never the shape this section exists to forbid.
    assert.doesNotMatch(compileBrief(LEDGER, { rulings: [] }), /RULED ON THESE[\s\S]{0,80}none/i);
  });

  test("a row missing either closed-vocabulary word is skipped, not printed with a placeholder", () => {
    const block = rulingsBlock([
      { subject_kind: "", ruling: "accepted", reason: "the user said yes to nothing identifiable" },
      { subject_kind: "mission", ruling: "", reason: "and nothing identifiable to this one" },
      { subject_kind: "mission", ruling: "rejected", reason: "this one is a real row" },
    ]);
    const rows = block.filter((l) => l.startsWith("- "));
    assert.equal(rows.length, 1);
    assert.equal(rows[0], "- mission rejected — this one is a real row");
    assert.doesNotMatch(block.join("\n"), /UNKNOWN/);
  });

  test("over the cap: whole rows dropped from the end, the count named, never a partial row", () => {
    // `founder_rulings.reason` is CHECKed at 12..600 characters, so this is the
    // widest legal row the table admits — and multi-byte, so a byte cap and a
    // character cap are not the same number.
    const reason = "règle — ".repeat(75).slice(0, 600);
    const rows = Array.from({ length: 40 }, (_, i) => ({ subject_kind: "document", ruling: "edited", reason: `${i} ${reason}` }));
    const block = rulingsBlock({ rows, source: ".stwin/founder-rulings.json" });
    const kept = block.filter((l) => l.startsWith("- "));
    const body = kept.join("\n");
    assert.ok(Buffer.byteLength(body, "utf8") <= RULINGS_MAX_BYTES, `carried ${Buffer.byteLength(body, "utf8")} bytes, cap is ${RULINGS_MAX_BYTES}`);
    assert.ok(kept.length > 0 && kept.length < rows.length, `kept ${kept.length} of ${rows.length}`);
    // Every kept row is WHOLE: it still ends with the last characters of the
    // reason it was given. A byte cut mid-reason would change what the user said.
    for (const line of kept) assert.ok(line.endsWith(reason.trim().slice(-24)), `a row was cut: ${line.slice(-40)}`);
    const tail = block[block.length - 1];
    assert.match(tail, /^\(… \d+ ruling\(s\) not shown — the brief carries at most 4096 bytes of rulings, newest first; the rows are in \.stwin\/founder-rulings\.json\)$/);
    assert.equal(Number(/(\d+) ruling/.exec(tail)[1]), rows.length - kept.length, "the number in the sentence is the number of rows dropped");
  });

  test("the cap is absolute: a single row larger than the whole budget is NOT carried, and the drop is named", () => {
    // No row `founder_rulings` admits can do this — `reason` is CHECKed at 600
    // characters — so this is the defensive case. The rule that must hold is
    // that the cap is never raised to fit one row: the row is dropped and the
    // sentence says so, which is exactly what the pack does one layer up.
    const rows = [{ subject_kind: "document", ruling: "edited", reason: "x".repeat(RULINGS_MAX_BYTES + 50) }, ...RULINGS];
    const block = rulingsBlock({ rows, source: ".stwin/founder-rulings.json" });
    assert.equal(block.filter((l) => l.startsWith("- ")).length, 0, "the cap was raised to fit one row");
    assert.match(block[block.length - 1], /^\(… 4 ruling\(s\) not shown/);
    assert.ok(Buffer.byteLength(block.join("\n"), "utf8") < RULINGS_MAX_BYTES);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("how the earlier missions on this repository ended", () => {
  test("present: the verdict word, the counts, the goal — and no invented why", () => {
    const brief = compileBrief(LEDGER, { history: { rows: HISTORY, source: ".stwin/mission-history.json" } });
    assert.match(brief, HISTORY_HEAD);
    assert.ok(brief.includes("- [FAIL] 2026-09-14  3 graded attempt(s), 2 human touch(es), 1 regression(s)  (mi_3)"));
    assert.ok(brief.includes("- [ABANDONED] 2026-09-11  0 graded attempt(s), 1 human touch(es), 0 regression(s)  (mi_2)"));
    assert.ok(brief.includes("- [INCONCLUSIVE] 2026-09-08  1 graded attempt(s), 0 human touch(es), 0 regression(s)  (mi_1)"));
    assert.ok(brief.includes("         goal: add a /login page"));
    // §38: the four words are the closed vocabulary `mission_outcomes.verdict`
    // admits, and the section says out loud that no column holds the reason.
    assert.match(brief, /WHY a mission ended that way is in no column, so it is not here/);
    assert.doesNotMatch(brief, /because (it|the)/i);
  });

  test("absent: no heading at all when there is nothing to say", () => {
    for (const h of [undefined, null, [], {}, { rows: [] }, { rows: [{ mission_id: "x", goal: "y" }] }]) {
      assert.doesNotMatch(compileBrief(LEDGER, { history: h }), HISTORY_HEAD, JSON.stringify(h));
    }
    assert.doesNotMatch(compileBrief(LEDGER, { history: [] }), /no failures recorded/i);
  });

  test("a count nobody measured reads UNKNOWN, never 0", () => {
    const block = historyBlock([{ mission_id: "mi_x", goal: "g", verdict: "FAIL", ended_at: "2026-09-14T00:00:00.000Z" }]);
    const line = block.find((l) => l.startsWith("- ["));
    assert.match(line, /UNKNOWN graded attempts/);
    assert.match(line, /UNKNOWN human touches/);
    assert.match(line, /UNKNOWN regressions/);
    assert.doesNotMatch(line, /\b0 (graded|human|regression)/, "0 would say the mission was never touched — a measurement nobody made");
    // A measured zero still prints as a zero: the schema's default IS a count.
    const measured = historyBlock([{ mission_id: "mi_y", goal: "g", verdict: "PASS", attempts: 1, human_touches: 0, regressions: 0, ended_at: "2026-09-14T00:00:00.000Z" }]);
    assert.match(measured.find((l) => l.startsWith("- [")), /0 human touch\(es\), 0 regression\(s\)/);
  });

  test("over the cap: whole missions dropped from the end, the count named, the goal never cut", () => {
    const goal = "make the login page work for a user whose session expired mid-request";
    const rows = Array.from({ length: 60 }, (_, i) => ({
      mission_id: `mi_${i}`, goal, verdict: "FAIL", attempts: i, human_touches: 0, regressions: 0,
      ended_at: "2026-09-14T09:00:00.000Z",
    }));
    const block = historyBlock({ rows, source: ".stwin/mission-history.json" });
    const kept = block.filter((l) => l.startsWith("- ["));
    const body = block.filter((l) => l.startsWith("- [")).join("\n");
    assert.ok(Buffer.byteLength(body, "utf8") <= HISTORY_MAX_BYTES, `carried ${Buffer.byteLength(body, "utf8")} bytes, cap is ${HISTORY_MAX_BYTES}`);
    assert.ok(kept.length > 0 && kept.length < rows.length, `kept ${kept.length} of ${rows.length}`);
    for (const line of kept) assert.ok(line.endsWith(`         goal: ${goal}`), `a mission was cut: ${JSON.stringify(line.slice(-40))}`);
    const tail = block[block.length - 1];
    assert.match(tail, /^\(… \d+ mission\(s\) not shown — the brief carries at most 2048 bytes of history, newest first; the rows are in \.stwin\/mission-history\.json\)$/);
    assert.equal(Number(/(\d+) mission/.exec(tail)[1]), rows.length - kept.length);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("rule 6 — both production routes to a brief carry both sections", () => {
  const repos = [];
  test.after(() => repos.forEach((d) => rmSync(d, { recursive: true, force: true })));

  function scratchRepo({ withRows }) {
    const dir = mkdtempSync(join(tmpdir(), "stwin-brief-rulings-"));
    repos.push(dir);
    const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }));
    writeFileSync(join(dir, "a.test.js"), "import { test } from 'node:test'; test('x', () => {});\n");
    git("add", "."); git("commit", "-qm", "first");
    mkdirSync(join(dir, ".stwin"), { recursive: true });
    if (withRows) {
      writeFileSync(join(dir, ".stwin", "founder-rulings.json"), `${JSON.stringify({ rows: RULINGS, source: "claim" })}\n`);
      writeFileSync(join(dir, ".stwin", "mission-history.json"), `${JSON.stringify({ rows: HISTORY, source: "claim" })}\n`);
    }
    return dir;
  }

  test("the seams read the files, and say nothing for a missing, malformed or row-less one", () => {
    const dir = scratchRepo({ withRows: true });
    assert.equal(founderRulingsOf(dir).rows.length, 3);
    assert.equal(founderRulingsOf(dir).source, ".stwin/founder-rulings.json");
    assert.equal(missionHistoryOf(dir).rows.length, 3);
    assert.equal(founderRulingsOf("/no/such/repo"), undefined);
    assert.equal(missionHistoryOf("/no/such/repo"), undefined);
    writeFileSync(join(dir, ".stwin", "founder-rulings.json"), "{not json");
    assert.equal(founderRulingsOf(dir), undefined);
    // `{"rows": []}` is a file asserting the company has none, which this
    // runtime cannot distinguish from nobody having written it. Neither may
    // print a heading.
    writeFileSync(join(dir, ".stwin", "mission-history.json"), JSON.stringify({ rows: [] }));
    assert.equal(missionHistoryOf(dir), undefined);
  });

  test("Supervisor.writeBrief carries both sections, and carries neither when the rows are absent", () => {
    const withRows = scratchRepo({ withRows: true });
    const text = new Supervisor({ log: { read: () => LEDGER, append: () => {} }, repo: withRows }).writeBrief().text;
    assert.match(text, RULINGS_HEAD);
    assert.ok(text.includes("- verdict overridden — the suite passed and the page renders blank; this is not done"));
    assert.match(text, HISTORY_HEAD);
    assert.ok(text.includes("- [FAIL] 2026-09-14"));

    const bare = scratchRepo({ withRows: false });
    const empty = new Supervisor({ log: { read: () => LEDGER, append: () => {} }, repo: bare }).writeBrief().text;
    assert.doesNotMatch(empty, RULINGS_HEAD);
    assert.doesNotMatch(empty, HISTORY_HEAD);
    assert.match(empty, /## CONTRACT/, "harness: it is still a brief");
  });

  test("`stwin brief` — the route the hook sends a refused participant down — carries both too", () => {
    const dir = scratchRepo({ withRows: true });
    const keys = mkdtempSync(join(tmpdir(), "stwin-brief-rulings-keys-"));
    repos.push(keys);
    const env = scrubbedStwinEnv({ STWIN_REPO: dir, STWIN_KEY_HOME: keys });
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], independence: "required", maxRepairs: 3,
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    must("node", [CLI, "start", "add a /login page"], { cwd: dir, encoding: "utf8", env }, { what: "stwin start" });
    const r = must("node", [CLI, "brief"], { cwd: dir, encoding: "utf8", env }, { what: "stwin brief" });
    assert.match(r.stdout, RULINGS_HEAD);
    assert.ok(r.stdout.includes("- document edited — cut the second paragraph, it claimed a capability nobody ran"));
    assert.match(r.stdout, HISTORY_HEAD);
    assert.ok(r.stdout.includes("- [ABANDONED] 2026-09-11"));
  });
});
