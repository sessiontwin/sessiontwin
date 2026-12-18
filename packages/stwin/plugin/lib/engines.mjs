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
//   cursor   UNVERIFIED: cursor.com could not be read. A block becomes a
//            followup_message; nothing else is mapped.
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

/** `--engine <name>` from argv; no flag is claude, anything unknown is an error, never a guess. */
export function engineFromArgv(argv = []) {
  const i = argv.indexOf("--engine");
  if (i === -1) return { engine: "claude", error: null };
  const name = argv[i + 1];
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
  return { input, env: outEnv };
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
    return out;
  }
  return out;
}
