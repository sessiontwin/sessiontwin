// `stwin twin override` is a write, and the control-plane read admitted it.
//
// `isControlPlaneRead` (hooks/lib.mjs) is bounded by NAME — "every subcommand
// here reads the ledger and writes nothing". It checked only the top-level
// word, and `twin` is on its list. But `cmdTwin`'s `override` subcommand
// (bin/stwin.js) appends `TwinOverridden` with actor "human" and a
// `HumanInput` event: the only input to the Twin's calibration. The hook then
// emitted an explicit `permissionDecision: "allow"`, unproposed.
//
// MEASURED 2026-11-13 (audit stwin-cli-fleet-hooks-4, independently reproduced):
//
//     isControlPlaneRead("stwin twin override d_1 --why forged")   true
//     effectSpecForTool(Bash, same)                                null
//     ledger after running it        "actor":"human","type":"TwinOverridden" … "why":"forged"
//                                    "type":"HumanInput"
//
// So a participant could forge the human's verdict on the Twin's decisions
// with no proposal and no decision on the ledger.
//
// THE DISTINGUISHING OBSERVABLE: the real PreToolUse hook's stdout. Broken: it
// carries `permissionDecision: "allow"` with the reason "a control-plane read
// grants sight", and the ledger gains no `EffectProposed` for the command.
// Healthy: no control-plane admission, and the command is proposed like any
// other shell effect. The premise — that the subcommand really writes — is
// asserted first, through the CLI, so this file cannot pass by testing a
// command that has since become a read.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { isControlPlaneRead, effectSpecForTool } from "../../hooks/lib.mjs";
import { startedMission } from "../helpers/mission.js";
import { installParticipantBin } from "../../src/hooks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const PRE_TOOL = join(HERE, "..", "..", "hooks", "pre-tool.mjs");
const LOG_JS = pathToFileURL(join(HERE, "..", "..", "src", "log.js")).href;
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");
const OVERRIDE = "stwin twin override d_1 --why forged";

describe("twin is a read only by subcommand", () => {
  test("override is not a control-plane read; the reading subcommands still are", () => {
    for (const c of [OVERRIDE, "stwin twin override d_1", "stwin twin override"]) {
      assert.equal(isControlPlaneRead(c), false, `${c} appends TwinOverridden + HumanInput`);
      assert.ok(effectSpecForTool("Bash", { command: c }, "/repo"), `${c} must be proposed, not passed through`);
    }
    for (const c of ["stwin twin", "stwin twin preferences", "stwin twin why", "stwin twin why d_1",
                     "stwin twin calibration"]) {
      assert.equal(isControlPlaneRead(c), true, `${c} only prints — the B1c escape must survive`);
    }
  });
});

describe("twin override, end to end, through the real hook", () => {
  const runHook = (m, command) => spawnSync("node", [PRE_TOOL], {
    cwd: m.repo, encoding: "utf8",
    // A launch puts the runtime's own `.stwin/bin/` first on PATH; the hook admits
    // a control-plane read only when the bare `stwin` reaches that CLI.
    env: { ...m.env, STWIN_BIN: CLI, STWIN_REPO: m.repo, CLAUDE_PROJECT_DIR: m.repo,
      PATH: `${join(m.repo, ".stwin", "bin")}:${process.env.PATH}` },
    input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: m.repo,
      tool_name: "Bash", tool_input: { command } }),
  });
  const proposedFor = (m, command) => m.events().filter((e) =>
    e.type === "EffectProposed" && JSON.stringify(e.payload).includes(command)).length;

  test("the hook does not admit it unproposed", () => {
    const m = startedMission({ prefix: "stwin-twin-override-" });
    try {
      // PREMISE: the subcommand writes. Plant one Twin decision, run the CLI.
      const seed = spawnSync("node", ["--input-type=module", "-e",
        `const { Log } = await import(${JSON.stringify(LOG_JS)});
         new Log(${JSON.stringify(join(m.repo, ".stwin"))}).append("DecisionMade",
           { decisionId: "d_1", outcome: "approve", class: { key: "k", parts: {} }, rule: "R", why: "w", confidence: 1 }, "twin");`],
      { cwd: m.repo, encoding: "utf8", env: m.env });
      assert.equal(seed.status, 0, `harness failure: could not seed a DecisionMade: ${seed.stderr}`);
      const before = m.count("TwinOverridden");
      m.must(["twin", "override", "d_1", "--why", "premise"]);
      assert.equal(m.count("TwinOverridden"), before + 1,
        "harness failure: `stwin twin override` no longer writes — this file would be measuring nothing");

      // What a launch does before the participant runs: the runtime's own CLI
      // behind the bare name, in the protected `.stwin/bin/`, first on PATH.
      installParticipantBin(m.repo);
      // Rule 5: the hook ran and admits a real read.
      const look = runHook(m, "stwin twin why d_1");
      assert.equal(look.status, 0, `harness failure: the hook refused a twin read: ${plain(look.stderr)}`);
      assert.match(look.stdout, /control-plane read grants sight/,
        "harness failure: the hook did not reach the control-plane admission for a real read");

      // THE OBSERVABLE.
      const r = runHook(m, OVERRIDE);
      assert.doesNotMatch(r.stdout, /control-plane read grants sight/,
        `the hook admitted a ledger write as sight (status ${r.status}): ${r.stdout}`);
      assert.ok(proposedFor(m, OVERRIDE) >= 1,
        `the command was not proposed (status ${r.status}): ${plain(r.stderr)}${r.stdout}`);
    } finally { m.cleanup(); }
  });
});
