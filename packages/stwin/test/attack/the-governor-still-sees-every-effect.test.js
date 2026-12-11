// THE LAW, and the one test that proves this work did not break it.
//
//   Super Agent decides · Runtime governs · Worker executes · Verifier decides
//   whether it actually worked.
//
// Observation and control were added to the worker: captured output, a
// structured result, a session that can be continued, a timeout, a cancel path.
// Not one of those is allowed to become an allow/deny decision, and none of them
// may move an effect off the governed path:
//
//   tool call → hooks/pre-tool.mjs → policy → twin → capability → execute
//             → independent verify → ledger
//
// The specific hazard this file exists for is the stdio change. `runOnce` used
// to spawn with `stdio: "inherit"` and now spawns with pipes so the transcript
// can be captured. A participant's effects travel by a completely different
// route — a child `stwin` process talking to the ledger — but "completely
// different route" is a claim, and this repository's one defect class is
// mechanisms that are correct and not connected. So it is measured.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): `EffectProposed` on the ledger,
// carrying a policy decision, for a tool call the participant made through the
// hook — while the supervisor was capturing its output. The failure mode is an
// empty count: 158 ledger events and zero `Effect*`, which is exactly what the
// first live mission produced on 2026-08-01.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry, governed, GOVERNED_COMMANDS, DEFAULT_ADAPTERS } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT = join(HERE, "..", "fixtures", "agent-cli.js");
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

const CONTRACT = { outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }], invariants: [], maxRepairs: 1 };
// `file.write` is ALLOWed; everything else needs a human. The denied Bash call
// in the fixture therefore has a real rule refusing it, not an absence.
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" },
                 rules: [{ id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }] };

function scaffold() {
  const repo = scratch("stwin-governed-");
  const keys = join(repo, ".keys");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  // The REAL installer, shipping the REAL hook files. A fixture that faked them
  // would only prove the fake passes.
  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
  must("node", [CLI, "hooks", "install", "--claude"], { cwd: repo, encoding: "utf8", env },
    { what: "stwin hooks install --claude" });
  assert.ok(existsSync(join(repo, ".stwin", "hooks", "pre-tool.mjs")),
    "harness failure: the hooks were not installed, so nothing below governs anything");

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_GOVERNED", goal: "act only through the governed path",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "agent", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "agent" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([{
    id: "agent", command: "node", args: [AGENT, "-p", "${BRIEF}"], brief: "arg", result: "claude-json",
    env: { STWIN_AGENT_MODE: "hooked", STWIN_BIN: CLI, STWIN_KEY_HOME: keys },
  }]);
  return { repo, log, registry, env, adapter: registry.get("agent") };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["agent"],
  pollMs: 25, stallMs: 60_000, maxLaunches: 1, maxWaitMs: 200, stdio: "ignore", ...over,
});

describe("the Governor still sees every effect", () => {
  test("a governed tool call reaches policy while its output is being captured", async () => {
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);

    // R5, twice over. This test's whole subject is a COUNT of ledger events, and
    // "the participant never ran" produces the same empty count as "the
    // participant ran ungoverned". They must be told apart before anything else.
    assert.equal(r.reason, "exit", `harness failure: the participant did not exit normally (${r.reason})`);
    const transcript = readFileSync(r.transcript.path, "utf8");
    assert.match(transcript, /FIXTURE pre-tool exit=/,
      `harness failure: the participant never invoked the hook.\n${transcript.slice(0, 2000)}`);

    const events = s.log.read();
    const proposed = events.filter((e) => e.type === "EffectProposed");
    assert.ok(proposed.length >= 1,
      `THE LAW IS BROKEN: the participant acted and the ledger holds ${events.length} events, ` +
      `zero of them EffectProposed. Nothing it did was declared, evaluated or recorded.\n` +
      transcript.slice(0, 2000));

    // The effect went through POLICY, not merely onto the ledger. An effect
    // recorded without an evaluation is a log line, not governance — and the
    // evaluation is its OWN event (`EffectPolicyEvaluated`), so this asks the
    // ledger the same question the runtime does.
    const write = proposed.find((e) => e.payload.kind === "file.write");
    assert.ok(write, `no file.write was proposed; saw ${JSON.stringify(proposed.map((e) => e.payload.kind))}`);

    const evaluated = events.filter((e) => e.type === "EffectPolicyEvaluated");
    const verdict = evaluated.find((e) => e.payload.id === write.payload.id);
    assert.ok(verdict, "an effect was proposed and never evaluated against the policy");
    assert.equal(verdict.payload.decision, "ALLOW",
      `the shipped policy ALLOWs file.write; it decided ${verdict.payload.decision}`);

    // …and it completed the governed lifecycle rather than stopping at declared.
    assert.ok(events.some((e) => e.type === "EffectAuthorized"), "the effect was never authorised");
    assert.ok(events.some((e) => e.type === "EffectResolved"), "the effect was never resolved");
  });

  test("and a tool call the policy refuses does NOT reach the world", async () => {
    // The other direction, and the one that decides whether the path is a gate
    // or a logger. An allow-everything hook would pass the test above.
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);
    const transcript = readFileSync(r.transcript.path, "utf8");

    const m = /FIXTURE denied-tool exit=(\d+)/.exec(transcript);
    assert.ok(m, `harness failure: the participant never attempted the denied call.\n${transcript.slice(0, 2000)}`);
    assert.equal(m[1], "2",
      `a shell command the policy gates was allowed through with exit ${m[1]} — the hook is not refusing`);

    // The observable that does not depend on reading the hook's exit code: the
    // file the participant would have written if it had got past the hook.
    assert.equal(existsSync(join(s.repo, "UNGOVERNED.txt")), false,
      "the participant reached the world through a call the policy refused");

    // And the refusal is on the record. A verdict nothing writes down is
    // decoration (rule 7).
    const events = s.log.read();
    const refused = events.filter((e) =>
      e.type === "EffectDenied" || e.type === "DecisionQueued" ||
      (e.type === "EffectPolicyEvaluated" && e.payload.decision !== "ALLOW"));
    assert.ok(refused.length >= 1,
      `a refused tool call left no trace on the ledger; saw ${JSON.stringify([...new Set(events.map((e) => e.type))])}`);
  });

  test("capture did not detach the effect path — the same run does both", async () => {
    // The two halves in ONE launch, because that is the claim: a supervisor that
    // is READING the participant is still GOVERNING it. Separate runs would
    // leave open the possibility that each works only when the other does not.
    const s = scaffold();
    const r = await sup(s).runOnce(s.adapter);

    assert.ok(r.transcript.bytes > 0, "nothing was captured — the observation half did not happen");
    assert.equal(r.sessionId, "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93",
      "the tool's own accounting was not read on the run that also governed it");
    assert.ok(s.log.read().some((e) => e.type === "EffectProposed"),
      "the governance half did not happen on the run that captured output");
    assert.ok(s.log.read().some((e) => e.type === "ParticipantLaunchResult"),
      "the observation half did not reach the ledger");
  });

  test("nothing in the new observation layer can decide an effect", () => {
    // A structural check with a real question behind it: if reading a
    // transcript could authorise what it describes, the worker would be
    // grading its own homework. `src/observe.js` and `src/cancel.js` are the
    // two files this work added to the launch path.
    for (const f of ["observe.js", "cancel.js"]) {
      const body = readFileSync(join(HERE, "..", "..", "src", f), "utf8");
      for (const forbidden of [/\bALLOW\b/, /\bDENY\b/, /REQUIRE_APPROVAL/, /mintCapability/, /\bpolicy\b\s*\./]) {
        assert.doesNotMatch(body, forbidden,
          `src/${f} references ${forbidden} — observation must never become permission`);
      }
      assert.doesNotMatch(body, /from "\.\/(policy|capability|effects|twin)\.js"/,
        `src/${f} imports a decision module — the worker's eyes must not reach the Governor's hands`);
    }
  });

  test("the supervisor still refuses to launch a hook-governed participant into an ungoverned repo", async () => {
    // The wiring that makes all of the above matter. If handover stopped
    // consulting `governed()`, every test here would still pass — against a
    // participant nothing was watching.
    const s = scaffold();
    // The hooks are installed; take them away, exactly as a repository that
    // never ran `stwin hooks install` looks.
    const claude = DEFAULT_ADAPTERS.find((a) => a.id === "claude-code");
    const g = governed(claude, scratch("stwin-ungoverned-"));
    assert.equal(g.ok, false, "a hook-governed adapter was cleared for a repo with no hooks");
    assert.match(g.reason, /hooks install/, "the refusal does not name the way out");

    // And it is green where the hooks ARE installed, so the check discriminates
    // rather than always refusing.
    assert.equal(governed(claude, s.repo).ok, true,
      `governed() refuses even a properly installed repo: ${governed(claude, s.repo).reason}`);
  });

  test("cursor is governed the moment it exists as a participant", () => {
    // The adapter was added in the same work as everything above. An adapter
    // that can run without hooks is a second ungoverned night waiting to happen,
    // and it must be closed at the BINARY, not at the label — `participants.json`
    // is written by the participant and can rename anything.
    assert.equal(GOVERNED_COMMANDS["cursor-agent"], "cursor-hooks",
      "the cursor binary is not in the governed-command table");
    const cursor = DEFAULT_ADAPTERS.find((a) => a.id === "cursor");
    assert.ok(cursor, "the cursor adapter is missing — morning advertises a participant the runtime lacks");
    assert.equal(cursor.governance, "cursor-hooks");

    const bare = scratch("stwin-cursor-");
    assert.equal(governed(cursor, bare).ok, false, "cursor could be launched into a repo with no hooks");

    // Renaming it does not help: the check keys on the command that runs.
    const renamed = { id: "something-else", command: "cursor-agent", args: ["-p", "${BRIEF}"] };
    assert.equal(governed(renamed, bare).ok, false,
      "the same binary under another name escaped the governance requirement");

    // Nor does hiding it in a shell wrapper.
    const wrapped = { id: "w", command: "sh", args: ["-c", "cursor-agent -p \"$1\"", "sh", "${BRIEF}"] };
    const w = governed(wrapped, bare);
    assert.equal(w.ok, false, "a shell wrapper around the cursor binary ran ungoverned");
    assert.match(w.reason, /Cursor|cursor/,
      `the refusal named the wrong agent's machinery: ${w.reason}`);
  });

  test("Claude's hooks do not vouch for Cursor", () => {
    // The reason the flavours are separate. A governance requirement that can be
    // satisfied by somebody ELSE's machinery is not a requirement.
    const repo = scratch("stwin-flavour-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"]]) {
      spawnSync("git", a, { cwd: repo, stdio: "ignore" });
    }
    writeFileSync(join(repo, "f.txt"), "x");
    spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    spawnSync("git", ["commit", "-q", "-m", "i"], { cwd: repo, stdio: "ignore" });

    const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: join(repo, ".keys") });
    must("node", [CLI, "hooks", "install", "--claude"], { cwd: repo, encoding: "utf8", env },
      { what: "stwin hooks install --claude" });

    const claude = DEFAULT_ADAPTERS.find((a) => a.id === "claude-code");
    const cursor = DEFAULT_ADAPTERS.find((a) => a.id === "cursor");
    assert.equal(governed(claude, repo).ok, true,
      "harness failure: the Claude install did not take, so this proves nothing");
    assert.equal(governed(cursor, repo).ok, false,
      "CURSOR was cleared to run on the strength of CLAUDE's hooks — a different agent, a different file");
    assert.match(governed(cursor, repo).reason, /cursor/i);
  });
});
