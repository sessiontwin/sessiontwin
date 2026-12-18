// stwin done gate — one gate, each engine's hook dialect.
//
// decide() in hooks/gate-hook.mjs reads Claude Code's hook payload and answers
// in Claude Code's output. Every other engine's hook is translated here, in and
// out, so the verdict logic is never forked. Contracts as read 2026-12-18 from
// each engine's own source:
//
//   codex    openai/codex codex-rs/hooks/schema/generated: the same field names
//            and the same {"decision":"block","reason"} as Claude Code.
//   gemini   google-gemini/gemini-cli docs/hooks/reference.md: the end of a
//            turn is AfterAgent, and {"decision":"deny","reason"} forces a retry.
//   copilot  github/docs content/copilot/reference/hooks-reference.md, with the
//            PascalCase (VS Code compatible) event names: snake_case fields,
//            SessionStart source "new" for a new session, and SessionStart
//            output is a top-level additionalContext.
//   cursor   cursor.com/docs/agent/hooks, which redirects (308) to
//            docs.grok.com/build/agents-window/hooks: camelCase events
//            (sessionStart, stop), conversation_id, workspace_roots[],
//            loop_count instead of stop_hook_active, status completed |
//            aborted | error; {"followup_message"} continues the agent, up to
//            loop_limit (default 5) times; sessionStart (a new conversation
//            only) answers {"additional_context"}.
//
// Pure functions: the raw payload and the environment are never mutated.

export const ENGINES = Object.freeze(["claude", "codex", "gemini", "copilot", "cursor"]);

const LABELS = {
  claude: { who: "Claude", app: "Claude Code" },
  codex: { who: "Codex", app: "Codex" },
  gemini: { who: "Gemini", app: "Gemini CLI" },
  copilot: { who: "Copilot", app: "Copilot CLI" },
  cursor: { who: "Cursor", app: "Cursor" },
};

/**
 * `--engine <name>` or `--engine=<name>` from argv. No argument at all is
 * claude; anything else (an unknown name, a misspelled flag, a stray token) is
 * an error, never a guess: a hook that fell back to claude under Gemini would
 * read AfterAgent as an ungated event and allow in silence.
 */
export function engineFromArgv(argv = []) {
  if (argv.length === 0) return { engine: "claude", error: null };
  let name = null;
  if (argv.length === 1 && argv[0].startsWith("--engine=")) name = argv[0].slice("--engine=".length);
  else if (argv.length === 2 && argv[0] === "--engine") name = argv[1];
  else return { engine: null, error: `unrecognised arguments ${JSON.stringify(argv)} (expected --engine <${ENGINES.join("|")}>)` };
  if (!name || name.startsWith("--")) return { engine: null, error: "--engine was given no engine name" };
  if (!ENGINES.includes(name)) return { engine: null, error: `unknown engine "${name}" (known: ${ENGINES.join(", ")})` };
  return { engine: name, error: null };
}

/** The names the gate's messages use for the agent and its app. */
export function agentNames(env = {}) {
  return { who: env.STWIN_AGENT || LABELS.claude.who, app: env.STWIN_AGENT_APP || LABELS.claude.app };
}

/** An engine's hook payload as the Claude-shaped input decide() reads, and the env it runs with. */
export function toGateInput(engine, raw = {}, env = {}) {
  const input = { ...raw };
  const label = LABELS[engine] || LABELS.claude;
  const outEnv = { ...env, STWIN_AGENT: label.who, STWIN_AGENT_APP: label.app };
  if (engine === "gemini" && input.hook_event_name === "AfterAgent") input.hook_event_name = "Stop";
  // A new Copilot session is a person starting work. A missing source stays
  // missing: inventing "startup" would let a resume record a base (R7b).
  if (engine === "copilot" && input.hook_event_name === "SessionStart" && input.source === "new") input.source = "startup";
  // The subagent check reads a transcript in Claude Code's format. Another
  // engine's transcript (Codex rollouts) never matches it, which read as "this
  // subagent changed nothing" and skipped with no receipt. Without the path the
  // gate records the stop NOT_CHECKED instead.
  if (engine !== "claude") delete input.agent_transcript_path;
  // Copilot ends a turn itself after 8 blocks in a row; the gate must give up,
  // and write NOT done, before that.
  if (engine === "copilot" && outEnv.STWIN_GATE_MAX_BLOCKS !== undefined && Number(outEnv.STWIN_GATE_MAX_BLOCKS) > 7) outEnv.STWIN_GATE_MAX_BLOCKS = "7";
  if (engine === "cursor") cursorInput(input, raw, outEnv);
  return { input, env: outEnv };
}

const CURSOR_EVENTS = { sessionStart: "SessionStart", stop: "Stop", subagentStop: "SubagentStop" };

function cursorInput(input, raw, env) {
  const event = CURSOR_EVENTS[raw.hook_event_name];
  if (event) input.hook_event_name = event;
  // Cursor fires sessionStart only when a new conversation is created, and
  // sends no source; nothing else is ever mapped to a start (R7b).
  if (event === "SessionStart") input.source = "startup";
  if (raw.conversation_id !== undefined) input.session_id = raw.conversation_id;
  if (input.cwd === undefined) {
    const root = Array.isArray(raw.workspace_roots) && typeof raw.workspace_roots[0] === "string" ? raw.workspace_roots[0] : env.CURSOR_PROJECT_DIR;
    if (root) input.cwd = root;
  }
  if (event === "Stop" || event === "SubagentStop") {
    // Only an explicit loop_count of 0 is a stop the gate did not cause. A
    // missing or garbled count must not reset the block count: that would be
    // an uncapped gate (rule 11). The worst case is giving up early, loudly.
    input.stop_hook_active = raw.loop_count !== 0;
  }
  // The person pressed stop. Claude Code sends no Stop for that; sending the
  // agent back to work against the person's choice is not the gate's call.
  // decide() reports it on stderr as not gated, and writes no verdict.
  if (event === "Stop" && raw.status === "aborted") input.hook_event_name = "Stop aborted by the user in Cursor";
  // Cursor ends the loop itself after loop_limit (5, pinned in
  // engines/cursor/hooks.json) follow-ups; whether it still runs the hook at
  // that point is UNVERIFIED, so the gate gives up on the 5th call at most.
  if (env.STWIN_GATE_MAX_BLOCKS !== undefined && Number(env.STWIN_GATE_MAX_BLOCKS) > 4) env.STWIN_GATE_MAX_BLOCKS = "4";
}

/** decide()'s output in the form the engine acts on. null stays null. */
export function fromGateOutput(engine, input = {}, output) {
  if (output == null) return null;
  const out = { ...output };
  if (engine === "gemini") {
    if (out.decision === "block") out.decision = "deny";
    return out;
  }
  if (engine === "copilot") {
    if (out.hookSpecificOutput) {
      const { hookSpecificOutput, ...rest } = out;
      return { ...rest, additionalContext: hookSpecificOutput.additionalContext };
    }
    return out;
  }
  if (engine === "cursor") {
    if (out.decision === "block") return { followup_message: out.reason };
    if (input.hook_event_name === "SessionStart") {
      const said = [out.hookSpecificOutput?.additionalContext, out.systemMessage].filter(Boolean).join("\n");
      return said ? { additional_context: said } : null;
    }
    // Cursor's stop output has no field that is shown; systemMessage is kept
    // for any version that reads Claude Code's shape (UNVERIFIED).
    const { decision, reason, ...rest } = out;
    return rest;
  }
  return out;
}
