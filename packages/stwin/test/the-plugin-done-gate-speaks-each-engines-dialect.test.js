// THE PLUGIN'S DONE GATE SPEAKS EACH ENGINE'S HOOK DIALECT.
//
// One gate (plugin/hooks/gate-hook.mjs, decide()) serves Claude Code, Codex
// CLI, Gemini CLI, GitHub Copilot CLI and Cursor. plugin/lib/engines.mjs
// translates each engine's hook payload into the Claude-shaped input decide()
// reads, and decide()'s output back into what that engine acts on. Contracts
// as read 2026-12-18 from each engine's own source: openai/codex
// codex-rs/hooks/schema/generated, google-gemini/gemini-cli docs/hooks,
// github/docs content/copilot/reference/hooks-reference.md.
//
// Each case names the production change that would make it fail: a mapping
// dropped from engines.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "./helpers/spawn.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const HOOK = join(PLUGIN, "hooks", "gate-hook.mjs");
const { engineFromArgv, toGateInput, fromGateOutput, agentNames, ENGINES } = await import(join(PLUGIN, "lib", "engines.mjs"));

test("the five engines are named", () => assert.deepEqual([...ENGINES], ["claude", "codex", "gemini", "copilot", "cursor"]));
test("no flag is claude", () => assert.deepEqual(engineFromArgv([]), { engine: "claude", error: null }));
test("a named engine is that engine", () => assert.deepEqual(engineFromArgv(["--engine", "codex"]), { engine: "codex", error: null }));
test("an unknown engine is said, not guessed", () => {
  const r = engineFromArgv(["--engine", "gpt"]);
  assert.equal(r.engine, null);
  assert.match(r.error, /unknown engine "gpt"/);
});
test("--engine with no name is an error", () => assert.equal(engineFromArgv(["--engine"]).engine, null));

test("gemini AfterAgent is a Stop", () => assert.equal(toGateInput("gemini", { hook_event_name: "AfterAgent" }, {}).input.hook_event_name, "Stop"));
test("gemini block is deny", () => {
  const o = fromGateOutput("gemini", { hook_event_name: "AfterAgent" }, { decision: "block", reason: "r", systemMessage: "m" });
  assert.deepEqual(o, { decision: "deny", reason: "r", systemMessage: "m" });
});
test("gemini session context passes through", () => {
  const o = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } };
  assert.deepEqual(fromGateOutput("gemini", { hook_event_name: "SessionStart" }, o), o);
});

test("copilot new is a startup", () => assert.equal(toGateInput("copilot", { hook_event_name: "SessionStart", source: "new" }, {}).input.source, "startup"));
test("a missing source is not a startup", () => assert.equal(toGateInput("copilot", { hook_event_name: "SessionStart" }, {}).input.source, undefined));
test("copilot resume stays resume", () => assert.equal(toGateInput("copilot", { hook_event_name: "SessionStart", source: "resume" }, {}).input.source, "resume"));
test("copilot session context is top-level", () => assert.deepEqual(
  fromGateOutput("copilot", { hook_event_name: "SessionStart" }, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } }),
  { additionalContext: "c" }));
test("copilot block passes through", () => {
  const o = { decision: "block", reason: "r", systemMessage: "m" };
  assert.deepEqual(fromGateOutput("copilot", { hook_event_name: "Stop" }, o), o);
});

test("codex passes through", () => {
  const o = { decision: "block", reason: "r", systemMessage: "m" };
  assert.deepEqual(fromGateOutput("codex", { hook_event_name: "Stop" }, o), o);
  const i = { hook_event_name: "Stop", session_id: "s", stop_hook_active: true, cwd: "/x" };
  assert.deepEqual(toGateInput("codex", i, {}).input, i);
});

test("no output stays no output", () => {
  for (const e of ENGINES) assert.equal(fromGateOutput(e, { hook_event_name: "Stop" }, null), null);
});

test("the input and env are not mutated", () => {
  const raw = { hook_event_name: "AfterAgent" }; const env = { A: "1" };
  toGateInput("gemini", raw, env);
  assert.deepEqual(raw, { hook_event_name: "AfterAgent" });
  assert.deepEqual(env, { A: "1" });
});

test("claude labels are unchanged", () => assert.deepEqual(agentNames({}), { who: "Claude", app: "Claude Code" }));
test("the label follows the engine", () => {
  assert.equal(agentNames(toGateInput("gemini", {}, {}).env).app, "Gemini CLI");
  assert.equal(agentNames(toGateInput("copilot", {}, {}).env).who, "Copilot");
  assert.deepEqual(agentNames(toGateInput("claude", {}, {}).env), { who: "Claude", app: "Claude Code" });
});

test("the hook says an unknown engine verified nothing", () => {
  const r = must(process.execPath, [HOOK, "--engine", "gpt"], { input: JSON.stringify({ hook_event_name: "Stop" }) }, { what: "gate-hook --engine gpt" });
  const out = JSON.parse(r.stdout);
  assert.match(out.systemMessage, /unknown engine "gpt"/);
  assert.match(out.systemMessage, /nothing is verified/);
  assert.equal(out.decision, undefined);
});

// Final-review fixes (2026-12-18).

test("--engine=<name> is that engine", () => assert.deepEqual(engineFromArgv(["--engine=gemini"]), { engine: "gemini", error: null }));
test("a misspelled flag is an error, not claude", () => {
  for (const argv of [["--engnie", "gemini"], ["--Engine", "gemini"], ["--engine", "gemini", "--extra"], ["gemini"]]) {
    const r = engineFromArgv(argv);
    assert.equal(r.engine, null, JSON.stringify(argv));
    assert.ok(r.error, JSON.stringify(argv));
  }
});
test("the hook says a misspelled flag verified nothing", () => {
  const r = must(process.execPath, [HOOK, "--engnie", "gemini"], { input: JSON.stringify({ hook_event_name: "AfterAgent" }) }, { what: "gate-hook --engnie gemini" });
  assert.match(JSON.parse(r.stdout).systemMessage, /nothing is verified/);
});

test("only claude's subagent transcript is read: others are not checked", () => {
  for (const e of ["codex", "copilot", "gemini", "cursor"]) {
    assert.equal(toGateInput(e, { hook_event_name: "SubagentStop", agent_transcript_path: "/t.jsonl" }, {}).input.agent_transcript_path, undefined, e);
  }
  assert.equal(toGateInput("claude", { hook_event_name: "SubagentStop", agent_transcript_path: "/t.jsonl" }, {}).input.agent_transcript_path, "/t.jsonl");
});

test("copilot's block cap stays under Copilot's own 8", () => {
  assert.equal(toGateInput("copilot", {}, { STWIN_GATE_MAX_BLOCKS: "8" }).env.STWIN_GATE_MAX_BLOCKS, "7");
  assert.equal(toGateInput("copilot", {}, { STWIN_GATE_MAX_BLOCKS: "5" }).env.STWIN_GATE_MAX_BLOCKS, "5");
  assert.equal(toGateInput("copilot", {}, {}).env.STWIN_GATE_MAX_BLOCKS, undefined);
  assert.equal(toGateInput("codex", {}, { STWIN_GATE_MAX_BLOCKS: "8" }).env.STWIN_GATE_MAX_BLOCKS, "8");
});

// Cursor (docs.grok.com/build/agents-window/hooks, where cursor.com/docs/agent/hooks
// redirects; read 2026-12-18): camelCase events, conversation_id, workspace_roots,
// loop_count, and {"followup_message"} to continue. Header of
// test/the-plugin-done-gate-gates-cursor.test.js has the whole contract.

test("cursor stop is a Stop", () => assert.equal(toGateInput("cursor", { hook_event_name: "stop" }, {}).input.hook_event_name, "Stop"));
test("cursor sessionStart is a startup: it fires only for a new conversation", () => {
  const i = toGateInput("cursor", { hook_event_name: "sessionStart", session_id: "s" }, {}).input;
  assert.equal(i.hook_event_name, "SessionStart");
  assert.equal(i.source, "startup");
});
test("cursor beforeSubmitPrompt is never a session start", () => {
  const i = toGateInput("cursor", { hook_event_name: "beforeSubmitPrompt", conversation_id: "c" }, {}).input;
  assert.notEqual(i.hook_event_name, "SessionStart");
  assert.equal(i.source, undefined);
});
test("cursor conversation_id is the session", () => {
  assert.equal(toGateInput("cursor", { hook_event_name: "stop", conversation_id: "c" }, {}).input.session_id, "c");
  assert.equal(toGateInput("cursor", { hook_event_name: "sessionStart", session_id: "c" }, {}).input.session_id, "c");
});
test("cursor workspace_roots[0] is the cwd", () => {
  assert.equal(toGateInput("cursor", { hook_event_name: "stop", workspace_roots: ["/w", "/x"] }, {}).input.cwd, "/w");
  assert.equal(toGateInput("cursor", { hook_event_name: "stop" }, { CURSOR_PROJECT_DIR: "/p" }).input.cwd, "/p");
});
test("cursor loop_count > 0 is stop_hook_active; 0 is a fresh stop", () => {
  assert.equal(toGateInput("cursor", { hook_event_name: "stop", loop_count: 2 }, {}).input.stop_hook_active, true);
  assert.equal(toGateInput("cursor", { hook_event_name: "stop", loop_count: 0 }, {}).input.stop_hook_active, false);
});
test("a missing or garbled loop_count never resets the cap", () => {
  for (const lc of [undefined, null, "0", -1, 1.5, NaN]) {
    assert.equal(toGateInput("cursor", { hook_event_name: "stop", loop_count: lc }, {}).input.stop_hook_active, true, String(lc));
  }
});
test("cursor aborted stop is not gated", () => {
  assert.notEqual(toGateInput("cursor", { hook_event_name: "stop", status: "aborted" }, {}).input.hook_event_name, "Stop");
  assert.equal(toGateInput("cursor", { hook_event_name: "stop", status: "error" }, {}).input.hook_event_name, "Stop");
  assert.equal(toGateInput("cursor", { hook_event_name: "stop" }, {}).input.hook_event_name, "Stop");
});
test("cursor block is a followup_message and nothing else", () => {
  assert.deepEqual(fromGateOutput("cursor", { hook_event_name: "Stop" }, { decision: "block", reason: "r", systemMessage: "m" }), { followup_message: "r" });
});
test("cursor allow carries no followup_message", () => {
  const o = fromGateOutput("cursor", { hook_event_name: "Stop" }, { systemMessage: "PASS" });
  assert.equal(o.followup_message, undefined);
  assert.equal(o.decision, undefined);
});
test("cursor session context is additional_context", () => {
  assert.deepEqual(fromGateOutput("cursor", { hook_event_name: "SessionStart" }, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "c" } }), { additional_context: "c" });
});
test("cursor's block cap stays under Cursor's loop_limit of 5", () => {
  assert.equal(toGateInput("cursor", {}, { STWIN_GATE_MAX_BLOCKS: "8" }).env.STWIN_GATE_MAX_BLOCKS, "4");
  assert.equal(toGateInput("cursor", {}, { STWIN_GATE_MAX_BLOCKS: "3" }).env.STWIN_GATE_MAX_BLOCKS, "3");
  assert.equal(toGateInput("cursor", {}, {}).env.STWIN_GATE_MAX_BLOCKS, undefined);
  assert.equal(agentNames(toGateInput("cursor", {}, {}).env).app, "Cursor");
});
