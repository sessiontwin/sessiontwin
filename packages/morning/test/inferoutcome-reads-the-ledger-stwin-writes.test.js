/**
 * inferOutcome READS THE LEDGER STWIN ACTUALLY WRITES.
 *
 * stwin's `Log.append(type, payload)` writes every event as
 * `{seq, ts, actor, type, payload, prev, hash}` — there is no `data` key.
 * `inferOutcome()` read `last.data`, `q.data` and `lastPhaseChange.data`, so on
 * a real ledger every branch keyed on the verdict word found `{}` and fell
 * through to the pre-column branch: a PASS verdict closed as
 * `{passed:false, status:"failed", summary:"Verification failed locally."}`.
 * The ABANDONED and QUARANTINED detail branches were dead the same way. The
 * suites beside this one stayed green because their fixtures say `data:`,
 * which is not what the runtime writes.
 *
 * Found 2026-10-01 by running a real mission (`stwin init --done-when 'test -f
 * done.txt'`, `stwin start`, commit done.txt, `stwin complete` → REJECTED by
 * `work-happened`) and feeding its `.stwin/events.jsonl` to this function.
 *
 * A second defect sat behind the first: read naively, the same ledger returns
 * `passed:true, status:"completed"` — for a mission whose completion the
 * runtime REFUSED (verdict PASS, `CompletionRejected`, phase VERIFYING).
 * `stwin report --json` on that ledger says `inconclusive`. A PASS is only a
 * completed mission when the mission reached COMPLETED.
 *
 * Every ledger below is written by stwin itself: one by the real CLI, the rest
 * by stwin's own `Log`, never a hand-typed object.
 *
 * Callers: `run.js`, `fleet.js`, `fleet-claim.js` close the cloud mission with
 * this outcome whenever `stwin report --json` is unreadable, and spread
 * `...outcome` into every close.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { Log } from "stwin";
import { readLocalEvents, inferOutcome } from "../lib/ledger.js";

const STWIN_BIN = join(dirname(fileURLToPath(import.meta.resolve("stwin/package.json"))), "bin", "stwin.js");
const dirs = [];
let home;

function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, HOME: home, STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", NO_COLOR: "1" },
    timeout: 120000,
  });
  return r;
}
const git = (cwd, ...args) => run("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], cwd);
const stwin = (cwd, ...args) => run(process.execPath, [STWIN_BIN, ...args], cwd);

/** A ledger written by stwin's own `Log`, read back the way the worker reads it. */
function logged(entries) {
  const repo = tmp("morning-infer-log-");
  const log = new Log(join(repo, ".stwin"));
  for (const [type, payload] of entries) log.append(type, payload);
  return readLocalEvents(repo);
}

const created = ["MissionCreated", {
  id: "m-infer", goal: "infer the outcome", contract: {}, policy: {},
  budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
}];
const phase = (from, to, extra = {}) => ["MissionPhaseChanged", { from, to, ...extra }];
const verdict = (word, extra = {}) => ["VerificationVerdict", {
  verdict: word,
  results: [{ id: "done-when", status: word, judged: "deterministic", detail: "test -f done.txt" }],
  verifier: "independent-verifier",
  ...extra,
}];

let rejected; // the real mission: verdict PASS, completion refused by work-happened

before(() => {
  home = tmp("morning-infer-home-");
  const repo = tmp("morning-infer-real-");
  assert.equal(git(repo, "init", "-q").status, 0, "harness: git init");
  assert.equal(git(repo, "commit", "-q", "--allow-empty", "-m", "init").status, 0, "harness: first commit");
  const init = stwin(repo, "init", "--done-when", "test -f done.txt");
  assert.equal(init.status, 0, `harness: stwin init\n${init.stderr}`);
  const start = stwin(repo, "start", "create done.txt");
  assert.equal(start.status, 0, `harness: stwin start\n${start.stderr}`);
  writeFileSync(join(repo, "done.txt"), "");
  git(repo, "add", "-A");
  assert.equal(git(repo, "commit", "-q", "-m", "done").status, 0, "harness: commit done.txt");
  const complete = stwin(repo, "complete");
  assert.notEqual(complete.status, 0, `harness: this mission is meant to be REJECTED by work-happened\n${complete.stdout}`);
  const report = stwin(repo, "report", "--json");
  assert.equal(report.status, 0, `harness: stwin report --json\n${report.stderr}`);
  rejected = { repo, events: readLocalEvents(repo), report: JSON.parse(report.stdout) };
});

after(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("inferOutcome on a ledger the real stwin CLI wrote", () => {
  it("harness: the ledger is the shape this file is about — payload, no data, PASS then CompletionRejected", () => {
    const v = rejected.events.filter((e) => e.type === "VerificationVerdict").pop();
    assert.ok(v, "no VerificationVerdict on the real ledger");
    assert.equal("data" in v, false, "stwin's Log writes no `data` key");
    assert.equal(v.payload.verdict, "PASS");
    const r = rejected.events.filter((e) => e.type === "CompletionRejected").pop();
    assert.ok(r, "no CompletionRejected on the real ledger");
    assert.deepEqual(r.payload.failedGuards, ["work-happened"]);
    assert.equal(rejected.events.some((e) => e.type === "MissionCompleted"), false);
  });

  it("a PASS whose completion the runtime refused is inconclusive — the status stwin's own report gives — never failed, never completed", () => {
    const o = inferOutcome(rejected.events);
    assert.equal(rejected.report.status, "inconclusive", "harness: stwin's own snapshot status for this ledger");
    assert.equal(o.status, rejected.report.status);
    assert.equal(o.passed, false, "completion was refused; nothing passed to a close");
    assert.doesNotMatch(o.summary, /Verification failed locally/, "the verdict was PASS — this is the lie being removed");
    assert.match(o.summary, /PASS/);
    assert.match(o.summary, /work-happened/, "name the guard that refused, not the tests, which are fine");
  });
});

describe("inferOutcome on ledgers written by stwin's Log", () => {
  it("PASS and phase COMPLETED (MissionCompleted not yet appended) is completed — report-snapshot's `verified`", () => {
    const o = inferOutcome(logged([
      created, phase("DRAFT", "PLANNED"), phase("PLANNED", "EXECUTING"), phase("EXECUTING", "VERIFYING"),
      verdict("PASS"), phase("VERIFYING", "COMPLETED"),
    ]));
    assert.equal(o.passed, true);
    assert.equal(o.status, "completed");
  });

  it("PASS, still VERIFYING, no rejection recorded, is inconclusive — not measured to a close", () => {
    const o = inferOutcome(logged([created, phase("EXECUTING", "VERIFYING"), verdict("PASS")]));
    assert.equal(o.passed, false);
    assert.equal(o.status, "inconclusive");
    assert.match(o.summary, /PASS/);
  });

  it("FAIL is failed and keeps the verdict's own detail", () => {
    const o = inferOutcome(logged([created, phase("EXECUTING", "VERIFYING"), verdict("FAIL", { detail: "1 of 2 predicates failed" })]));
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
    assert.equal(o.summary, "1 of 2 predicates failed");
  });

  it("INCONCLUSIVE is inconclusive, never failed", () => {
    const o = inferOutcome(logged([created, phase("EXECUTING", "VERIFYING"), verdict("INCONCLUSIVE")]));
    assert.equal(o.status, "inconclusive");
    assert.equal(o.summary, "The verifier could not decide.");
  });

  it("a phase-level ABANDONED is read from the payload, and the stale PASS before it is named", () => {
    const o = inferOutcome(logged([
      created, phase("EXECUTING", "VERIFYING"), verdict("PASS"),
      phase("VERIFYING", "ABANDONED", { reason: "budget exhausted" }),
    ]));
    assert.equal(o.passed, false);
    assert.equal(o.status, "failed");
    assert.match(o.summary, /^ABANDONED — budget exhausted/);
    assert.match(o.summary, /last verification verdict was PASS/);
  });

  it("MissionQuarantined's question is read from the payload", () => {
    const o = inferOutcome(logged([
      created, verdict("PASS"),
      ["MissionQuarantined", { question: "Did the deploy land?" }],
    ]));
    assert.equal(o.status, "refused");
    assert.equal(o.summary, "Did the deploy land?");
  });
});
