// The supervisor launched participants with `stdio: "inherit"` and learned
// exactly three things about them: that one exited, with what code, and whether
// the ledger moved while it ran.
//
// Everything the tool said — what it did, what it spent, which model actually
// answered, how to continue the conversation — went to the operator's terminal
// and nowhere else. That is why "close your laptop and read a report in the
// morning" had nothing to report from, and why `stwin cost` had to be typed by a
// human who had scrolled back through a terminal that may since have been
// closed.
//
// THE DISTINGUISHING OBSERVABLE (rule 4), stated once for the whole file: after
// a launch, the LEDGER holds the tool's own accounting. Before this work the
// ledger held `ParticipantDied {reason: "exit 0"}` and nothing else, whatever
// the tool had said.
//
// Rule 5 applies throughout: every test here asserts the participant ACTUALLY
// RAN before asserting anything about what was recorded. "The fixture never
// started" and "the fixture started and was not observed" leave the same empty
// ledger, and one of them is a harness failure.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";
import { transcriptDir } from "../../src/observe.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT = join(HERE, "..", "fixtures", "agent-cli.js");

const CONTRACT = { outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }], invariants: [], maxRepairs: 1 };
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" },
                 rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] };

/**
 * A mission in EXECUTING whose participant is a tool that REPORTS on itself.
 *
 * `test/fixtures/participant.js` proves the runtime supervises any process.
 * This adapter declares `result: "claude-json"` and `resume`, which is what
 * turns a process the runtime could only count into one it can read.
 */
function scaffold({ mode = "report", env = {}, resume = true } = {}) {
  const repo = scratch("stwin-observed-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_OBSERVED", goal: "be observed while working",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "agent", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "agent" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([{
    id: "agent",
    command: "node",
    args: [AGENT, "-p", "${BRIEF}"],
    brief: "arg",
    result: "claude-json",
    ...(resume ? { resume: { flag: "--resume" } } : {}),
    env: {
      STWIN_AGENT_MODE: mode,
      STWIN_KEY_HOME: join(repo, ".keys"),
      STWIN_BIN: join(HERE, "..", "..", "bin", "stwin.js"),
      ...env,
    },
  }]);
  return { repo, log, registry, adapter: registry.get("agent") };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["agent"],
  pollMs: 25, stallMs: 20_000, maxLaunches: 2, maxWaitMs: 200, stdio: "ignore", ...over,
});

const launchRecords = (s) => fold(s.log.read()) && s.log.read().filter((e) => e.type === "ParticipantLaunchResult");

describe("a launch is observed, not merely counted", () => {
  test("the transcript is captured to a file the verifier cannot see", async () => {
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);

    // R5: prove the participant ran before believing anything about the record.
    assert.equal(r.reason, "exit", `harness failure: the fixture did not exit normally (${r.reason})`);
    assert.equal(r.code, 0, `harness failure: the fixture exited ${r.code}`);

    const dir = transcriptDir(s.repo);
    assert.ok(existsSync(dir), "no transcript directory — the launch was not captured at all");
    const files = readdirSync(dir);
    assert.equal(files.length, 1, `expected one transcript, got ${JSON.stringify(files)}`);

    const body = readFileSync(join(dir, files[0]), "utf8");
    assert.match(body, /"type":"result"/, "the tool's own result object is not in the stored transcript");
    assert.match(body, /the-model-that-answered/, "the transcript did not capture the launch's content");

    // It lives under `.stwin/`, which both verify() and the code indexer skip.
    // An artifact the verifier can grade is an artifact that can change a
    // verdict — so this is a location assertion, not a tidiness one.
    assert.ok(dir.includes(join(".stwin", "transcripts")), `transcripts escaped the mission home: ${dir}`);
    assert.equal(r.transcript.path, join(dir, files[0]));
    assert.ok(r.transcript.bytes > 0, "the sink counted no bytes from a participant that printed");
  });

  test("the tool's own accounting reaches the ledger", async () => {
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");

    const recs = launchRecords(s);
    assert.equal(recs.length, 1, "a launch produced no ParticipantLaunchResult — it was counted, not observed");
    const p = recs[0].payload;

    assert.equal(p.participant, "agent");
    assert.equal(p.reason, "exit");
    assert.equal(p.exitCode, 0);
    assert.ok(Number.isFinite(p.durationMs), "a launch with no duration is a launch nobody timed");
    assert.equal(p.sessionId, "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93");
    assert.equal(p.stopReason, "success");
    assert.equal(p.numTurns, 2);
    assert.deepEqual(p.tokens, { input: 2, output: 4, cachedInput: 7 });
    assert.equal(p.costUsd, 0.019935);
    assert.equal(p.transcript.path, r.transcript.path);
  });

  test("attribution on the real path names the model that answered, not the helper", async () => {
    // The regression this exists for: `Object.keys(modelUsage)[0]` is the HELPER
    // model, and so is "the entry with the most output tokens". The fixture's
    // table is built so both of those rules give the wrong answer — see
    // `test/fixtures/agent-cli.js`.
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");

    const p = launchRecords(s)[0].payload;
    assert.equal(p.model, "the-model-that-answered",
      "the ledger attributed the mission to the housekeeping model");
    assert.deepEqual(p.helperModels, ["helper-haiku-4-5"],
      "a model that read the brief is missing from the record");
  });

  test("cost and tokens land on the budget without a human typing them", async () => {
    // `stwin cost` was the ONLY writer of BudgetConsumed: the runtime's own
    // spend was a number an operator had to read off a terminal and re-enter.
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");

    const spend = s.log.read().filter((e) => e.type === "BudgetConsumed");
    assert.equal(spend.length, 1, "the launch spent money and the budget never heard about it");
    assert.equal(spend[0].payload.usd, 0.019935);
    assert.deepEqual(spend[0].payload.tokens, { input: 2, output: 4, cachedInput: 7 });

    const st = fold(s.log.read());
    assert.equal(st.spendUsd, 0.019935, "the folded state does not carry the measured spend");
    assert.equal(st.spendTokens.input, 2);
    assert.equal(st.spendTokens.output, 4);
    assert.equal(st.tokensUnmeasured, 0, "a measured launch was folded as unmeasured");
  });

  test("a tool that reports nothing is recorded as unmeasured, never as free", async () => {
    // The other direction, and the one that decides whether the budget stays a
    // gate. A launch with no accounting must not fold as a $0 mission.
    const s = scaffold({ resume: false });
    // Same fixture, same output — but the adapter no longer declares a format,
    // so the runtime does not read what it has not been told how to read.
    const blind = { ...s.adapter, result: undefined };
    const r = await sup(s).runOnce(blind);
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");

    assert.equal(r.costUsd, null, "a cost was invented for a tool that declared no format");
    assert.equal(r.tokens, null);
    assert.equal(s.log.read().filter((e) => e.type === "BudgetConsumed").length, 0,
      "an unmeasured launch wrote a spend record — a $0 report is indistinguishable from a free mission");

    // And the launch is still on the record. "This tool does not report" is a
    // finding; an absent record is indistinguishable from a launch that never
    // happened.
    assert.equal(launchRecords(s).length, 1, "an unmeasured launch left no evidence at all");
  });

  test("a runaway participant exhausts neither memory nor disk", async () => {
    // 12MB of stdout into a 256KB cap. Two properties at once: the store stays
    // bounded, and the tool's accounting — which arrives LAST, after the flood —
    // is still read. A cap that kept only the head would lose the result object,
    // which is the half that carries the money.
    const s = scaffold({ mode: "flood" });
    const r = await sup(s, { transcriptBytes: 256 * 1024 }).runOnce(s.adapter);

    assert.equal(r.reason, "exit", `harness failure: the flood fixture did not exit (${r.reason})`);
    assert.equal(r.code, 0, `harness failure: the flood fixture exited ${r.code}`);

    assert.ok(r.transcript.bytes > 8 * 1024 * 1024,
      `harness failure: the fixture only produced ${r.transcript.bytes} bytes — it is not flooding`);
    assert.equal(r.transcript.truncated, true, "a 12MB flood into a 256KB cap was not truncated");

    const size = statSync(r.transcript.path).size;
    assert.ok(size < 1024 * 1024,
      `the transcript file grew to ${size} bytes under a 256KB cap — a runaway tool can fill the disk`);

    // The accounting survived the flood.
    assert.equal(r.sessionId, "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93",
      "the result object was lost to truncation — the cap threw away the evidence it exists to preserve");
    assert.equal(r.costUsd, 0.019935);
  });

  test("capture does not blind the human — the operator still sees the launch", async () => {
    // The half that makes this a tee rather than a swallow. Replacing
    // `stdio: "inherit"` with capture and stopping there would trade one
    // blindness for another, and the resulting product is WORSE to sit in front
    // of than the one that had no transcript at all.
    //
    // THE DISTINGUISHING OBSERVABLE: bytes arriving on the supervisor's own
    // stdout while a captured launch runs.
    const s = scaffold();
    const seen = [];
    const real = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...rest) => { seen.push(String(chunk)); return real(chunk, ...rest); };
    let r;
    try {
      r = await sup(s, { stdio: "inherit" }).runOnce(s.adapter);
    } finally {
      process.stdout.write = real;
    }
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");

    const shown = seen.join("");
    assert.match(shown, /starting cold/,
      "the model's text never reached the terminal — capture swallowed the operator's view");
    assert.match(shown, /session 3f7c1b52/,
      "the session line was not rendered for the human");
    // And what the human sees is BETTER than a raw JSON stream: the renderer
    // turns events into prose as they arrive.
    assert.doesNotMatch(shown, /"modelUsage"/,
      "the operator was shown the raw result JSON instead of a summary");

    // Both halves, in one run: the bytes are also on disk.
    assert.match(readFileSync(r.transcript.path, "utf8"), /"modelUsage"/,
      "the stored transcript was pre-digested — evidence must be raw");
  });

  test("a supervisor told to be quiet stays quiet", async () => {
    // The inverse of the test above, and the reason it is not vacuous: if the
    // tee were unconditional, the assertion above would pass for a supervisor
    // that could not be silenced — and every test in this suite would print a
    // participant's whole transcript.
    const s = scaffold();
    const seen = [];
    const real = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...rest) => { seen.push(String(chunk)); return real(chunk, ...rest); };
    let r;
    try {
      r = await sup(s, { stdio: "ignore" }).runOnce(s.adapter);
    } finally {
      process.stdout.write = real;
    }
    assert.equal(r.code, 0, "harness failure: the fixture did not finish");
    assert.doesNotMatch(seen.join(""), /starting cold/,
      "a supervisor told to be quiet printed the participant's transcript anyway");
    // …and captured it regardless. Quiet is about the VIEW, never the record.
    assert.match(readFileSync(r.transcript.path, "utf8"), /starting cold/,
      "being quiet also stopped the capture — the record is not the operator's to switch off");
  });

  test("an adapter id cannot write a transcript outside the mission home", () => {
    // `participants.json` lives in the tree the participant edits and chooses
    // this id, which reaches a PATH. Same provenance that made `requires` an
    // injection vector (K0.2).
    const s = scaffold();
    const sv = sup(s);
    for (const id of ["../../escape", "/etc/passwd", "a/b/c", "..", ""]) {
      const p = sv.transcriptPath({ id });
      assert.ok(p.startsWith(transcriptDir(s.repo) + "/"),
        `adapter id ${JSON.stringify(id)} wrote to ${p} — outside the mission home`);
      assert.doesNotMatch(p.slice(transcriptDir(s.repo).length + 1), /[/]/,
        `adapter id ${JSON.stringify(id)} produced a nested path`);
    }
  });
});
