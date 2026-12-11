/**
 * Every `claude -p` morning spawns goes through here.
 *
 * Three callers hand text to the founder's own `claude` in print mode and read
 * the answer back: the objective planner (`objective-plan.js` runPlanner), the
 * session-learnings extractor (`session-learnings.js` runExtractor) and the
 * brief narrator (`brief-narrative.js` runNarrator). The planner's prompt is
 * built from an objective statement that came off the plane, and an idle
 * `morning watch` runs it with `applyMorningServiceEnv` (lib/watch.js) already
 * applied — so before this helper, every idle cycle handed an agent prompted
 * with plane text the stsa_ service token that can enqueue missions, with its
 * default tools, in whatever directory `morning watch` was started from.
 *
 * `-p` alone is print mode, not a sandbox: Claude Code in print mode still has
 * its built-in tools (Bash, Read, Edit, WebFetch, ...), MCP servers and the
 * working directory it was started in. What this helper does instead:
 *
 *   1. ENV — starts from the participant allowlist (`allowedChildEnv`,
 *      lib/stwin.js: audit v2 roadmap item 8 — a denylist passed every secret
 *      nobody had named, the founder's AWS key included), then
 *      deletes every key in stwin's PARTICIPANT_FORBIDDEN_ENV (imported,
 *      the runtime's own list of credentials a participant may not inherit)
 *      and every key in morning's MORNING_ONLY_ENV (lib/stwin.js). That list
 *      is not exported, so it is mirrored below; the test
 *      `the-planner-claude-gets-no-service-token-and-no-tools.test.js` reads
 *      the literal out of lib/stwin.js and fails if a key there is not
 *      stripped here, so the mirror cannot drift silently.
 *   2. FLAGS — `--tools ""` (no built-in tools), `--permission-mode dontAsk`
 *      (a non-bypass mode: nothing not pre-approved runs), `--strict-mcp-config`
 *      with no `--mcp-config` (no MCP servers), `--disable-slash-commands`
 *      (no skills) and `--no-session-persistence` (no transcript under
 *      ~/.claude/projects for a throwaway directory). Flag names read from
 *      `claude --help` of Claude Code 2.1.169 on 2026-10-09. What the CLI does
 *      with them was not observed with a live prompt — UNVERIFIED beyond the
 *      help text. A `claude` too old to know a flag exits non-zero, which every
 *      caller already treats as a skip.
 *   3. CWD — a fresh empty temp directory, removed afterwards, so the call
 *      starts with no repository, no project CLAUDE.md and no project
 *      settings. HOME is kept (their subscription login lives under it), and no
 *      `--bare` or `--setting-sources` is passed, so the user-level
 *      ~/.claude CLAUDE.md, settings and hooks still load; a user-level hook
 *      inherits the env that is left after step 1.
 *
 * Never throws; returns `{ok:true, output}` or `{ok:false, error}`, the shape
 * the three callers already returned.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PARTICIPANT_FORBIDDEN_ENV } from "stwin/participant-isolate";
import { which } from "./which.js";
import { allowedChildEnv } from "./stwin.js";

/** Mirror of MORNING_ONLY_ENV in lib/stwin.js — pinned by the test named above. */
const MORNING_ONLY_ENV_MIRROR = Object.freeze(["SESSIONTWIN_SERVICE_TOKEN", "SESSIONTWIN_WORKER_TOKEN"]);

/** Keys removed from every `claude -p` child env. */
export const CLAUDE_PRINT_FORBIDDEN_ENV = Object.freeze([
  ...new Set([...PARTICIPANT_FORBIDDEN_ENV, ...MORNING_ONLY_ENV_MIRROR]),
]);

/** argv after the binary. The prompt goes on stdin, never in argv. */
export const CLAUDE_PRINT_ARGS = Object.freeze([
  "-p",
  "--tools", "",
  "--permission-mode", "dontAsk",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-session-persistence",
]);

/** The allowlisted part of `env`, without the forbidden keys. Never mutates the caller's env. */
export function claudePrintEnv(env = process.env) {
  const out = allowedChildEnv(env);
  for (const key of CLAUDE_PRINT_FORBIDDEN_ENV) delete out[key];
  return out;
}

/**
 * @param {string} prompt
 * @param {{env?: NodeJS.ProcessEnv, timeoutMs?: number, what?: string}} opts
 *   `what` names the caller in the missing-binary message ("planning", ...).
 */
export function runClaudePrint(prompt, { env = process.env, timeoutMs = 90_000, what = "the call" } = {}) {
  const bin = which("claude", env);
  if (!bin) return { ok: false, error: `claude is not on PATH — ${what} skipped` };

  let cwd;
  try {
    cwd = mkdtempSync(join(tmpdir(), "morning-claude-print-"));
  } catch (err) {
    return { ok: false, error: `no empty directory to run claude in: ${err?.message || err}` };
  }
  try {
    const r = spawnSync(bin, [...CLAUDE_PRINT_ARGS], {
      input: prompt,
      encoding: "utf8",
      timeout: timeoutMs,
      env: claudePrintEnv(env),
      cwd,
    });
    if (r.error) return { ok: false, error: String(r.error.message || r.error) };
    if (r.status !== 0) {
      return { ok: false, error: (r.stderr || "").trim().slice(0, 300) || `claude exited ${r.status}` };
    }
    return { ok: true, output: r.stdout || "" };
  } finally {
    try {
      rmSync(cwd, { recursive: true, force: true });
    } catch {
      // a leftover empty temp directory is not worth failing the caller over
    }
  }
}
