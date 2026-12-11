/**
 * When this Mac is not Operational, WorkerShiftBanner is the product:
 * one sentence, one door. Never claims Working. Never Linked-from-prefix.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/components/os/WorkerShiftBanner.jsx"), "utf8");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

describe("WorkerShiftBanner", () => {
  it("uses companyMacState — one health language", () => {
    const body = codeOnly(src);
    assert.match(body, /companyMacState/);
    assert.match(body, /Connect this machine|Reconnect/);
    assert.doesNotMatch(body, /Put a worker on shift/);
    assert.doesNotMatch(body, /Nobody is on shift/);
  });

  it("does not claim Working", () => {
    assert.doesNotMatch(src, /Working/);
  });

  it("does not list launchd or morning watch on the office banner", () => {
    const body = codeOnly(src);
    assert.doesNotMatch(body, /launchd|launch agent|install-morning-watch/i);
    assert.doesNotMatch(body, /morning watch/);
    assert.doesNotMatch(body, /worker-shift-cmds/);
  });
});
