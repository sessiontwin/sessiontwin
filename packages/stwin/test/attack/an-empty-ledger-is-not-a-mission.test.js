// B1 — a zero-byte ledger locked every agent session in a repository.
//
// This is not a constructed hazard. It happened, on the author's machine, to the
// agent doing this repository's own maintenance, and it stopped the work:
//
//     PreToolUse:Bash hook error: [".stwin/hooks/pre-tool.mjs"]
//     stwin: ✗ blocked — mission is DRAFT, not EXECUTING
//       no effect is authorised outside EXECUTING
//
// Every Bash, Write and Edit call was refused. The cause, measured afterwards:
// `.stwin/events.jsonl` existed and was **empty**. `openLog()` tests only
// whether the FILE exists, so an empty one is opened, `fold([])` returns the
// initial phase, and the repository reports a mission that was never created —
// `stwin status` printed `◆ null   DRAFT` and exited **0**. The hook passes
// through when `status` fails and blocks when it succeeds, so a phantom mission
// is worse than a broken one: the runtime is confident, and wrong.
//
// It costs one interrupted write to produce. `stwin start` creates the directory
// and the Log before it appends `MissionCreated`; a crash, a `> events.jsonl`,
// or an editor touching the file lands exactly here.
//
// `14-a` (a refused `stwin start` leaves MissionCreated behind) is the same
// family and is still open. This one is cheaper to reach and was reached.
//
// THE DISTINGUISHING OBSERVABLE, and the reason this is fixable at all:
// a mission that exists has a `MissionCreated` event and therefore an id. The
// phantom has `id === null`. Nothing read that.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { startedMission } from "../helpers/mission.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const PRE_TOOL = join(HERE, "..", "..", "hooks", "pre-tool.mjs");

/** Run the real hook script the way Claude Code runs it: JSON on stdin. */
function runHook(repo, env, toolName, toolInput) {
  return spawnSync("node", [PRE_TOOL], {
    cwd: repo,
    encoding: "utf8",
    // CLAUDE_PROJECT_DIR: the vendor sets it for every hook (the session anchor
    // since HOOKS3, 2026-10-31); this plugin-layout copy fails closed without it.
    env: { ...env, STWIN_BIN: CLI, STWIN_REPO: repo, CLAUDE_PROJECT_DIR: repo },
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      cwd: repo,
      tool_name: toolName,
      tool_input: toolInput,
    }),
  });
}

const ledger = (repo) => join(repo, ".stwin", "events.jsonl");

describe("an empty ledger is not a mission — the CLI", () => {
  // THREE-CASE OBSERVABLE — the value is `stwin status`'s exit code:
  //   healthy      a real mission          -> 0
  //   empty        no MissionCreated       -> 1, naming `stwin start`
  //   unreadable   a broken chain          -> 8, naming `stwin log`
  // Before this fix, healthy and empty were both 0 and nothing could tell them
  // apart — which is precisely why the hook could not either.

  test("healthy: a real mission reports itself and exits 0", () => {
    const m = startedMission({ prefix: "stwin-b1-ok-" });
    try {
      const r = m.cli("status");
      assert.equal(r.status, 0, `a started mission must report: ${r.stderr}`);
      assert.match(r.stdout, /mi_/, "a real mission has an id");
    } finally { m.cleanup(); }
  });

  test("empty: a zero-byte ledger is no mission, and says how to get out", () => {
    const m = startedMission({ prefix: "stwin-b1-empty-" });
    try {
      writeFileSync(ledger(m.repo), "");                    // the observed state
      assert.equal(readFileSync(ledger(m.repo), "utf8").length, 0,
        "harness failure — the ledger is not empty, so this proves nothing");

      const r = m.cli("status");
      assert.equal(r.status, 1,
        "an empty ledger must be 'no mission', not a phantom DRAFT one");
      assert.doesNotMatch(r.stdout + r.stderr, /DRAFT/,
        "a mission that was never created must not be reported as a mission");
      assert.match(r.stderr, /stwin start/,
        "the refusal must name the command that resolves it");
    } finally { m.cleanup(); }
  });

  test("unreadable: a truncated ledger is a declared integrity failure, not a refusal", () => {
    const m = startedMission({ prefix: "stwin-b1-trunc-" });
    try {
      writeFileSync(ledger(m.repo), '{"seq":1,"ts":"2026');
      const r = m.cli("status");
      assert.equal(r.status, 8, "a damaged chain has its own exit code and keeps it");
      assert.match(r.stderr, /stwin log/, "and it names the command that reads the damage");
    } finally { m.cleanup(); }
  });

  test("an empty ledger cannot authorise an effect either — and says so usefully", () => {
    const m = startedMission({ prefix: "stwin-b1-eff-" });
    try {
      writeFileSync(ledger(m.repo), "");
      const r = m.cli("effect", "propose",
        JSON.stringify({ kind: "file.write", target: { path: "a.txt" }, idempotencyKey: "k", reversibility: "REVERSIBLE" }));
      assert.notEqual(r.status, 0, "an effect against no mission is not authorised");
      assert.match(r.stderr, /stwin start/,
        "…and the participant is told what to do, not only what is wrong");
    } finally { m.cleanup(); }
  });
});

describe("the remedy the refusal prints must not cost more than the fault", () => {
  // U2, found by following the message as a user rather than by reading it.
  //
  // The first version of this refusal said: "delete .stwin and run
  // `stwin start` again". Done literally, in a governed repository, that is:
  //
  //     $ rm -rf .stwin              # takes the installed hooks with it
  //     $ stwin start "…"            # works
  //     …and every later tool call:  Error: Cannot find module
  //                                  '<repo>/.stwin/hooks/pre-tool.mjs'
  //
  // because `.claude/settings.json` still routes to a file that is now gone. It
  // traded a lock-out for an ungoverned repository and a stack trace per tool
  // call — and the product is what told the operator to do it.
  //
  // It was also unnecessary. `stwin start` already proceeds against an empty
  // ledger. The remedy was destructive AND redundant, which is the worst
  // combination a message can have.
  //
  // THREE-CASE OBSERVABLE — the value is the pair (start exit, hooks present):
  //   no .stwin at all      -> (0, absent)   nothing to preserve
  //   empty ledger, hooks   -> (0, PRESENT)  the fault is repaired, governance survives
  //   the message itself    -> must not name a command that removes .stwin

  test("`stwin start` repairs an empty ledger without touching anything else", () => {
    const m = startedMission({ prefix: "stwin-b1-remedy-" });
    try {
      const inst = m.cli("hooks", "install", "--claude");
      assert.equal(inst.status, 0, `harness failure — hooks install: ${inst.stderr}`);
      writeFileSync(ledger(m.repo), "");

      const r = m.cli("start", "a second goal");
      assert.equal(r.status, 0, `start must proceed against an empty ledger: ${r.stderr}`);
      assert.ok(existsSync(join(m.repo, ".stwin", "hooks", "pre-tool.mjs")),
        "…and the governance install must survive the repair");
      assert.ok(existsSync(join(m.repo, ".claude", "settings.json")),
        "…along with the routing that points at it");
    } finally { m.cleanup(); }
  });

  test("and the refusal does not tell anyone to delete the directory the hooks live in", () => {
    const m = startedMission({ prefix: "stwin-b1-remedy-msg-" });
    try {
      writeFileSync(ledger(m.repo), "");
      const said = (m.cli("status").stderr || "").replace(/\x1b\[[0-9;]*m/g, "");
      assert.match(said, /stwin start/, "it must still name the command that works");
      assert.doesNotMatch(said, /delete \.stwin|rm -rf \.stwin|remove \.stwin/i,
        "a remedy that removes .stwin removes the hooks with it — and it was never needed");
    } finally { m.cleanup(); }
  });
});

describe("an empty ledger is not a mission — the hook, which is the layer that blocked", () => {
  // Rule 6. The CLI fix is worth nothing if `hooks/pre-tool.mjs` still turns the
  // result into `exit 2`. Nothing in this suite had ever run the hook script
  // end to end — the one piece of code that actually stopped the session.
  //
  // THREE-CASE OBSERVABLE — the value is the hook's exit code:
  //   healthy      -> 0 and an `allow` decision
  //   empty        -> 0, pass-through (it was 2: every tool call refused)
  //   unreadable   -> 0, pass-through, because `status` already failed loudly

  test("healthy: the hook authorises a write in an EXECUTING mission", () => {
    const m = startedMission({ prefix: "stwin-b1-hook-ok-" });
    try {
      const r = runHook(m.repo, m.env, "Write", { file_path: join(m.repo, "a.txt") });
      assert.equal(r.status, 0, `the hook must not block ordinary work: ${r.stderr}`);
      assert.match(r.stdout, /allow/, "and it must say it authorised something");
    } finally { m.cleanup(); }
  });

  test("empty: the hook does NOT block — this is the lock-out, reproduced", () => {
    const m = startedMission({ prefix: "stwin-b1-hook-empty-" });
    try {
      writeFileSync(ledger(m.repo), "");
      const r = runHook(m.repo, m.env, "Bash", { command: "ls" });
      assert.notEqual(r.status, 2,
        `a repository with no mission must not refuse every tool call: ${r.stderr}`);
      assert.equal(r.status, 0, "it passes through, exactly as it does when there is no .stwin at all");
    } finally { m.cleanup(); }
  });

  test("empty: and the refusal a human DOES see names the way out", () => {
    // If anything is printed at all on this path, it may not be a dead end.
    const m = startedMission({ prefix: "stwin-b1-hook-msg-" });
    try {
      writeFileSync(ledger(m.repo), "");
      const r = runHook(m.repo, m.env, "Bash", { command: "ls" });
      const said = (r.stderr || "").trim();
      if (said) {
        assert.match(said, /stwin \w/,
          `a hook message must name a command: ${JSON.stringify(said)}`);
      }
    } finally { m.cleanup(); }
  });

  test("unreadable: a damaged ledger passes through rather than silently refusing", () => {
    const m = startedMission({ prefix: "stwin-b1-hook-trunc-" });
    try {
      writeFileSync(ledger(m.repo), '{"seq":1,"ts":"2026');
      const r = runHook(m.repo, m.env, "Bash", { command: "ls" });
      assert.equal(r.status, 0,
        "the damage is reported by the CLI; the hook must not turn it into a mute lock-out");
    } finally { m.cleanup(); }
  });

  test("a repository that never saw this tool is untouched by the hook", () => {
    // The control. If this ever blocks, the hook has stopped being about
    // governance and started being about existence.
    //
    // Re-pointed 2026-10-31 (HOOKS3). The cwd here was `<repo>/nowhere` — a
    // directory INSIDE the started mission's tree — and it was "untouched" only
    // because the hook bound the cwd instead of the mission above it. A
    // repository that never saw this tool is one with no mission above it, and
    // a session started there (CLAUDE_PROJECT_DIR) is anchored to nothing, so
    // the control now uses one. Same claim, a fixture that actually states it.
    const m = startedMission({ prefix: "stwin-b1-hook-none-" });
    const elsewhere = mkdtempSync(join(tmpdir(), "stwin-b1-hook-none-elsewhere-"));
    try {
      const r = spawnSync("node", [PRE_TOOL], {
        cwd: elsewhere, encoding: "utf8",
        env: { ...m.env, STWIN_BIN: CLI, STWIN_REPO: elsewhere, CLAUDE_PROJECT_DIR: elsewhere },
        input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash",
          tool_input: { command: "ls" }, cwd: elsewhere }),
      });
      assert.equal(r.status, 0, "no mission, no governance, no block");
    } finally { m.cleanup(); rmSync(elsewhere, { recursive: true, force: true }); }
  });
});
