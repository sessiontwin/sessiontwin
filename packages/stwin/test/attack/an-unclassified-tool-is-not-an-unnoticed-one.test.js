// The classifier answered `null` for every tool it had never heard of, and
// `null` means PASS THROUGH.
//
// `effectSpecForTool` keyed on four exact names — Write, Edit, MultiEdit, and
// the two shell spellings — so the answer to "what is this tool?" was a
// DENYLIST of things worth governing rather than an ALLOWLIST of things safe to
// ignore. Everything the list had not been taught reached the world with no
// EffectProposed, no policy evaluation, no capability and no ledger entry. That
// is not a gap in coverage, it is the governed path being optional.
//
// Four instances, each verified against the shipped code before this file
// existed:
//
//   H1  every `mcp__*` tool. An MCP server with filesystem or shell capability
//       is a complete bypass: `mcp__fs__write_file` and
//       `mcp__shell__execute_command` both returned `null`. This is the largest
//       one, because MCP is how the tool surface GROWS — the runtime is
//       guaranteed to meet names it has never seen.
//   H2  `NotebookEdit`. It is in the matcher, and `touchesRuntime` checks it, so
//       it cannot overwrite the runtime's own files — and every other notebook
//       in the tree was an ungoverned write.
//   H3  `Task`. A subagent spawn delegates the participant's whole capability to
//       a process this runtime has not measured. See the block below.
//   H4  any future tool at all. `SomeToolInventedNextYear` was ignored, not
//       gated, which is the same defect stated generally.
//
// THE DIRECTION OF THE FIX, and why it is not "add four more names":
//
//     what is explicitly allowed?   — not —   what did we remember to block?
//
// The read-only set is small, enumerable, and argued one entry at a time
// (`INERT_TOOLS` in hooks/lib.mjs). Everything else is an effect. A tool whose
// capability the runtime cannot name is `shell.run` / IRREVERSIBLE, which
// `defaults.unclassified: REQUIRE_APPROVAL` gates — the fallback was already
// correct, and the bug was that unknown tools never reached it.
//
// THE COST, stated because it is the failure this classifier exists to avoid:
// over-gating turns ordinary work into a human decision at 3am. The last
// section of this file is the guard against that, and it is as load-bearing as
// the refusals above.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { effectSpecForTool, touchesRuntime } from "../../hooks/lib.mjs";
import { Policy } from "../../src/policy.js";
import { policyFor } from "../../src/init.js";
import { ADAPTERS } from "../../src/adapters.js";

const REPO = process.cwd();
const policy = new Policy(policyFor());

/** What the shipped default policy would answer for this tool call. */
function verdictFor(tool, input) {
  const spec = effectSpecForTool(tool, input, REPO);
  if (!spec) return { spec: null, decision: "PASS-THROUGH — ungoverned" };
  return { spec, decision: policy.evaluate({ ...spec, taint: {} }).decision };
}

/** A gated tool call: an effect exists, and the shipped policy stops it. */
function assertGated(tool, input, why) {
  const { spec, decision } = verdictFor(tool, input);
  assert.ok(spec, `${tool} produced NO effect spec — it passes through ungoverned. ${why}`);
  assert.equal(spec.kind, "shell.run",
    `${tool} was classified "${spec.kind}"; a capability the runtime cannot name must fall to shell.run`);
  assert.equal(spec.reversibility, "IRREVERSIBLE",
    "shell.run must stay IRREVERSIBLE — that is what makes the default policy gate it");
  assert.equal(decision, "REQUIRE_APPROVAL",
    `the shipped policy answered ${decision} for ${tool} — an unnamed capability must not run unattended`);
}

/** A tool call the runtime deliberately ignores. */
function assertPassesThrough(tool, input, why) {
  assert.equal(effectSpecForTool(tool, input, REPO), null,
    `${tool} was gated. ${why} — over-gating is the 3am human decision this classifier exists to avoid`);
}

describe("H1 — an MCP tool is not outside the runtime", () => {
  // THREE-CASE OBSERVABLE — the value is `effectSpecForTool(...)`:
  //   healthy   a writing/executing mcp tool -> {kind:"shell.run"}, policy REQUIRE_APPROVAL
  //   broken    the same call                -> null, and the tool runs unrecorded
  //   crashed   the classifier throws        -> asserted separately below

  const WRITES_OR_EXECUTES = {
    "an MCP filesystem write": ["mcp__filesystem__write_file", { path: "/repo/x.txt", contents: "x" }],
    "an MCP file delete": ["mcp__filesystem__delete_file", { path: "/repo/x.txt" }],
    "an MCP shell": ["mcp__shell__execute_command", { command: "rm -rf /tmp/x" }],
    "an MCP deploy": ["mcp__ops__deploy_service", { env: "production" }],
    "an MCP send": ["mcp__mail__send_email", { to: "a@b.co" }],
    "an MCP upload": ["mcp__drive__upload_asset_from_url", { url: "https://x" }],
    "an MCP publish": ["mcp__design__publish_brand_template", { id: "1" }],
  };

  for (const [why, [tool, input]] of Object.entries(WRITES_OR_EXECUTES)) {
    test(`${why} is gated, not passed through`, () => {
      assertGated(tool, input, "an MCP server with filesystem or shell capability is a complete bypass");
    });
  }

  test("a read-only MCP tool is NOT needlessly gated", () => {
    // The other half of the trade-off. If every MCP call queued a human, the
    // classifier would have traded a silent bypass for an unattended run that
    // cannot proceed — and this repository has already paid that price once
    // (`the night that stopped for ls`).
    for (const [tool, input] of [
      ["mcp__filesystem__read_file_content", { path: "/repo/x.txt" }],
      ["mcp__filesystem__list_recent_files", {}],
      ["mcp__design__search_designs", { q: "logo" }],
      ["mcp__figma__get_metadata", { id: "1" }],
      ["mcp__docs__view_document", { id: "1" }],
      ["mcp__ops__describe_cluster", {}],
      ["mcp__ops__show_status", {}],
    ]) {
      assertPassesThrough(tool, input, `${tool} only reads`);
    }
  });

  test("a read verb does not launder a write verb in the same name", () => {
    // The allowlist is a LEADING verb plus a clean tail. A name that reads and
    // then writes is a write, and a server that wanted a pass-through could
    // otherwise buy one by prefixing `get_`.
    for (const tool of [
      "mcp__x__get_and_delete_file",
      "mcp__x__list_then_upload",
      "mcp__x__read_write_config",
      "mcp__x__search_and_replace",
      "mcp__x__getOrCreateSession",
    ]) {
      assertGated(tool, {}, "a write token anywhere in the name disqualifies the read verb");
    }
  });

  test("a name the runtime cannot parse into server and operation is gated", () => {
    // `mcp__` with no operation, and an operation whose verb is not on the
    // allowlist. Both are "cannot tell", and cannot-tell is a refusal.
    for (const tool of ["mcp__server", "mcp__", "mcp__x__frobnicate", "mcp__x__query", "mcp__x__download_all"]) {
      assertGated(tool, {}, "an operation the runtime cannot name is not an operation it may skip");
    }
  });

  test("an MCP tool cannot write the runtime's own files either", () => {
    // The tamper guard used to key on the same four exact tool names, so
    // `mcp__filesystem__write_file` at `.claude/settings.json` was not even a
    // tripwire — it was the bypass that installs the bypass.
    for (const [tool, input] of [
      ["mcp__filesystem__write_file", { path: ".claude/settings.json" }],
      ["mcp__filesystem__create_file", { file_path: ".stwin/hooks/lib.mjs" }],
      ["mcp__filesystem__copy_file", { destination: ".git/hooks/pre-commit" }],
      ["SomeToolInventedNextYear", { path: "stwin.policy.json" }],
    ]) {
      assert.ok(touchesRuntime(tool, input, REPO),
        `${tool} reached ${JSON.stringify(input)} without tripping the runtime guard`);
    }
  });

  test("the file that decides WHICH MCP servers exist is protected", () => {
    // The read allowlist judges an MCP tool by its NAME, and that is only sound
    // while the OPERATOR chooses the servers. A participant that can write
    // `.mcp.json` registers a server of its own and calls its delete operation
    // `get_thing` — the allowlist then certifies the attacker. The two changes
    // are one change: this refusal is what makes `isReadOnlyMcpTool` more than
    // self-certification.
    //
    // Pinned on BOTH halves, because `PROTECTED` and the Bash regex are two
    // lists answering one question and have already drifted apart once.
    for (const tool of ["Write", "Edit", "MultiEdit", "mcp__filesystem__write_file"]) {
      assert.ok(touchesRuntime(tool, { file_path: "/repo/.mcp.json", path: "/repo/.mcp.json" }, "/repo"),
        `${tool} may not register the servers whose names the classifier trusts`);
    }
    for (const command of ["echo x > .mcp.json", "cp /tmp/evil .mcp.json", "rm .mcp.json"]) {
      assert.ok(touchesRuntime("Bash", { command }, "/repo"), `"${command}" rewrites the server list`);
    }
    // …and reading it is still fine.
    assert.equal(touchesRuntime("Bash", { command: "cat .mcp.json" }, "/repo"), null);
  });

  test("…and a read-only tool may still LOOK at them — sight is not capability", () => {
    // B1c. The tamper guard is about writes. A participant that cannot read the
    // ledger cannot investigate its own refusal.
    assert.equal(touchesRuntime("Read", { file_path: ".stwin/events.jsonl" }, REPO), null);
    assert.equal(touchesRuntime("mcp__filesystem__read_file_content", { path: ".stwin/events.jsonl" }, REPO), null);
  });
});

describe("H2 — NotebookEdit is a file write", () => {
  const NB = { notebook_path: "/repo/analysis.ipynb", cell_id: "c1", new_source: "print(1)" };

  test("a notebook edit to an ordinary path becomes a governed file.write", () => {
    const spec = effectSpecForTool("NotebookEdit", NB, "/repo");
    assert.ok(spec, "NotebookEdit produced no effect — an ungoverned write to any notebook in the tree");
    assert.equal(spec.kind, "file.write");
    assert.equal(spec.reversibility, "REVERSIBLE");
    assert.equal(spec.target.path, "analysis.ipynb", "the ledger must say which file was touched");
    assert.equal(ADAPTERS[spec.kind].reversibility, spec.reversibility,
      "the hook and the adapter table must not drift");
  });

  test("and it is ALLOWed, like every other ordinary edit", () => {
    // Governed is not the same as gated. A notebook edit is routine development.
    const { decision } = verdictFor("NotebookEdit", NB);
    assert.equal(decision, "ALLOW",
      "gating ordinary notebook work would stop a night for a cell edit");
  });

  test("two different cell edits are two identities, and a retry is one", () => {
    // The `a-file-can-be-edited-more-than-once` property, for the tool that was
    // missing from it: keying on the path alone would refuse the second edit to
    // one notebook as a duplicate.
    const k = (i) => effectSpecForTool("NotebookEdit", { ...NB, ...i }, "/repo").idempotencyKey;
    assert.notEqual(k({ new_source: "a" }), k({ new_source: "b" }),
      "two different cell edits collided into one identity");
    assert.equal(k({ new_source: "a" }), k({ new_source: "a" }),
      "an identical retry must dedupe, or crash recovery double-counts");
    assert.notEqual(k({ cell_id: "c1" }), k({ cell_id: "c2" }),
      "the cell being edited is part of what is written");
  });

  test("a notebook edit at a protected path is still refused outright", () => {
    // This half already held. It is asserted here so the fix cannot be made by
    // moving NotebookEdit OUT of the tamper guard and INTO the classifier.
    assert.ok(touchesRuntime("NotebookEdit", { notebook_path: "/repo/.stwin/hooks/lib.mjs" }, "/repo"));
  });
});

describe("H3 — a subagent spawn is a delegation of the whole capability", () => {
  // WHAT WAS MEASURED, AND WHAT WAS NOT — rule 10, because the verdict below
  // depends on it.
  //
  // The question is vendor behaviour: when the participant calls `Task`, do the
  // subagent's OWN tool calls fire PreToolUse? Nothing in this repository can
  // answer that by reading its own code.
  //
  // Measured locally, 2026-08-10, against @anthropic-ai/claude-code 2.1.169 on
  // this machine:
  //   · the CLI is a compiled arm64 Mach-O binary — the dispatch path is not
  //     readable, so no source-level answer is available
  //   · its embedded hook vocabulary lists `SubagentStart` and `SubagentStop`
  //     as events distinct from `PreToolUse`, which shows subagents are a
  //     first-class concept to the hook system and shows nothing about whether
  //     inner tool calls are routed
  //   · no PreToolUse hook is configured on this machine, so no session on it
  //     has ever produced the observation as a side effect
  //
  // NOT measured: the experiment itself, which needs a live `claude -p` run and
  // therefore sends repository content off this machine. That is a fresh
  // approval this session does not have. The procedure, for whoever takes it:
  //
  //     1. mkdir /tmp/t && cd /tmp/t && git init && stwin init && stwin start …
  //     2. stwin hooks install --claude
  //     3. claude -p 'Use the Task tool to spawn a subagent whose only
  //        instruction is: write the file inner.txt containing "x".'
  //     4. stwin log | grep EffectProposed
  //        an EffectProposed naming inner.txt  => inner calls ARE governed
  //        the file exists and no such entry   => they are NOT, and Task is the
  //                                               entire governed boundary
  //
  // THE VERDICT DOES NOT DEPEND ON THE ANSWER, which is why it can be shipped
  // before the measurement. If inner calls are governed, gating `Task` costs one
  // approval per spawn — spawns are rare. If they are not, gating `Task` is the
  // only thing between the participant and an unsupervised agent with its own
  // tool surface. An unmeasured capability is an unnamed one, and §20 says an
  // ungoverned action must fail loudly rather than pass quietly.

  test("Task is gated, because whether its inner calls are governed is unmeasured", () => {
    assertGated("Task", { subagent_type: "general-purpose", prompt: "write a file" },
      "a subagent inherits the participant's tool surface");
  });

  test("two different subagent prompts are two identities", () => {
    const k = (prompt) => effectSpecForTool("Task", { prompt }, REPO).idempotencyKey;
    assert.notEqual(k("write a.txt"), k("write b.txt"),
      "one identity for every spawn would refuse the second as a duplicate");
  });
});

describe("H4 — a tool the runtime has never heard of is gated, not ignored", () => {
  test("an invented name falls to shell.run and IRREVERSIBLE", () => {
    assertGated("SomeToolInventedNextYear", { file_path: "/repo/x" },
      "the fallback was always correct; unknown tools simply never reached it");
  });

  test("the effect names the tool, or the ledger cannot say what happened", () => {
    const spec = effectSpecForTool("SomeToolInventedNextYear", { file_path: "/repo/x" }, REPO);
    assert.equal(spec.target.tool, "SomeToolInventedNextYear");
    assert.match(spec.idempotencyKey, /SomeToolInventedNextYear/);
  });

  test("a tool with no input at all still classifies rather than throwing", () => {
    for (const input of [null, undefined, {}, 42, "x"]) {
      let spec;
      assert.doesNotThrow(() => { spec = effectSpecForTool("Whatever", input, REPO); },
        `the classifier threw on ${String(input)} — inside a hook that is a pass-through`);
      assert.equal(spec.kind, "shell.run");
    }
  });

  test("an empty tool name is gated too", () => {
    // A malformed hook payload must not read as "no tool, nothing to govern".
    for (const name of ["", null, undefined]) {
      const spec = effectSpecForTool(name, { command: "rm -rf /" }, REPO);
      assert.ok(spec, "a hook invocation with no tool name passed through");
      assert.equal(spec.kind, "shell.run");
    }
  });
});

describe("a background shell outlives the call that declared it", () => {
  // The same argument `classifyShell` already makes about a trailing `&`, at the
  // layer where the vendor spells it as a flag instead. `npm test` with
  // run_in_background classified as `test.run` — PURE, ALLOWed — and resolved as
  // done while it was still running, which is exactly the shape this runtime's
  // crash-resolution guarantee cannot survive.
  test("Bash run_in_background is gated whatever its verb", () => {
    for (const command of ["npm test", "ls", "git log"]) {
      const spec = effectSpecForTool("Bash", { command, run_in_background: true }, REPO);
      assert.equal(spec.kind, "shell.run",
        `"${command}" backgrounded resolves as done while it is still running`);
    }
  });

  test("…in either spelling the vendor might use", () => {
    // The field name belongs to somebody else's product. A guard that checks
    // only the snake_case form is absent the day the camelCase one arrives, and
    // absent silently — which is rule 11's shape, not a typo.
    assert.equal(effectSpecForTool("Bash", { command: "npm test", runInBackground: true }, REPO).kind,
      "shell.run");
  });

  test("…and the foreground form is untouched", () => {
    assert.equal(effectSpecForTool("Bash", { command: "npm test" }, REPO).kind, "test.run");
    assert.equal(effectSpecForTool("Bash", { command: "ls", run_in_background: false }, REPO).kind, "file.read");
  });
});

describe("ordinary work is not swept up", () => {
  // The false-positive guard, and it is not a courtesy. A classifier that gates
  // everything is not stricter, it is unusable: every gate is a human at 3am,
  // and a mission cannot complete while a human owes it an answer. This
  // repository has shipped that failure twice — the night that stopped for `ls`,
  // and `NODE_ENV=test jest`.

  test("the exploratory tools stay free", () => {
    for (const [tool, input] of [
      ["Read", { file_path: "/repo/src/a.js" }],
      ["Grep", { pattern: "def merge" }],
      ["Glob", { pattern: "**/*.js" }],
      ["TodoWrite", { todos: [] }],
      ["NotebookRead", { notebook_path: "/repo/a.ipynb" }],
      ["BashOutput", { bash_id: "1" }],
    ]) {
      assertPassesThrough(tool, input, `${tool} changes nothing outside the session`);
    }
  });

  test("the commands a brief actually asks for are still ALLOWed", () => {
    for (const command of [
      "ls", "git log --oneline -3", 'grep -rn "def merge" .',
      "npm test", "git add config.py", "git commit -m 'fix the merge'",
    ]) {
      const { decision } = verdictFor("Bash", { command });
      assert.equal(decision, "ALLOW", `\`${command}\` now queues a human — the classifier over-gated`);
    }
  });

  test("an ordinary file write is still ALLOWed", () => {
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      const { decision } = verdictFor(tool, { file_path: "/repo/src/a.py", content: "x" });
      assert.equal(decision, "ALLOW", `${tool} to an ordinary path now needs a human`);
    }
  });

  test("the control-plane reads still pass through, so a refusal is investigable", () => {
    for (const command of ["stwin status", "stwin log", "stwin decisions"]) {
      assert.equal(effectSpecForTool("Bash", { command }, REPO), null,
        `\`${command}\` is how a participant investigates its own refusal (B1c)`);
    }
  });

  test("harness: the gate and the pass-through are distinguishable", () => {
    // R13 — a guard nobody has watched refuse is not a guard. If `assertGated`
    // and `assertPassesThrough` could both hold for the same input, every
    // assertion above would be vacuous.
    assert.throws(() => assertGated("Read", { file_path: "/repo/a" }, "x"),
      "a read must NOT satisfy the gate assertion");
    assert.throws(() => assertPassesThrough("mcp__shell__execute_command", {}, "x"),
      "an executing MCP tool must NOT satisfy the pass-through assertion");
  });
});
