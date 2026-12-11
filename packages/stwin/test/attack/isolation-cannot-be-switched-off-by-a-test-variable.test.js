// `NODE_TEST_CONTEXT` is not a credential.
//
// `sameUidParticipantAllowed()` used to end with:
//
//     if (env.NODE_TEST_CONTEXT) return true;   // "node:test sets it; production never does"
//
// accepting any value at all. The comment's claim is about what production
// *usually* does, which is not a property of the system — `NODE_TEST_CONTEXT` is an
// ordinary environment variable, and anything able to set it in the runtime's
// environment (a wrapper script, a CI image, a launcher, an operator pasting a
// command) switched participant isolation off. `isolationRequired()` reads this, so
// the participant then launches under the operator's own uid, with
// `~/.stwin/keys/ledger-hmac` and `~/.morning/cloud.json` readable by absolute path.
//
// It composes with the ledger, which is what makes it more than untidy: `log.js`
// documents that keyed head authentication does NOT defend against a same-uid
// participant that can read the key. This variable manufactured that participant.
// The twin shortcut in `log.js` was removed the same day (see
// `a-ledger-key-cannot-be-switched-off.test.js`), and this is its other half.
//
// The opt-out still exists — 40 tests genuinely launch participants and this host
// has no provisioned `stwin-agent` — but it moved somewhere a reader can find it:
// `package.json`'s test script sets `STWIN_ALLOW_SAME_UID_PARTICIPANT=1`, and
// `test/helpers/env.js` forwards it to spawned CLIs. That is the whole fix: not
// fewer escape hatches, but no *hidden* ones.
//
// Found by adversarial audit 2026-08-09.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  sameUidParticipantAllowed,
  isolationRequired,
} from "../../src/participant-isolate.js";

/** Env with every relevant STWIN_* removed, so each case states its own inputs. */
function bare(extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("STWIN_")),
  );
  delete env.NODE_TEST_CONTEXT;
  return { ...env, ...extra };
}

describe("isolation cannot be switched off by a test-harness variable", () => {
  test("NODE_TEST_CONTEXT does not allow same-uid participants, at any value", () => {
    for (const v of ["1", "0", "false", "true", "yes", "", "child-v8", "anything"]) {
      assert.equal(
        sameUidParticipantAllowed(bare({ NODE_TEST_CONTEXT: v })),
        false,
        `NODE_TEST_CONTEXT=${JSON.stringify(v)} switched isolation off`,
      );
    }
  });

  test("this process really is a node:test child — so the bypass would have fired", () => {
    // Guards the guard: if node ever stops setting this, the test above proves
    // nothing and should be revisited rather than silently passing forever.
    assert.ok(
      process.env.NODE_TEST_CONTEXT,
      "NODE_TEST_CONTEXT is unset in a node:test run — this suite's premise changed",
    );
  });

  test("isolation stays required when only NODE_TEST_CONTEXT is set", () => {
    assert.equal(isolationRequired(bare({ NODE_TEST_CONTEXT: "1" })), true);
  });

  test("only the explicit operator opt-out is honoured", () => {
    for (const v of ["1", "true", "yes"]) {
      assert.equal(sameUidParticipantAllowed(bare({ STWIN_ALLOW_SAME_UID_PARTICIPANT: v })), true);
    }
    for (const v of ["0", "false", "no", "", "TRUE", " 1", "maybe"]) {
      assert.equal(
        sameUidParticipantAllowed(bare({ STWIN_ALLOW_SAME_UID_PARTICIPANT: v })),
        false,
        `${JSON.stringify(v)} was treated as consent`,
      );
    }
  });

  test("a bare environment is fail-closed", () => {
    assert.equal(sameUidParticipantAllowed(bare()), false);
    assert.equal(isolationRequired(bare()), true);
  });

  test("the opt-out this suite runs under is declared in package.json, not inferred", () => {
    // If someone removes it from the test script, 40 participant-launching tests
    // start failing and this names the reason immediately.
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    assert.match(
      pkg.scripts.test,
      /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/,
      "the suite's isolation opt-out must be visible in the test script, not hidden in a magic env var",
    );
  });
});

