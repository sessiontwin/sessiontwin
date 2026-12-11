/**
 * `morning fleet` on a machine with a provisioned participant user.
 *
 * MEASURED 2026-08-11: the operator provisioned `stwin-agent` (uid 502) and a
 * script-failover fleet run began abandoning with
 *
 *     Error: Cannot find module '.../worker.js'
 *     ✗ ABANDONED — script exited 1 without recording any work, 2 times
 *       running — it cannot start, so retrying cannot help
 *
 * while the file sat there world-readable. Uid 502 could not traverse a 0700
 * home to reach it, and node's loader renders EACCES-on-the-path as a missing
 * module. The operator is told, accurately and twice, to look for a file that
 * is not lost.
 *
 * The fix is not to grant the fleet the same-uid exemption the demo has. The
 * demo's exemption is legitimate precisely because it is granted to ONE program
 * that ships in this package, matched by content; a fleet worker is whatever
 * the operator's streams file names, and morning is not in a position to vouch
 * for it. So the run stops and says which user cannot read what.
 *
 * These tests inject `run`, so nothing here shells out to sudo and the result
 * does not depend on whether this machine happens to have `stwin-agent`.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { participantCanReadRepo } from "../lib/fleet.js";

/** A `sudo` that answers the way the real one does: silent, status only. */
const sudoAnswers = (status) => () => ({ status, stdout: "", stderr: "" });
const isolated = { STWIN_PARTICIPANT_USER: "stwin-agent" };

describe("a fleet does not send streams to a participant that cannot read them", () => {
  it("refuses when the participant user cannot read the repo, and names the user and the repo", () => {
    const r = participantCanReadRepo("/Users/someone/Library/repo", {
      env: isolated, run: sudoAnswers(1),
    });
    assert.equal(r.verdict, "unreadable");
    assert.equal(r.user, "stwin-agent");
    assert.match(r.reason, /stwin-agent/);
    assert.match(r.reason, /\/Users\/someone\/Library\/repo/);
    /* The refusal has to beat the message it replaces. `Cannot find module` was
     * accurate and useless; this one is only useful if it says what to do. */
    assert.match(r.reason, /Cannot find module/, "it must connect itself to the error the operator will recognise");
    assert.match(r.reason, /morning doctor/, "a refusal with no way forward is just a stop");
  });

  it("and does not name the same-uid variable, which one file alone may hand out", () => {
    /* Deliberate, and it cost the message some usefulness. The fence in
     * the-demo-runs-and-nothing-else-gets-the-exemption.test.js holds that the
     * exemption is GRANTED in exactly one place (lib/run.js) and MENTIONED in
     * exactly one other (lib/doctor.js). A refusal that printed the variable
     * would be a third site, and the next person to grep for who hands out the
     * exemption would find a fleet refusal among the answers. Routing through
     * `morning doctor` keeps one door and one sign on it. */
    const r = participantCanReadRepo("/repo", { env: isolated, run: sudoAnswers(1) });
    assert.doesNotMatch(r.reason, /STWIN_ALLOW_SAME_UID_PARTICIPANT|STWIN_PARTICIPANT_SAME_UID/);
  });

  it("proceeds when the participant user CAN read the repo — isolation is the point, not the problem", () => {
    const r = participantCanReadRepo("/srv/repo", { env: isolated, run: sudoAnswers(0) });
    assert.equal(r.verdict, "ok");
    assert.equal(r.user, "stwin-agent");
    assert.equal(r.reason, null);
  });

  it("proceeds when there is no isolated user at all", () => {
    /* Same-uid: the participant is this process, which is demonstrably reading
     * this repo already. Nothing to probe and nothing to refuse. */
    const r = participantCanReadRepo("/srv/repo", {
      env: { STWIN_PARTICIPANT_SAME_UID: "1", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" },
      run: () => { throw new Error("must not probe when there is no participant user"); },
    });
    assert.equal(r.verdict, "ok");
    assert.equal(r.user, null);
  });

  it("says UNKNOWN — never 'unreadable' — when the probe itself did not run (§38)", () => {
    /* This is the assertion that keeps the gate from becoming a nuisance. A
     * sudoers policy that declines the probe is not evidence about the
     * filesystem, and stopping an operator's fleet on a measurement that never
     * happened would be inventing the failure it claims to have found. */
    for (const [name, answer] of [
      ["sudo declined", () => ({ status: 1, stdout: "", stderr: "sudo: a password is required" })],
      ["sudo missing", () => ({ error: new Error("spawnSync sudo ENOENT"), status: null })],
      ["no answer at all", () => ({ status: null, stdout: "", stderr: "" })],
    ]) {
      const r = participantCanReadRepo("/srv/repo", { env: isolated, run: answer });
      assert.equal(r.verdict, "unknown", `${name} must be UNKNOWN, it was ${r.verdict}`);
      assert.notEqual(r.verdict, "unreadable");
      assert.match(r.reason, /could not determine/);
    }
  });

  it("and a resolver that throws is UNKNOWN too, never a silent all-clear", () => {
    /* The dangerous default: swallow the error, resolve no user, return "ok",
     * and launch into exactly the failure this function exists to prevent. */
    const r = participantCanReadRepo("/srv/repo", {
      env: {},
      resolveUser: () => { throw new Error("resolver exploded"); },
    });
    assert.equal(r.verdict, "unknown");
    assert.match(r.reason, /resolver exploded/);
  });
});
