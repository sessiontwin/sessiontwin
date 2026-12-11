/**
 * A RECEIPT SHOWS THE BAR, NOT THE CUSTOMER'S HOME DIRECTORY.
 *
 * receipt.md is the body of a draft PR — the product's proof artifact, read by
 * people who are not on this Mac. A typed done_when (`grep-q`, `path-exists`)
 * is written into the contract as the absolute argv this machine runs:
 * `/Users/<name>/.nvm/.../node /Users/<name>/.../typed-verifier.js grep-q ...`.
 * Until this file the Done-when cell printed that argv verbatim, so every PR
 * body published the customer's macOS username and install paths, and the bar
 * itself ("README.md contains ok") sat at the end of it — and then a second
 * time, as JSON, in a "Typed verifier" row.
 *
 * What this file holds receiptMarkdown to:
 *   H1  a typed bar renders in plain words: no home directory, no node binary
 *       path, the file it reads named once, the typed object shown once.
 *   H2  receipt.json is untouched: it still carries the exact command the
 *       verifier ran, and it still recomputes from the ledger byte for byte.
 *   H3  a typed NAME on a command that is not morning's verifier program is
 *       not rendered as that verifier's plain words — the cell shows the
 *       command that actually ran (the label is not believed either; see
 *       a-graded-mission-leaves-a-receipt-anyone-can-recompute.test.js R5).
 *   H4  human interventions read "answered by a person", not the ledger's
 *       event vocabulary.
 *
 * RED ON MAIN: receiptMarkdown prints `code(r.bar.done_when)`, the absolute
 * argv, so H1 fails on process.execPath / os.homedir(); H4 fails on the
 * "(DecisionResolved, author human)" wording.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { hashEvent } from "stwin";

import { buildReceipt, readLedger, writeReceipt, receiptMarkdown } from "../lib/receipt.js";
import { typedDoneWhenCommand } from "../lib/done-when.js";

// The real home directory is what must not leak, so read it BEFORE the test
// moves HOME to a scratch directory (after which os.homedir() would return the
// scratch path and the assertion below would be vacuous).
const REAL_HOME = homedir();

process.env.MORNING_CREDENTIAL_STORE = "file";
const prevHome = process.env.HOME;
const made = [];
function scratch(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
process.env.HOME = scratch("morning-receipt-nohome-home-");
after(() => {
  process.env.HOME = prevHome;
  for (const d of made.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

/** A hash-chained ledger built the way stwin's Log.append builds one. */
function chain(cores) {
  let prev = "0".repeat(64);
  return cores.map((core, i) => {
    const full = { seq: i + 1, ts: new Date(Date.UTC(2026, 9, 10, 12, 0, i)).toISOString(), actor: "runtime", ...core };
    const hash = hashEvent(prev, full);
    const ev = { ...full, prev, hash };
    prev = hash;
    return ev;
  });
}
function created(outcomes) {
  return { type: "MissionCreated", payload: { id: "mi_NOHOME1", goal: "add an ok line to the readme", contract: { outcomes }, baseRev: "b".repeat(40) } };
}
const verdict = { type: "VerificationVerdict", payload: { verdict: "PASS", results: [{ id: "done-when", status: "PASS" }], verifier: "independent-verifier", checkout: "clean worktree @ HEAD" } };
const tail = [
  { type: "MissionPhaseChanged", payload: { from: "VERIFYING", to: "COMPLETED" } },
  { type: "MissionCompleted", payload: { verdict: "PASS" } },
];

/** Write the ledger into a scratch repo and let writeReceipt produce both files. */
function receiptFor(events) {
  const repo = scratch("morning-receipt-nohome-repo-");
  mkdirSync(join(repo, ".stwin"));
  writeFileSync(join(repo, ".stwin", "events.jsonl"), chain(events).map((e) => JSON.stringify(e)).join("\n") + "\n");
  const w = writeReceipt(repo, { headCommit: "c".repeat(40), now: new Date(Date.UTC(2026, 9, 10, 13)) });
  assert.equal(w.ok, true, `HARNESS: no receipt was written: ${JSON.stringify(w)}`);
  return {
    repo,
    md: readFileSync(join(repo, ".stwin", "receipt.md"), "utf8"),
    jsonText: readFileSync(join(repo, ".stwin", "receipt.json"), "utf8"),
  };
}
const count = (text, needle) => text.split(needle).length - 1;

const GREP = { verifier: "grep-q", path: "README.md", pattern: "ok" };
const GREP_RUN = typedDoneWhenCommand(GREP);

describe("H1 a typed bar renders in plain words", () => {
  it("HARNESS: the command a typed bar runs carries this machine's absolute paths", () => {
    assert.ok(GREP_RUN.includes(process.execPath), `typedDoneWhenCommand no longer embeds process.execPath, so this file proves nothing: ${GREP_RUN}`);
  });

  it("grep-q: no home directory, no node path; README.md and the pattern are named", () => {
    const { md } = receiptFor([created([{ id: "done-when", run: GREP_RUN, typed: GREP }]), verdict, ...tail]);
    assert.ok(!md.includes(process.execPath), `receipt.md carries the node binary path ${process.execPath}:\n${md}`);
    if (REAL_HOME && REAL_HOME !== "/") {
      assert.ok(!md.includes(REAL_HOME), `receipt.md carries the home directory ${REAL_HOME}:\n${md}`);
    }
    assert.ok(!md.includes("typed-verifier.js"), `receipt.md names morning's program path:\n${md}`);
    assert.ok(md.includes("README.md"), `receipt.md does not name the file the bar reads:\n${md}`);
    assert.ok(md.includes('grep-q: README.md contains "ok"'), `the Done-when cell is not the bar in plain words:\n${md}`);
  });

  it("the typed object is shown once, not again as JSON", () => {
    const { md } = receiptFor([created([{ id: "done-when", run: GREP_RUN, typed: GREP }]), verdict, ...tail]);
    assert.equal(count(md, "README.md"), 1, `README.md appears ${count(md, "README.md")} times:\n${md}`);
    assert.ok(!md.includes('"verifier"'), `receipt.md repeats the typed object as JSON:\n${md}`);
  });

  it("path-exists: the path, in plain words, and nothing of this machine", () => {
    const typed = { verifier: "path-exists", path: "docs/CHANGELOG.md" };
    const { md } = receiptFor([created([{ id: "done-when", run: typedDoneWhenCommand(typed), typed }]), verdict, ...tail]);
    assert.ok(md.includes("path-exists: docs/CHANGELOG.md"), `the Done-when cell is not the bar in plain words:\n${md}`);
    assert.ok(!md.includes(process.execPath), `receipt.md carries the node binary path:\n${md}`);
    if (REAL_HOME && REAL_HOME !== "/") assert.ok(!md.includes(REAL_HOME), `receipt.md carries the home directory:\n${md}`);
    assert.equal(count(md, "docs/CHANGELOG.md"), 1, md);
  });
});

describe("H1b a department bar is morning's own read-only verifier too", () => {
  /* The department grader reads the document and the files it cites, and runs
   * none of the repository's code — so its PASS is bare, and its cell is the
   * bar in plain words, like path-exists and grep-q. */
  const DEPT = { verifier: "department", department: "finance", path: "docs/finance/FINANCE-MODEL.md" };
  it("the department and the document, in plain words, and nothing of this machine", () => {
    const { md } = receiptFor([created([{ id: "done-when", run: typedDoneWhenCommand(DEPT), typed: DEPT }]), verdict, ...tail]);
    assert.ok(md.includes("department: finance document docs/finance/FINANCE-MODEL.md"), `the Done-when cell is not the bar in plain words:\n${md}`);
    assert.ok(!md.includes(process.execPath), `receipt.md carries the node binary path:\n${md}`);
    assert.ok(!md.includes("typed-verifier.js"), `receipt.md names morning's program path:\n${md}`);
    assert.equal(count(md, "docs/finance/FINANCE-MODEL.md"), 1, md);
  });

  it("its PASS is not labelled participant-executed: the grader runs no repository code", () => {
    const { jsonText } = receiptFor([created([{ id: "done-when", run: typedDoneWhenCommand(DEPT), typed: DEPT }]), verdict, ...tail]);
    const r = JSON.parse(jsonText);
    assert.equal(r.verdict.participant_executed, false, JSON.stringify(r.verdict));
    assert.match(r.verdict.label_reasons.join(" "), /department/);
  });
});

describe("H2 receipt.json is untouched and still recomputes byte for byte", () => {
  it("the JSON keeps the exact command, and a fold of the ledger writes the same bytes", () => {
    const { repo, jsonText } = receiptFor([created([{ id: "done-when", run: GREP_RUN, typed: GREP }]), verdict, ...tail]);
    const stored = JSON.parse(jsonText);
    assert.equal(stored.bar.done_when, GREP_RUN, "receipt.json must keep the argv the verifier actually ran");
    assert.deepEqual(stored.bar.typed, GREP);
    const again = buildReceipt(readLedger(join(repo, ".stwin")), stored.observed);
    assert.equal(JSON.stringify(again, null, 2) + "\n", jsonText);
  });
});

describe("H3 a typed name on someone else's command is not dressed up", () => {
  it("the cell shows the command that ran, not grep-q's plain words", () => {
    const { md } = receiptFor([created([{ id: "done-when", run: "./grade.sh", typed: { verifier: "grep-q", path: "README.md", pattern: "ok" } }]), verdict, ...tail]);
    assert.ok(md.includes("`./grade.sh`"), `the command that ran is not shown:\n${md}`);
    assert.ok(!md.includes('grep-q: README.md contains "ok"'), `a typed name on ./grade.sh was rendered as morning's verifier:\n${md}`);
  });
});

describe("H4 human interventions in a reader's words", () => {
  it("says 'answered by a person', not the ledger's event vocabulary", () => {
    const events = [
      created([{ id: "done-when", run: GREP_RUN, typed: GREP }]),
      { type: "DecisionResolved", payload: { id: "d1", choice: "approve", author: "human" } },
      verdict, ...tail,
    ];
    const { md, jsonText } = receiptFor(events);
    assert.ok(md.includes("answered by a person"), md);
    assert.ok(!md.includes("DecisionResolved, author human"), md);
    assert.match(md, /\| Human interventions \| 1 /, md);
    assert.equal(md, receiptMarkdown(JSON.parse(jsonText)), "the markdown is the JSON rendered, nothing more");
  });
});
