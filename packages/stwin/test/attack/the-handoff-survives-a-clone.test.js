// The durable state died with the machine.
//
// MEASURED 2026-08-19 (rescue 7220f92, D4), ported 2026-10-01; still live on
// main before this commit, where there was no `stwin handoff` at all.
//
// `stwin init` writes `.stwin/` into `.gitignore` — by design: a live ledger
// committed into git goes stale and becomes somebody else's false evidence
// (measured; `stwin status` warns about it). The consequence was never stated:
// a fresh `git clone` of a mission repository contains NO mission. Every claim
// about work surviving the agent assumed state that is, at this layer,
// machine-local.
//
// The resolution: the LIVE LEDGER stays local; a HANDOFF is an explicit,
// immutable, mission-stamped artifact produced at a moment somebody chose. It
// is safe to commit or send precisely because it says which mission and which
// commit it describes, so a reader can tell it is stale instead of believing it.
//
// Also pinned here, from the same rescue passes: `--out` with no value printed
// to stdout and wrote no file (930d0d3); `--out` to an unwritable path threw a
// stack trace (ae36a0f); and the exam section promised "the verifier will
// refuse" a removed obligation over a baseline that could not see one (591fd98).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scratch } from "../helpers/scratch.js";
import { startedMission } from "../helpers/mission.js";
import { refused } from "../helpers/spawn.js";
import { compileHandoff, HANDOFF_FORMAT } from "../../src/handoff.js";

const ledger = (spec, ...ev) => [
  { seq: 1, ts: "2026-08-19T09:00:00.000Z", type: "MissionCreated", actor: "human",
    payload: { id: "mi_PORT", goal: "migrate the tax engine", policy: {},
               contract: { outcomes: [{ id: "tests", run: "npm test" }] },
               constraints: ["never import node:fs"], baseRev: "abc1234", ...(spec ? { spec } : {}) } },
  ...ev.map((e, i) => ({ seq: i + 2, ts: "2026-08-19T09:05:00.000Z", actor: "claude-code", ...e })),
];

const full = () => compileHandoff(ledger({ executed: { names: ["keeps"], counts: { tests: 1 }, loadFailures: [], unmeasured: [] } },
  { type: "DecisionRecorded", payload: { text: "Segment DP over regex\n\nS8 took 189,502ms; ~2.3x per ** group." } },
  { type: "ApproachRuledOut", payload: { text: "one big RegExp\n\nexponential in the number of ** groups" } },
), { head: "deadbee" });

describe("the handoff survives a clone — the document", () => {
  test("it carries the goal, the contract and the constraints", () => {
    const h = full();
    assert.match(h, /migrate the tax engine/);
    assert.match(h, /npm test/);
    assert.match(h, /never import node:fs/);
  });

  test("THE MEASURED FAILURE: the decisions travel, in full", () => {
    const h = full();
    assert.match(h, /Segment DP over regex/);
    assert.match(h, /189,502ms/, "the measurement is the part worth carrying");
    assert.match(h, /one big RegExp/);
    assert.doesNotMatch(h, /undefined/);
  });

  test("it is stamped, so a reader can tell it is somebody else's", () => {
    const h = full();
    assert.match(h, /mi_PORT/, "which mission");
    assert.match(h, /deadbee/, "which commit");
    assert.match(h, /abc1234/, "which commit the exam was read from");
    assert.match(h, new RegExp(HANDOFF_FORMAT), "which format");
  });

  test("on a healthy baseline it says what the verifier refuses AND what it cannot see", () => {
    const h = full();
    assert.match(h, /refuses a decrease on either axis/);
    assert.match(h, /cannot see a promise that keeps its name/);
  });

  test("on a starved baseline it does not promise a refusal, and names the files", () => {
    const h = compileHandoff(ledger({ executed: { names: ["sanity"], counts: { tests: 2 },
      loadFailures: ["test/feature.test.js"], unmeasured: [] } }), { head: "deadbee" });
    assert.doesNotMatch(h, /refuses a decrease/,
      "the handoff promised a refusal the verifier could not make — the 591fd98 sentence");
    assert.match(h, /test\/feature\.test\.js/);
    assert.match(h, /floor, not the whole exam/);
  });

  test("a mission with nothing recorded still produces a usable handoff", () => {
    const h = compileHandoff(ledger(null), { head: "deadbee" });
    assert.match(h, /migrate the tax engine/);
    assert.match(h, /Nothing was recorded/);
    assert.doesNotMatch(h, /undefined/);
  });
});

describe("the handoff survives a clone — the CLI", () => {
  test("THE MEASURED FAILURE: a clone holds no mission, and the handoff written beside it carries one", () => {
    const m = startedMission({ prefix: "stwin-handoff-" });
    try {
      m.must(["record", "decision", JSON.stringify({ choice: "adapter over rewrite", rationale: "47 call sites" })]);
      m.must(["handoff", "--out", "HANDOFF.md"], { what: "stwin handoff --out" });
      assert.ok(existsSync(join(m.repo, "HANDOFF.md")), "no file was written");
      m.git("add", "HANDOFF.md"); m.git("commit", "-q", "-m", "handoff");

      const clone = scratch("stwin-handoff-clone-");
      execFileSync("git", ["clone", "-q", m.repo, clone], { stdio: "pipe" });
      assert.equal(existsSync(join(clone, ".stwin", "events.jsonl")), false,
        "harness failure — the ledger travelled with the clone, so this test measures nothing");
      const h = readFileSync(join(clone, "HANDOFF.md"), "utf8");
      const id = m.events()[0].payload.id;
      assert.match(h, new RegExp(id), "the clone cannot tell whose mission this is");
      assert.match(h, /adapter over rewrite/);
      assert.match(h, /47 call sites/);
    } finally { m.cleanup(); }
  });

  test("`--out` with no value is refused, not printed to stdout", () => {
    const m = startedMission({ prefix: "stwin-handoff-noval-" });
    try { refused(m.cli("handoff", "--out"), /--out needs a value/, "stwin handoff --out"); }
    finally { m.cleanup(); }
  });

  test("`--out` to a path that cannot be written is refused, not a stack trace", () => {
    const m = startedMission({ prefix: "stwin-handoff-unwritable-" });
    try {
      writeFileSync(join(m.repo, "a-file"), "x");
      refused(m.cli("handoff", "--out", "a-file/HANDOFF.md"), /cannot write a-file\/HANDOFF\.md/, "stwin handoff --out <unwritable>");
    } finally { m.cleanup(); }
  });
});
