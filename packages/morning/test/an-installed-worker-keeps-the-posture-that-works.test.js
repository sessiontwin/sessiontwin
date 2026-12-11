// `morning watch install` must not silently change the isolation posture.
//
// Measured 2026-08-21: the installer forwarded only MORNING_CREDENTIAL_STORE
// into the launchd agent's environment. An operator whose shell carries the
// same-uid pair (today the ONLY configuration in which a participant can do
// governed work — an isolated stwin-agent launch cannot append to the ledger,
// BACKLOG.md § needs-operator) installed a worker that did NOT carry it. That
// worker claims real missions and abandons every one: isolation auto-detect,
// EACCES on the ledger key, two futile launches, dead mission — at 3am.
//
// Both directions matter. Forwarding when set keeps the working posture;
// NOT minting it when absent keeps a stricter machine strict.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("an installed worker keeps the posture that works", () => {
  // The forwarding lives in bin/morning.js's install call. It is a build-time
  // property of the source (which env keys the installer may carry), so the
  // guard reads the source — the run-time half (the plist actually carrying
  // whatever `env` receives) is already pinned by the watch-install tests.
  const src = readFileSync(join(ROOT, "bin", "morning.js"), "utf8");

  test("the installer forwards STWIN_ALLOW_SAME_UID_PARTICIPANT when the shell has it", () => {
    assert.match(
      src,
      /STWIN_ALLOW_SAME_UID_PARTICIPANT:\s*process\.env\.STWIN_ALLOW_SAME_UID_PARTICIPANT/,
      "the launchd agent must inherit the operator's accepted posture, or every claimed mission dies at 3am",
    );
  });

  test("…and STWIN_PARTICIPANT_SAME_UID with it — permission and selection travel together", () => {
    assert.match(src, /STWIN_PARTICIPANT_SAME_UID:\s*process\.env\.STWIN_PARTICIPANT_SAME_UID/);
  });

  test("both are conditional on the installing shell — never minted unconditionally", () => {
    // An unconditional `STWIN_ALLOW_SAME_UID_PARTICIPANT: "1"` would switch
    // every machine to same-uid at install time, including one whose operator
    // provisioned real isolation and never opted in. The forwarding must be
    // guarded by a presence check on process.env.
    assert.match(
      src,
      /process\.env\.STWIN_ALLOW_SAME_UID_PARTICIPANT\s*\?\s*\{\s*STWIN_ALLOW_SAME_UID_PARTICIPANT/,
      "forwarding must be presence-gated, not minted",
    );
    assert.doesNotMatch(
      src,
      /STWIN_ALLOW_SAME_UID_PARTICIPANT:\s*"1"/,
      "the installer must never hardcode the escape hatch",
    );
  });
});
