/**
 * Wave 3 / S3 — cutover must not default SAME_UID.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."); // sessiontwin/supabase
const MONOREPO = join(ROOT, "..", "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

describe("Wave 3 isolation cutover", () => {
  it("cutover-morning defaults to stwin-agent without SAME_UID unless opted in", () => {
    const src = read("scripts/cutover-morning.mjs");
    assert.match(src, /STWIN_PARTICIPANT_USER=stwin-agent/);
    assert.match(src, /--allow-same-uid/);
    assert.match(src, /const allowSameUid/);
    const pushAt = src.indexOf("serviceLines.push(`STWIN_ALLOW_SAME_UID_PARTICIPANT=1`)");
    assert.ok(pushAt > 0, "opt-in push must exist");
    const beforePush = src.slice(0, pushAt);
    assert.match(beforePush, /if \(allowSameUid\)/);
    // The only assignment to the allow flag in the written env must be behind allowSameUid.
    const writes = [...src.matchAll(/STWIN_ALLOW_SAME_UID_PARTICIPANT=1/g)];
    assert.ok(writes.length >= 1);
    for (const m of writes) {
      const window = src.slice(Math.max(0, m.index - 120), m.index + 40);
      // Comments mentioning the flag are fine; executable writes must be gated.
      if (window.includes("serviceLines.push") || window.includes("writeFileSync")) {
        assert.match(window, /allowSameUid|if \(allowSameUid\)/);
      }
    }
  });

  it("reset-live-ledger prefers shipped hooks + PATH stwin", () => {
    const src = read("scripts/reset-live-ledger.mjs");
    assert.match(src, /shippedHooks/);
    assert.match(src, /spawnSync\("which", \["stwin"\]/);
    assert.doesNotMatch(src, /v22\.22\.0/);
  });

  it("cutover reports isolation; inject script must not invent SAME_UID", () => {
    const injectPath = join(MONOREPO, "scripts/inject-sessiontwin-service-env.mjs");
    if (existsSync(injectPath)) {
      const inject = readFileSync(injectPath, "utf8");
      assert.doesNotMatch(inject, /STWIN_ALLOW_SAME_UID_PARTICIPANT/);
      assert.doesNotMatch(inject, /SAME_UID/);
    }
    const src = read("scripts/cutover-morning.mjs");
    assert.match(src, /Isolation:/);
    assert.match(src, /STWIN_PARTICIPANT_USER=stwin-agent/);
    assert.match(src, /Does NOT write STWIN_ALLOW_SAME_UID_PARTICIPANT unless/);
    assert.match(src, /if \(allowSameUid\)/);
  });
});
