// B1d — a mission that fails verification once must not be permanently stuck.
//
// Three components, each correct alone, mutually contradictory — measured on a
// live mission, 2026-08-16:
//
//   src/supervise.js     launches the participant into REPAIRING deliberately:
//                        "it must declare how this attempt differs before the
//                        runtime will let it act again"
//   hooks/lib.mjs        "a mission that is not EXECUTING refuses every
//                        effect, which is correct"
//   READ_ONLY_STWIN      `repair` is absent — it writes, and only reads pass
//
// So the design REQUIRED a declaration the hook made impossible. `stwin repair
// --strategy "…"` is a Bash call, a Bash call is an effect proposal, and the
// proposal was refused by the same phase gate. The mission burned its two
// attempts and ABANDONed. The participant's own diagnosis, verbatim: "the hook
// requires EXECUTING state to allow any command, but transitioning from
// REPAIRING to EXECUTING requires running `stwin repair`, which the hook
// blocks."
//
// THE FIX, and its law:
//
//   `isControlPlaneRead` established "sight is not capability". A repair
//   declaration is the next member of that family: SPEECH IS NOT ACTION. The
//   declaration is a proposal — it states intent, it does not act. The
//   participant NEVER transitions its own mission: the CLI compares the
//   declaration to the previous attempt, refuses one that is not different
//   (`distinct-strategy`), and performs — or refuses — the transition itself.
//
// And the gate must not be decorative: `distinct-strategy` used to be
// `strategy !== lastStrategy`, and on the FIRST repair `lastStrategy` is null,
// so `"try again"` — the literal absence of a difference — passed. Now a
// strategy that names no difference, or restates the previous one modulo case
// and punctuation, is refused.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { isRepairDeclaration, isControlPlaneRead, effectSpecForTool } from "../../hooks/lib.mjs";
import { declaresDifference } from "../../src/lifecycle.js";
import { installParticipantBin } from "../../src/hooks.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");
const PRE_TOOL = join(HERE, "..", "..", "hooks", "pre-tool.mjs");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

/** A mission whose contract can never pass, so `complete` rejects into
 *  REPAIRING — the state the deadlock lived in. */
function repairing() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-b1d-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-b1d-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "false", expect: { exit: 0 } }],
    independence: "required", maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys };
  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    phase: () => {
      const p = m.events().filter((e) => e.type === "MissionPhaseChanged");
      return p.length ? p[p.length - 1].payload.to : null;
    },
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  must("node", [CLI, "start", "ship it"], { cwd: repo, env }, { what: "stwin start" });
  m.cli("complete"); // refused, exit 5, → REPAIRING
  return m;
}

// The runtime's own CLI first on PATH, the layout a launch gives the participant
// (`installParticipantBin` in src/hooks.js, prepended by src/participant.js).
// Since KNOWN-LIMITS §4 gap 7 was closed (HOOKS3, 2026-10-31), the hook admits a
// bare `stwin` unproposed only when it can SEE that the bare name reaches the
// runtime; with no `stwin` on its PATH at all it refuses. This harness used to
// run with none, and its admissions rested on that gap.
// CLAUDE_PROJECT_DIR: the vendor sets it for every hook it runs (it is the
// session anchor since HOOKS3, 2026-10-31). This hook copy has no config.json
// beside it — a plugin layout — and without the variable it now fails closed
// in sight of a mission, so the harness passes what the vendor passes.
const runHook = (m, tool, toolInput) => spawnSync("node", [PRE_TOOL], {
  cwd: m.repo, encoding: "utf8",
  env: { ...m.env, STWIN_BIN: CLI, STWIN_REPO: m.repo, CLAUDE_PROJECT_DIR: m.repo,
    PATH: `${installParticipantBin(m.repo)}:${m.env.PATH || process.env.PATH}` },
  input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s", cwd: m.repo,
    tool_name: tool, tool_input: toolInput }),
});

describe("the declaration is speech, and speech is not action", () => {
  // THREE-CASE OBSERVABLE — the value is `effectSpecForTool(...)`:
  //   the bare declaration          -> null   (pass through; the CLI judges it)
  //   anything more than declaring  -> a spec (proposed, and gated as before)
  //   every other control-plane WRITE -> a spec (unchanged — no new power)

  test("the bare declaration, and only the bare declaration, is eligible", () => {
    assert.equal(isRepairDeclaration(`stwin repair --strategy "clear the cache first"`), true);
    assert.equal(isRepairDeclaration(`stwin repair --strategy x`), true);
    for (const c of [
      "stwin repair",                                        // declares nothing
      "stwin repair --strategy",                             // flag with no words
      `stwin repair --strategy "x" && stwin complete`,       // a chain is two commands
      `stwin repair --strategy "x"; rm -rf /tmp/x`,
      `stwin repair --strategy "x" > out.txt`,
      `stwin repair --strategy "x" &`,
      "stwin repair --strategy `whoami`",
      "stwin repair --strategy $(cat /etc/passwd)",
      "./stwin repair --strategy x",                         // a file the participant can write
      "/tmp/evil/stwin repair --strategy x",
      "echo stwin repair --strategy x",
      "stwin complete", "stwin start g", "stwin decide d1 --approve",
      "stwin effect propose {}", "stwin record decision {}", "stwin resume", "stwin cancel",
    ]) {
      assert.equal(isRepairDeclaration(c), false, `${c} is not a bare declaration`);
    }
  });

  test("a declaration is not a read, and a read is not a declaration", () => {
    // The two escapes stay disjoint, so neither can widen through the other.
    assert.equal(isControlPlaneRead("stwin repair --strategy x"), false);
    assert.equal(isRepairDeclaration("stwin status"), false);
  });

  test("the pass-through is wired, not merely defined", () => {
    assert.equal(effectSpecForTool("Bash", { command: `stwin repair --strategy "mock the clock"` }, "/repo"), null,
      "a declaration proposes nothing — the CLI holds the guards");
    for (const c of ["stwin complete", "stwin start g", "stwin decide d1 --approve",
                     "stwin effect propose {}", "stwin record decision {}"]) {
      assert.ok(effectSpecForTool("Bash", { command: c }, "/repo"),
        `${c} still proposes an effect — the participant gained a voice, not a power`);
    }
  });
});

describe("a strategy must declare a difference, not restate the attempt", () => {
  test('"try again" and its wardrobe are refused, even on the first repair', () => {
    for (const s of ["try again", "Try again.", "retry", "just try harder",
                     "run it once more", "do it again", "same approach",
                     "try it one more time", ""]) {
      assert.equal(declaresDifference(s, null), false, `"${s}" declares no difference`);
    }
  });

  test("a restatement of the previous strategy is refused, modulo dress", () => {
    assert.equal(declaresDifference("Use the force flag!", "use the force flag"), false);
    assert.equal(declaresDifference("use  the   force flag", "use the force flag"), false);
  });

  test("a real difference passes", () => {
    for (const s of ["clear the npm cache before installing",
                     "mock Date.now in the failing test",
                     "rerun with --force after clearing node_modules"]) {
      assert.equal(declaresDifference(s, "use the force flag"), true, `"${s}" is a difference`);
    }
  });

  test("through the CLI: try-again is refused and not charged; a difference runs", () => {
    const m = repairing();
    try {
      assert.equal(m.phase(), "REPAIRING", "harness failure — the fixture must be REPAIRING");

      const refused = m.cli("repair", "--strategy", "try again");
      assert.notEqual(refused.status, 0, '"try again" must be refused, or the gate is decorative');
      assert.match(plain(refused.stdout + refused.stderr), /distinct-strategy/,
        "the refusal names the guard");
      assert.equal(m.events().filter((e) => e.type === "RepairStarted").length, 0,
        "a refused declaration is not charged against the cap");
      assert.equal(m.phase(), "REPAIRING", "a refused declaration moves nothing");

      const ok = m.cli("repair", "--strategy", "make the contract's marker file in this attempt");
      assert.equal(ok.status, 0, `a differing strategy must be accepted: ${plain(ok.stderr)}`);
      assert.equal(m.phase(), "EXECUTING", "the RUNTIME performed the transition");

      const started = m.events().filter((e) => e.type === "RepairStarted");
      assert.equal(started.length, 1, "the accepted declaration is charged, once");
      assert.equal(started[0].payload.strategy, "make the contract's marker file in this attempt",
        "the ledger records WHAT was declared");
      assert.ok(started[0].payload.by, "…and WHO declared it");
      assert.ok(started[0].ts || started[0].at || started[0].t,
        "…and WHEN"); // whichever field the ledger stamps — but stamped
    } finally { m.cleanup(); }
  });
});

describe("the refusal teaches the one command that moves a REPAIRING mission", () => {
  // Measured 2026-08-16 on a live mission in a repository path with spaces:
  // the participant prefixed `cd "…" && ` to every declaration attempt — a
  // chain, correctly refused — and across three launches concluded "catch-22"
  // without once trying the bare form, because the refusal never named it.
  // B1b: a refusal names the way out. After this text shipped, the very next
  // launch read it and self-corrected on its first try.
  test("a REPAIRING refusal names the bare declaration, not just the rule", () => {
    const m = repairing();
    try {
      const r = m.cli("effect", "propose",
        JSON.stringify({ kind: "file.read", target: { path: "x" }, idempotencyKey: "k-teach" }));
      assert.notEqual(r.status, 0, "harness failure — REPAIRING must refuse the effect");
      const said = plain(r.stdout + r.stderr);
      assert.match(said, /stwin repair --strategy/,
        "the refusal must name the declaration command");
      assert.match(said, /ONE bare command|no `cd`, no `&&`/,
        "…and its exact eligible shape, or a cd-prefixing participant loops forever");
    } finally { m.cleanup(); }
  });
});

describe("the deadlock itself, through the real hook", () => {
  test("a REPAIRING mission can declare from inside — and still cannot act", () => {
    const m = repairing();
    try {
      assert.equal(m.phase(), "REPAIRING", "harness failure — the fixture must be REPAIRING");

      // Before the fix this was the deadlock: the declaration itself refused.
      const declare = runHook(m, "Bash", { command: `stwin repair --strategy "write the marker file directly"` });
      assert.equal(declare.status, 0,
        `the hook must let a REPAIRING mission declare: ${plain(declare.stderr)}`);
      // And it must say ALLOW, not merely shrug. `{}` is "no opinion", and a
      // supervised launch is `claude -p` — headless, nobody to click Allow, so
      // the vendor refuses an unapproved Bash call. Measured 2026-08-16: the
      // pass-through hook produced "This command requires approval" four times
      // and the mission burned its launch cap — the same deadlock, one layer up.
      assert.match(declare.stdout, /"permissionDecision":\s*"allow"/,
        "a declaration is the control plane's own verdict, and it must say allow");
      const look = runHook(m, "Bash", { command: "stwin status" });
      assert.match(look.stdout, /"permissionDecision":\s*"allow"/,
        "the B1c read escape needs the same explicit allow, or headless sight is dead");

      // The hook passing it through is speech. Acting — any actual effect —
      // is still refused until the CLI has accepted a declaration.
      const act = runHook(m, "Write", { file_path: join(m.repo, "a.txt") });
      assert.equal(act.status, 2, "a REPAIRING mission still refuses every effect");

      // And the participant still cannot reach any other lever through the hook.
      for (const c of ["stwin complete", "stwin decide d1 --approve",
                       "stwin effect propose {}", "stwin record decision {}"]) {
        const r = runHook(m, "Bash", { command: c });
        assert.equal(r.status, 2, `${c} must still be refused while REPAIRING`);
      }

      // The declaration, executed for real (as the participant's Bash would),
      // reaches EXECUTING — the runtime moved the phase, not the hook.
      const ok = m.cli("repair", "--strategy", "write the marker file directly");
      assert.equal(ok.status, 0, `the declaration must be accepted: ${plain(ok.stderr)}`);
      assert.equal(m.phase(), "EXECUTING", "the mission recovered from inside");
    } finally { m.cleanup(); }
  });
});
