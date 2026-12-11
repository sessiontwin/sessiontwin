// "It did nothing" is a symptom. The runtime had the cause and did not read it.
//
// MEASURED 2026-08-19, on this runtime. Ported 2026-10-01 from the archived
// rescue branch (4ad27aa), where only the unit half below existed. A governed `claude-code` launch
// came back `moved:false, inert:true`, the supervisor correctly refused the
// completion and swapped participants, and the report said the agent had done
// nothing. That is true and it is not actionable.
//
// The reason was already on disk. `.stwin/transcripts/002-claude-code.log`
// contained, over and over:
//
//     Error: EACCES: permission denied, open '/private/tmp/gov/src/add.js'
//
// Every write the agent attempted was refused by the operating system. It was
// not idle, it was blocked — and those want opposite responses from a founder:
// one is "swap the model", the other is "fix the path". Finding it took me
// forty minutes of reading a transcript the runtime had captured itself.
//
// This runtime's own rule is that a refusal which does not name the way out is a
// dead end. An abandon that says "it did nothing", when the file beside it says
// why, is the same defect with a different subject.
//
// Deliberately narrow: report the DOMINANT repeated error, not every error. One
// failure is an agent having a bad turn; the same failure nine times is the
// mission's actual blocker, and that is the only thing worth putting in front of
// somebody at 3am.

// RULE 6, ADDED ON THE PORT. The rescue branch tested `dominantToolError()`
// alone. The defect does not live in that function — it lives in the abandon
// sentence the supervisor writes to the ledger, and a unit test over the reader
// would stay green with the reader never called. So the last describe block
// drives a real Supervisor with a participant whose every attempt is refused,
// and reads the abandon reason off the ledger.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import { must } from "../helpers/spawn.js";
import { dominantToolError } from "../../src/transcript-diagnosis.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const write = (lines) => {
  const p = join(scratch("stwin-diag-"), "t.log");
  writeFileSync(p, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  return p;
};

const errLine = (msg) => ({
  type: "user",
  message: { content: [{ type: "tool_result", content: msg, is_error: true }] },
  tool_use_result: msg,
});

describe("an inert launch says why", () => {
  test("THE MEASURED FAILURE: the repeated write refusal is surfaced", () => {
    const p = write([
      errLine("Error: EACCES: permission denied, open '/private/tmp/gov/src/add.js'"),
      errLine("Error: EACCES: permission denied, open '/private/tmp/gov/src/add.js'"),
      errLine("Error: EACCES: permission denied, open '/private/tmp/gov/src/other.js'"),
    ]);
    const d = dominantToolError(p);
    assert.ok(d, "the cause was on disk and the runtime did not read it");
    assert.match(d.message, /EACCES/);
    assert.equal(d.count, 3, "paths differ; the failure is the same one three times");
  });

  test("one bad turn is not a blocker and is not reported", () => {
    const p = write([errLine("Error: file not found"), { type: "system", subtype: "x" }]);
    assert.equal(dominantToolError(p), null,
      "a single error is an agent having a bad turn, not the mission's blocker");
  });

  test("a transcript with no errors reports nothing", () => {
    const p = write([{ type: "assistant", message: { content: [{ type: "text", text: "done" }] } }]);
    assert.equal(dominantToolError(p), null);
  });

  test("a missing or unreadable transcript is not an error", () => {
    // This runs on the abandon path, where a throw would replace an accurate
    // reason with a stack trace.
    assert.equal(dominantToolError("/nonexistent/nope.log"), null);
  });

  test("malformed lines are skipped, not fatal", () => {
    const p = write(["{not json", errLine("Error: EACCES: denied"), "", errLine("Error: EACCES: denied")]);
    const d = dominantToolError(p);
    assert.ok(d);
    assert.equal(d.count, 2);
  });

  test("the dominant error wins over a noisier tail", () => {
    const p = write([
      errLine("Error: EACCES: permission denied, open '/a.js'"),
      errLine("Error: EACCES: permission denied, open '/b.js'"),
      errLine("Error: EACCES: permission denied, open '/c.js'"),
      errLine("Error: ENOENT: no such file"),
      errLine("Error: ENOENT: no such file"),
    ]);
    assert.match(dominantToolError(p).message, /EACCES/);
  });
});


// ── the layer the defect lives at ──────────────────────────────────────────

const CONTRACT = { outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }], invariants: [], maxRepairs: 8 };
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
  { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
]};

/** A real repo in EXECUTING, supervised by a participant script we choose. */
function scaffold(body) {
  const repo = scratch("stwin-inert-why-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  const script = join(repo, "participant.mjs");
  writeFileSync(script, body);
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", { id: "mi_WHY", goal: "make work.txt say done", contract: CONTRACT, policy: POLICY,
                                 budget: declareBudget({ usd: 50, wallClock: "1h" }) });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());
  const registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [script], brief: "env", env: { STWIN_KEY_HOME: join(repo, ".keys") } },
  ]);
  return { repo, log, registry };
}

const sup = (s) => new Supervisor({ log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
  pollMs: 25, stallMs: 4000, maxLaunches: 12, maxWaitMs: 400, stdio: "ignore" });

// The measured participant, reduced: every tool call refused by the OS, exit 0,
// nothing declared, nothing committed. It writes its transcript to stdout, which
// is what the supervisor captures.
const BLOCKED = `
const line = (p) => JSON.stringify({ type: "user", tool_use_result: "Error: EACCES: permission denied, open '" + p + "'",
  message: { content: [{ type: "tool_result", is_error: true, content: "Error: EACCES: permission denied, open '" + p + "'" }] } });
for (const p of ["/private/tmp/gov/src/add.js", "/private/tmp/gov/src/add.js", "/private/tmp/gov/src/sub.js"]) console.log(line(p));
process.exit(0);
`;

const abandonReason = (s) => s.log.read()
  .filter((e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon")
  .map((e) => e.payload.reason);

describe("the abandon sentence carries the cause the transcript already held", () => {
  test("THE MEASURED FAILURE: a blocked participant is not reported as merely idle", async () => {
    const s = scaffold(BLOCKED);
    const out = await sup(s).run();
    assert.equal(out.phase, "ABANDONED", `harness failure — expected the inert abandon, got ${out.phase}`);
    assert.match(out.reason, /without declaring an effect/, "harness failure — not the inert abandon path");
    assert.match(out.reason, /EACCES/,
      `the reason says the agent did nothing; the transcript said every write was refused — got: ${out.reason}`);
    const ledger = abandonReason(s);
    assert.equal(ledger.length, 1);
    assert.match(ledger[0], /EACCES/, "the ledger is what the morning reads, and it did not carry the cause");
  });

  test("an idle participant with a clean transcript keeps the plain reason", async () => {
    const s = scaffold("console.log(JSON.stringify({ type: 'assistant', message: { content: [] } })); process.exit(0);\n");
    const out = await sup(s).run();
    assert.equal(out.phase, "ABANDONED");
    assert.doesNotMatch(out.reason, /every attempt failed/,
      "a diagnosis was invented for a transcript that carried no repeated error");
  });
});
