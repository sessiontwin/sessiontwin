// A failover that spawns an interpreter with no program is not a failover.
//
// Found by a real live night, 2026-08-03. `claude-code` was skipped (its
// governance digest no longer matched, because the mission had edited the hook
// file itself), so the supervisor failed over to the built-in `script` adapter
// — `node ${SCRIPT}` — with no --script. `${SCRIPT}` expanded to "", so it
// spawned `node` with no program: the interactive REPL. The REPL produces no
// ledger movement, so it was stall-killed after the full 600s timeout, THREE
// times, until the launch cap. Thirty minutes, on a participant that could
// never do work.
//
// A participant that cannot run must be SKIPPED, exactly as a missing binary is
// skipped — not launched and waited on. `launchable` is that check.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { launchable, ParticipantRegistry } from "../../src/participant.js";
import { Supervisor } from "../../src/supervise.js";

describe("an interpreter needs a program, or it is not launchable", () => {
  // THREE-CASE OBSERVABLE — the value is launchable(...).ok:
  //   node with a script       -> true   (the normal script participant)
  //   node with no script      -> false  (the REPL that stalled a live mission)
  //   a non-interpreter binary -> true   (claude/codex/gemini are unaffected)

  test("the `script` adapter with no --script is refused, not launched", () => {
    const script = { id: "script", command: "node", args: ["${SCRIPT}"] };
    const r = launchable(script, { script: undefined });
    assert.equal(r.ok, false, "node with an empty ${SCRIPT} opens a REPL — it must be skipped");
    assert.match(r.reason, /--script|program|REPL/, `the reason must say how to fix it: ${r.reason}`);
  });

  test("the same adapter WITH a script is launchable", () => {
    const script = { id: "script", command: "node", args: ["${SCRIPT}"] };
    assert.equal(launchable(script, { script: "test/helpers/worker.js" }).ok, true,
      "a script participant that was given its script must run");
  });

  test("a model CLI is not an interpreter and is never touched by this check", () => {
    for (const a of [
      { id: "claude-code", command: "claude", args: ["-p", "${BRIEF}", "--permission-mode", "acceptEdits"] },
      { id: "codex", command: "codex", args: ["exec", "${BRIEF}"] },
      { id: "gemini", command: "gemini", args: ["--prompt", "${BRIEF}"] },
    ]) {
      assert.equal(launchable(a, { script: undefined }).ok, true, `${a.id} must be launchable`);
    }
  });

  test("the check is exactly the ${SCRIPT}-with-no-script shape, nothing broader", () => {
    // `node` as a bare test-double command, and `node -e ""` as a valid
    // participant, both DO launch — the guard must not refuse them. It fires
    // only on an arg that names ${SCRIPT} while --script is empty. A guard that
    // reached further would refuse things that run, which is the wrong direction
    // for this class: a miss costs an approval, an over-reach costs a real run.
    assert.equal(launchable({ id: "d", command: "node", governance: "hooks" }, {}).ok, true,
      "a bare `node` participant with no ${SCRIPT} token is not the REPL trap this guards");
    assert.equal(launchable({ id: "e", command: "node", args: ["-e", ""] }, {}).ok, true,
      "`node -e ''` runs and exits — it is not a REPL");
    assert.equal(launchable({ id: "y", command: "node", args: ["${BRIEF_PATH}"] }, { script: undefined }).ok, true,
      "a token filled in at launch is not an empty program");
  });
});

describe("the supervisor's handover consults launchable — the wiring, not just the check", () => {
  // Rule 6: the defect lived in the handover, not in `launchable` alone. A unit
  // test of `launchable` stays green even if the supervisor never calls it —
  // which is exactly how the REPL got launched. This guards the wiring.
  function supervisorOver(participants, { script } = {}) {
    const seen = [];
    const log = { read: () => [], head: () => null, append: () => {} };
    const registry = new ParticipantRegistry(participants);
    const sv = new Supervisor({ log, repo: "/repo", registry, failover: [participants[0].id], script });
    sv.decide = (action, reason, extra) => seen.push({ action, reason, ...extra });
    return { sv, seen };
  }

  test("a `script`-only failover with no --script yields NO participant, and says why", () => {
    const { sv, seen } = supervisorOver([{ id: "script", command: "node", args: ["${SCRIPT}"] }], { script: undefined });
    assert.equal(sv.nextParticipant(), null,
      "the supervisor must not hand the mission to `node` with no program — that is the 30-minute REPL stall");
    const skip = seen.find((d) => d.action === "skip-participant");
    assert.ok(skip, "the skip must be recorded, not silent");
    assert.match(skip.reason, /--script|REPL/, `and it must name the fix: ${skip.reason}`);
  });

  test("the same failover WITH a --script yields the participant", () => {
    const { sv } = supervisorOver([{ id: "script", command: "node", args: ["${SCRIPT}"] }], { script: "worker.js" });
    assert.equal(sv.nextParticipant()?.id, "script",
      "given a script, the participant must run — the guard is not a blanket refusal");
  });
});
