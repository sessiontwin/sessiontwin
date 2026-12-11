/**
 * A REQUEST TO SKIP ISOLATION CANNOT BUY A LAUNCH.
 *
 * `STWIN_PARTICIPANT_SAME_UID=1` was added because ALLOW was not enough.
 * Measured 2026-08-11 on a machine that had just provisioned `stwin-agent`:
 * `morning demo` — the scripted participant that ships inside the morning
 * package, explicitly allowed same-uid — broke. ALLOW only PERMITS same-uid;
 * auto-detect still selected the isolated user, the participant launched as
 * uid 502, and uid 502 could not traverse the operator's home. Node reported
 * that as `Cannot find module`, which is a permission failure wearing a
 * stranger's face.
 *
 * The new variable suppresses DETECTION. It must never suppress the
 * REQUIREMENT — otherwise a one-word environment variable would be a bypass of
 * the boundary this whole module exists to hold. That is the only property
 * worth testing here, and it is tested from both directions:
 *
 *   · asking, with isolation required → the launch is REFUSED, not granted
 *   · asking, with same-uid already allowed → same-uid, which ALLOW alone
 *     already decided
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  resolveConfiguredParticipantUser,
  participantIsolationStatus,
  sameUidParticipantAllowed,
} from "../../src/participant-isolate.js";

/** A host where `stwin-agent` exists and sudo works — the provisioned case. */
const provisioned = { run: () => ({ status: 0, stdout: "502\n", stderr: "" }) };

describe("asking to run as the Runtime user", () => {
  it("suppresses auto-detection, and only that", () => {
    assert.deepEqual(
      resolveConfiguredParticipantUser({}, provisioned),
      { user: "stwin-agent", source: "auto" },
      "fixture is not a provisioned host",
    );
    assert.deepEqual(
      resolveConfiguredParticipantUser({ STWIN_PARTICIPANT_SAME_UID: "1" }, provisioned),
      { user: null, source: "none" },
    );
  });

  it("never outranks an explicit participant user", () => {
    // An operator who named a user meant it. The request is a fallback
    // preference, not an override.
    assert.deepEqual(
      resolveConfiguredParticipantUser(
        { STWIN_PARTICIPANT_SAME_UID: "1", STWIN_PARTICIPANT_USER: "someone-else" },
        provisioned,
      ),
      { user: "someone-else", source: "env" },
    );
  });

  it("only 1/true/yes count — a stray value is not consent", () => {
    for (const v of ["0", "false", "no", "", "maybe", "TRUE ", undefined]) {
      const out = resolveConfiguredParticipantUser({ STWIN_PARTICIPANT_SAME_UID: v }, provisioned);
      assert.equal(out.source, "auto", `"${v}" was read as a request`);
    }
  });
});

describe("and it cannot turn a refusal into a launch", () => {
  it("THE PROPERTY: asking, with isolation required, is REFUSED", () => {
    const env = { STWIN_PARTICIPANT_SAME_UID: "1" };   // ALLOW deliberately absent
    assert.equal(sameUidParticipantAllowed(env), false, "the fixture allows same-uid by accident");

    const status = participantIsolationStatus(env, provisioned);
    assert.equal(status.require, true, "isolation stopped being required by default");
    assert.equal(status.participant_user, null);
    assert.equal(
      status.status, "incomplete",
      "asking to skip detection produced a COMPLETE isolation status — the flag became a bypass",
    );
  });

  it("with same-uid already allowed, it yields what ALLOW already decided", () => {
    const env = { STWIN_PARTICIPANT_SAME_UID: "1", STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" };
    const status = participantIsolationStatus(env, provisioned);
    assert.equal(status.require, false);
    assert.equal(status.same_os_user, true);
    assert.equal(status.participant_user, null);
  });

  it("and on a provisioned host, NOT asking still isolates", () => {
    // The default must not move. This is the case that protects every real
    // mission on the founder's machine.
    const status = participantIsolationStatus({}, provisioned);
    assert.equal(status.participant_user, "stwin-agent");
    assert.equal(status.user_source, "auto");
    assert.equal(status.same_os_user, false);
  });
});
