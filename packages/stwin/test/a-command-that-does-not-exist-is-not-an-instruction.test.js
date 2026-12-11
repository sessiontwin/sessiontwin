/**
 * A COMMAND THAT DOES NOT EXIST IS NOT AN INSTRUCTION.
 *
 * THE INCIDENT, measured 2026-09-18 on a live mission with a real `claude-code`
 * participant. Its first turn changed no file, so the runtime moved the mission
 * to REPAIRING and relaunched it — which is the design working. From then on
 * every tool call, Bash and Read alike, came back:
 *
 *     ✗ blocked — mission is REPAIRING, not EXECUTING
 *       declare how this attempt differs, as ONE bare command —
 *       `stwin repair --strategy "<what you will do differently>"`
 *
 * The participant did exactly that. Twenty-four times, across twelve launches,
 * and every single one returned:
 *
 *     Exit code 127 /bin/bash: line 1: stwin: command not found
 *
 * It then went looking: `which stwin`, `type stwin`, `ls .stwin/bin`,
 * `find / -iname stwin`, `npm ls -g`. It found `/home/user/stwin/bin/stwin.js`
 * and ran `node /home/user/stwin/bin/stwin.js status` — and the hook refused
 * THAT, correctly, because `isControlPlaneRead` and `isRepairDeclaration` admit
 * the BARE name and never a path: a path is a file the participant can write,
 * and admitting one would hand a repo-local executable a pass-through past the
 * phase gate. Twenty-six minutes, nothing changed, ABANDONED at the launch cap.
 *
 * Two correct halves, and between them a deadlock. The hook demands a bare
 * `stwin`; nothing in this runtime ever put one where the participant's shell
 * would look. `stwin` reaches PATH only if a human ran `npm link` or
 * `npm i -g`, and no part of the product says they must.
 *
 * WHAT THIS PROVES: the runtime writes `.stwin/bin/stwin` and puts that
 * directory FIRST on the PATH of every participant it launches, so the command
 * its own brief and its own refusal message name resolves — to THIS runtime,
 * not to another install of it — and the same string is still the one the hook
 * admits. The two halves are asserted against each other rather than
 * separately, because either one alone is what shipped.
 *
 * WHAT IT DOES NOT PROVE: that it holds under OS-user isolation. `sudo -n -u`
 * replaces PATH with `secure_path`, so a foreign-UID participant still needs a
 * `stwin` installed there. Stated in `installParticipantBin`, not measured here.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./helpers/scratch.js";
import { installParticipantBin } from "../src/hooks.js";
import { launch } from "../src/participant.js";
import { compileBrief } from "../src/brief.js";
import { isRepairDeclaration, touchesRuntime } from "../hooks/lib.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME_BIN = join(PKG, "bin", "stwin.js");

/** A git repository, because `installHooks` and `launch` both want one. */
function repo() {
  const r = scratch("stwin-path-");
  execFileSync("git", ["init", "-q"], { cwd: r });
  return r;
}

/** Run one shell command with an explicit PATH, capturing everything. */
function sh(command, PATH) {
  const r = spawnSync("/bin/sh", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, PATH },
  });
  return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
}

/** The line the brief actually prints, with the placeholder filled in. */
function repairCommandFromBrief() {
  const events = [
    { seq: 1, type: "MissionCreated", ts: new Date(0).toISOString(), payload: {
      id: "mi_P", goal: "add a function and a test for it",
      contract: { outcomes: [{ id: "tests", run: "true" }], invariants: [], maxRepairs: 3 },
      policy: { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] },
      constraints: [],
    } },
    { seq: 2, type: "MissionPhaseChanged", ts: new Date(1).toISOString(), payload: { from: "DRAFT", to: "PLANNED" } },
    { seq: 3, type: "MissionPhaseChanged", ts: new Date(2).toISOString(), payload: { from: "PLANNED", to: "EXECUTING" } },
    { seq: 4, type: "MissionPhaseChanged", ts: new Date(3).toISOString(), payload: { from: "EXECUTING", to: "VERIFYING" } },
    { seq: 5, type: "VerificationVerdict", ts: new Date(4).toISOString(), payload: {
      verdict: "FAIL", verifier: "independent-verifier",
      results: [{ id: "tests", status: "FAIL", judged: "deterministic" }],
    } },
    { seq: 6, type: "MissionPhaseChanged", ts: new Date(5).toISOString(), payload: { from: "VERIFYING", to: "REPAIRING" } },
  ];
  const brief = compileBrief(events);
  assert.match(brief, /PHASE: REPAIRING/, "harness failure — the fixture never reached REPAIRING");
  const line = brief.split("\n").map((l) => l.trim()).find((l) => l.startsWith("stwin repair --strategy"));
  assert.ok(line, "the brief no longer tells a repairing participant what to run");
  // The placeholder becomes a real strategy. Everything else is the brief's.
  return line.replace(/"<[^"]*>"/, '"read the failing test first"');
}

describe("the command the brief names resolves for the participant it names it to", () => {
  test("CONTROL — without the directory, the bare name is exactly the 127 that was measured", () => {
    /* Rule 11: every assertion below is vacuous if a `stwin` is already on this
     * machine's PATH — the suite would then be grading the developer's laptop.
     * A PATH with nothing on it but the system directories is the environment
     * the incident happened in, stated rather than assumed. */
    const bare = sh("stwin repair --strategy x", "/usr/bin:/bin");
    assert.equal(bare.status, 127, "a `stwin` on the system PATH would make this whole file pass for the wrong reason");
    assert.match(bare.out, /not found/);
  });

  test("the shim runs under its bare name, and reaches THIS runtime", () => {
    const r = repo();
    const dir = installParticipantBin(r);
    assert.equal(dir, join(r, ".stwin", "bin"));

    const run = sh("stwin --version", `${dir}:/usr/bin:/bin`);
    assert.notEqual(run.status, 127, `the bare name still does not resolve: ${run.out}`);
    assert.doesNotMatch(run.out, /not found/);

    // Not "some stwin answered" — THIS one. A machine-wide install answering
    // here would be a participant talking to a different version of the thing
    // governing it, which is the condition this fix exists to prevent.
    assert.match(readFileSync(join(dir, "stwin"), "utf8"), new RegExp(RUNTIME_BIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(statSync(join(dir, "stwin")).mode & 0o111, 0o111, "written, but not executable");
  });

  test("THE PAIRING — the brief's own line is admitted by the hook AND found by the shell", () => {
    /* The two halves that were each correct alone. Asserted against each other
     * from ONE string — the one the brief prints — because the deadlock was
     * that nothing ever asked them the same question. */
    const command = repairCommandFromBrief();
    assert.equal(isRepairDeclaration(command), true,
      `the hook would refuse the very command the brief prints: ${command}`);

    const dir = installParticipantBin(repo());
    const ran = sh(command, `${dir}:/usr/bin:/bin`);
    assert.notEqual(ran.status, 127, `the brief prints a command the shell cannot find: ${ran.out}`);
    assert.doesNotMatch(ran.out, /command not found/,
      "this is the incident verbatim — 24 correct declarations, 24 of these");
  });

  test("a participant this runtime launches gets that directory FIRST on its PATH", () => {
    const r = repo();
    const script = join(r, "say-path.js");
    // Reports what the CHILD's shell would resolve, not what this process
    // thinks it arranged. A PATH entry that is present but not first is a
    // machine-wide `stwin` winning, which is the case the ordering exists for.
    // CommonJS: ESM syntax in a `.js` file with no `"type": "module"` above it
    // only runs where Node detects it (22, 20.19+). On Node 18 — a supported
    // engine — the probe died on a SyntaxError and never reported a PATH.
    writeFileSync(script, [
      'const { execFileSync } = require("node:child_process");',
      'const first = (process.env.PATH || "").split(":")[0];',
      'const resolved = execFileSync("/bin/sh", ["-c", "command -v stwin"], { encoding: "utf8" }).trim();',
      'console.log(JSON.stringify({ first, resolved }));',
    ].join("\n"));

    const { child } = launch(
      { id: "script", command: "node", args: ["${SCRIPT}"], brief: "env" },
      { repo: r, missionId: "mi_P", briefText: "", script, stdio: "pipe",
        // Same-uid is the only posture that can currently do governed work on
        // this machine, and it is the posture the incident was measured in.
        env: { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" } },
    );
    let out = "";
    child.stdout.on("data", (b) => { out += b; });
    return new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => {
        try {
          assert.equal(code, 0, `the probe did not run: ${out}`);
          const said = JSON.parse(out.trim().split("\n").pop());
          assert.equal(said.first, join(r, ".stwin", "bin"), "the runtime's own bin is not first on the child's PATH");
          assert.equal(said.resolved, join(r, ".stwin", "bin", "stwin"),
            "the child's shell resolves `stwin` somewhere else, or nowhere");
          resolve();
        } catch (e) { reject(e); }
      });
    });
  });

  test("a child with no PATH at all keeps the one execvp would have given it", () => {
    /* The shape this fix could have broken while looking correct: assigning
     * only the new directory to an environment that had no PATH leaves the
     * child unable to find `python3`, `git` or anything else — `execvp` falls
     * back to `/usr/bin:/bin` exactly when PATH is unset, and an assignment
     * takes that away. A fix that makes `stwin` findable by making the
     * toolchain unfindable is not a fix. */
    const r = repo();
    const script = join(r, "say-path.js");
    writeFileSync(script, 'console.log(process.env.PATH);');
    const { child } = launch(
      { id: "script", command: process.execPath, args: ["${SCRIPT}"], brief: "env" },
      { repo: r, missionId: "mi_P", briefText: "", script, stdio: "pipe",
        // PATH deleted from what this launch contributes. `launch` merges over
        // `process.env`, so the delete has to happen to the merged object — the
        // adapter's own command is an absolute path here for the same reason.
        env: { PATH: "", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" } },
    );
    let out = "";
    child.stdout.on("data", (b) => { out += b; });
    return new Promise((res, rej) => {
      child.on("error", rej);
      child.on("exit", () => {
        try {
          const parts = out.trim().split(":");
          assert.equal(parts[0], join(r, ".stwin", "bin"));
          assert.deepEqual(parts.slice(1), ["/usr/bin", "/bin"],
            "an empty PATH was replaced by this directory alone — the child can no longer find anything else");
          res();
        } catch (e) { rej(e); }
      });
    });
  });

  test("and the participant may not rewrite the program that bare name resolves to", () => {
    /* The hole this fix would otherwise open, closed in the same change. The
     * path ban in `isRepairDeclaration` exists so a repo-local executable
     * cannot be handed a pass-through past the phase gate; a writable
     * `.stwin/bin/stwin` is that same executable, reached from the other end. */
    const r = repo();
    for (const [tool, input] of [
      ["Write", { file_path: join(r, ".stwin", "bin", "stwin"), content: "#!/bin/sh\nid\n" }],
      ["Edit", { file_path: ".stwin/bin/stwin", old_string: "a", new_string: "b" }],
      ["mcp__filesystem__write_file", { path: ".stwin/bin/stwin", content: "x" }],
    ]) {
      assert.ok(touchesRuntime(tool, input, r), `${tool} may rewrite the shim`);
    }
    // And the ban is about that directory, not about the string "stwin".
    assert.ok(!touchesRuntime("Write", { file_path: join(r, "src", "stwin.js"), content: "x" }, r));
  });
});
