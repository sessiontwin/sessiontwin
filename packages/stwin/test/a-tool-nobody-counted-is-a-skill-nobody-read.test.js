/**
 * A TOOL NOBODY COUNTED IS A SKILL NOBODY CAN SAY WAS READ.
 *
 * THE GAP. The control plane's `skill_carries` records that a skill was GRANTED
 * into a claim and that the worker reported it MATERIALIZED to disk. Its own
 * table comment says there is no column for whether the model FIRED it,
 * "because nothing in this architecture can observe that decision". That was
 * true of the database and of the Edge. It was never quite true HERE:
 * `--output-format stream-json` prints every `tool_use` block the model emits,
 * with the tool's name, and `renderStreamEvent` has been showing them to the
 * operator all along. Nobody counted them, so 24 KB of skills went out with
 * every claim and no row anywhere said whether one was ever opened.
 *
 * WHAT THIS PROVES: the tally counts invocations from the participant's own
 * stream, names the skill when the model names it, survives a stream half of
 * which is unparseable without pretending otherwise, is bounded in both
 * directions, and reaches the ledger.
 *
 * WHAT IT DOES NOT PROVE: that a skill changed the work. "Invoked" and
 * "followed" are different facts and only the first is observable, which is
 * why nothing here is called "used".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { toolUsesFrom, MAX_TOOL_NAMES, TAIL_BYTES } from "../src/observe.js";
import { must } from "./helpers/spawn.js";
import { Supervisor } from "../src/supervise.js";
import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { ParticipantRegistry } from "../src/participant.js";
import { transition } from "../src/lifecycle.js";
import { declareBudget } from "../src/budget.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ev = (blocks) => JSON.stringify({ type: "assistant", message: { content: blocks } });
const use = (name, input = {}) => ({ type: "tool_use", name, input });

describe("counting what the participant did", () => {
  it("counts each tool by name, most-used first", () => {
    const t = [
      ev([use("Read", { file: "a" })]),
      ev([use("Bash", { command: "npm test" })]),
      ev([use("Bash", { command: "npm test" })]),
    ].join("\n");
    const out = toolUsesFrom(t);
    assert.deepEqual(out.uses, [{ name: "Bash", count: 2 }, { name: "Read", count: 1 }]);
    assert.equal(out.total, 3);
  });

  it("names the skill the model opened, and counts the Skill tool too", () => {
    const t = [
      ev([use("Skill", { skill: "never-loosen-the-check" }), { type: "text", text: "reading" }]),
      ev([use("Skill", { skill: "never-loosen-the-check" })]),
      ev([use("Skill", { skill: "honest-display" })]),
    ].join("\n");
    const out = toolUsesFrom(t);
    assert.deepEqual(out.skills, [
      { name: "never-loosen-the-check", count: 2 },
      { name: "honest-display", count: 1 },
    ]);
    assert.deepEqual(out.uses, [{ name: "Skill", count: 3 }]);
  });

  it("a Skill invocation whose skill cannot be named still counts as one", () => {
    /* The shape belongs to a vendor and may change. Losing the NAME must not
     * lose the FACT, and inventing a name would be worse than either. */
    const out = toolUsesFrom(ev([use("Skill", { unexpected: "shape" })]));
    assert.deepEqual(out.uses, [{ name: "Skill", count: 1 }]);
    assert.deepEqual(out.skills, []);
  });

  it("an unparseable line is counted as unparseable, not skipped in silence", () => {
    const out = toolUsesFrom(["{oops", "not json", "", ev([use("Read")])].join("\n"));
    assert.equal(out.unparsed, 1, "a line that began as JSON and did not parse was dropped without saying so");
    assert.equal(out.total, 1);
  });

  it("CONTROL — an empty stream is empty, not an error and not a guess", () => {
    const out = toolUsesFrom("");
    assert.deepEqual(out, { uses: [], dropped: 0, total: 0, skills: [], unparsed: 0 });
  });

  it("a participant that invents a name per call cannot grow the row without bound", () => {
    const many = Array.from({ length: MAX_TOOL_NAMES + 25 }, (_, i) => ev([use(`Tool${String(i).padStart(3, "0")}`)]));
    const out = toolUsesFrom(many.join("\n"));
    assert.equal(out.uses.length, MAX_TOOL_NAMES);
    assert.equal(out.dropped, 25, "the tally kept a short list and did not say how many it left out");
    assert.equal(out.total, MAX_TOOL_NAMES + 25, "the TOTAL must still be the truth, whatever the list shows");
  });

  it("only assistant events count — a tool_result echo is not a second invocation", () => {
    const echo = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } });
    const out = toolUsesFrom([ev([use("Read")]), echo, echo].join("\n"));
    assert.equal(out.total, 1);
  });
});

describe("the tally reaches the ledger", () => {
  const supervise = readFileSync(join(ROOT, "src/supervise.js"), "utf8");

  it("the launch result carries it, and the ledger event writes it", () => {
    assert.match(supervise, /toolUsesFrom\(tail\)/, "nothing counts the tools of a launch");
    assert.match(supervise, /toolUses,/, "the launch result does not carry the tally");
    assert.match(supervise, /toolUses: r\.toolUses \?\? null,/, "the ledger event does not write the tally");
  });

  it("a format that cannot say is null, never zero", () => {
    assert.match(supervise, /adapter\.result === "claude-json"\s*\n?\s*\?/,
      "the tally is computed for a participant whose output cannot contain tool_use blocks — zero would read as 'used no tools'");
  });

  it("a truncated stream says which window it counted", () => {
    // This pin used to be `transcript?.truncated ? "tail" : "launch"`, and that
    // expression was the defect: a launch between the ring and the cap is not
    // truncated, and its tally still covers only the ring. The window is read
    // off the ring, and anything but a ring that says it is whole is "tail".
    assert.match(supervise, /window: transcript\?\.tailWhole === true \? "launch" : "tail"/,
      "a tally over the stored tail would read as a tally over the launch");
  });
});

/* THE WINDOW, RUN — not read.
 *
 * `toolUsesFrom(tail)` counts the sink's RING, the last TAIL_BYTES (512 KB) of
 * the launch. The window used to be decided by `transcript.truncated`, which is
 * about the FILE: under the 4 MB cap nothing is truncated, so a 700 KB launch
 * was labelled `window: "launch"` while its tally had silently lost every tool
 * use in its first ~190 KB.
 *
 * The distinguishing observable: on a launch larger than the ring and smaller
 * than the cap, `toolUses.window` is "tail" and `total` is below the number of
 * tool uses emitted (broken: "launch" over the same partial total). The small
 * arm pins the other side: a launch the ring holds whole says "launch" and
 * counts every one. */
describe("the window is the ring's, measured through a real launch", () => {
  async function launchEmitting(lines) {
    const repo = mkdtempSync(join(tmpdir(), "stwin-window-"));
    const home = mkdtempSync(join(tmpdir(), "stwin-window-home-"));
    let sup;
    try {
      for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
        must("git", a, { cwd: repo, stdio: "ignore" });
      writeFileSync(join(repo, "seed.txt"), "seed\n");
      must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
      must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      const log = new Log(join(repo, ".stwin"), { home });
      log.append("MissionCreated", {
        id: "mi_WINDOW", goal: "g",
        contract: { outcomes: [{ id: "a", run: "true" }], invariants: [], maxRepairs: 1 },
        policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
        budget: declareBudget({ usd: 5, wallClock: "1h" }),
      });
      const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
      transition(log, "DRAFT", "PLANNED", ctx());
      log.append("LeaseAcquired", { participant: "emitter", fencingToken: 1 });
      log.append("ComprehensionGatePassed", { participant: "emitter" });
      transition(log, "PLANNED", "EXECUTING", ctx());

      // Each line is one assistant event carrying one tool_use, padded to ~1 KB.
      const script = `const pad = "x".repeat(1000);
        for (let i = 0; i < ${lines}; i++)
          process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { pad } }] } }) + "\\n");`;
      const registry = new ParticipantRegistry([{
        id: "emitter", command: "node", args: ["-e", script], brief: "env", env: { HOME: home }, result: "claude-json",
      }]);
      sup = new Supervisor({ log, repo, registry, failover: ["emitter"], pollMs: 25, stallMs: 600_000, stdio: "ignore" });
      sup.fencingToken = 1;
      const r = await sup.runOnce(registry.get("emitter"));
      assert.equal(r.reason, "exit", `harness failure — the launch ended by ${r.reason}, not by its own exit`);
      assert.equal(r.code, 0, "harness failure — the emitter did not exit cleanly");
      assert.ok(r.transcript && r.transcript.bytes > 0, "harness failure — the launch produced no output");
      return r;
    } finally {
      try { if (sup?.child?.pid) process.kill(sup.child.pid, "SIGKILL"); } catch { /* already gone */ }
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  }

  it("a launch larger than the ring and under the cap is labelled tail, not launch", async () => {
    const r = await launchEmitting(700);
    assert.ok(r.transcript.bytes > TAIL_BYTES, `harness: ${r.transcript.bytes} bytes did not outrun the ${TAIL_BYTES}-byte ring`);
    assert.equal(r.transcript.truncated, false, "harness: the launch must be under the transcript cap");
    assert.ok(r.toolUses.total < 700, `harness: the ring held all ${r.toolUses.total} tool uses`);
    assert.equal(r.toolUses.window, "tail",
      `a tally of ${r.toolUses.total} of 700 tool uses was labelled as the whole launch`);
  });

  it("a launch the ring holds whole is labelled launch, and counts every tool use", async () => {
    const r = await launchEmitting(5);
    assert.equal(r.toolUses.total, 5);
    assert.equal(r.toolUses.window, "launch");
  });
});
