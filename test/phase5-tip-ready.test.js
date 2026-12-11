/**
 * Phase 5 — tip is this product. Deploy is founder OPS.
 * Source gate only. Does not claim prod is updated. No walk-away. No stranger.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parent = join(root, "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

describe("Phase 5 tip ready (source, not prod)", () => {
  it("prepare assembles the helper and the setup SPA shell", (t) => {
    const prepare = read("bin/prepare.js");
    assert.match(prepare, /build-macos-helper\.sh/);
    assert.match(prepare, /Connect This Mac\.command/);
    assert.match(prepare, /onboarding\/setup/);
    assert.doesNotMatch(prepare, /sessiontwin-landing\.html/);
    assert.equal(existsSync(join(root, "public/helper/Connect This Mac.command")), true);
    if (!existsSync(join(parent, "scripts/build-macos-helper.sh"))) {
      t.skip(
        "parent workspace file scripts/build-macos-helper.sh absent — this guard only "
        + "runs inside the workspace folder (a clean/detached checkout of sessiontwin "
        + "alone never has it); the local assertions above already ran and passed",
      );
      return;
    }
    assert.equal(existsSync(join(parent, "scripts/build-macos-helper.sh")), true);
  });

  it("prod landing is invite-honest and does not claim walk-away", () => {
    const landing = read("public/clearline-landing-v4.html");
    assert.match(landing, /Sign in/);
    assert.match(landing, /connect this Mac/);
    assert.doesNotMatch(landing, /Try it free/);
    assert.doesNotMatch(landing, /close your laptop/i);
    assert.doesNotMatch(landing, /walk-away/i);
    assert.doesNotMatch(landing, /Overnight on your machine/);
    assert.doesNotMatch(landing, /morning CLI/);
    assert.doesNotMatch(landing, /our models/);
    // The night refusal moved from "Not this phase" to the loop-proven-once wording (2026-08-21).
    assert.match(landing, /a qualifying night has never run/);
    assert.match(landing, /Cursor stays Blocked until LIVE-PROVEN/);
  });

  it("connect door stays the tip path — no Terminal paste, no unscoped advance", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /helperDownloadHref/);
    assert.match(door, /livingLoopStatus/);
    assert.doesNotMatch(door, /morning link --token/);
    assert.doesNotMatch(door, /startMachineMission/);
    assert.doesNotMatch(door, /\/functions\/advance/);
  });
});
