/**
 * A SERVICE PATH CARRIES NO RELATIVE ENTRY (SEC-31, audit 2026-11-13).
 *
 * `renderWatchAgentPlist` and `renderSystemdUnit` copied the installing
 * shell's PATH verbatim. An empty entry, `.` or `bin` resolves against the
 * worker's cwd — their repository — so a repository-controlled `./git` or
 * `bin/claude` would run as their every cycle under launchd/systemd.
 *
 * THE OBSERVABLE: the PATH value written into the rendered plist / unit.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { renderWatchAgentPlist, renderSystemdUnit, servicePath, SERVICE_DEFAULT_PATH } from "../lib/watch.js";

const DIRTY = ":.:bin:/opt/homebrew/bin::./node_modules/.bin:/usr/bin:/opt/homebrew/bin:~/bin";
const CLEAN = "/opt/homebrew/bin:/usr/bin";
const common = { repo: "/Users/them/repo", node: "/usr/local/bin/node", cli: "/opt/morning/bin/morning.js", logPath: "/Users/them/.morning/watch/x.log", home: "/Users/them" };

function plistPath(xml) {
  const m = /<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(xml);
  assert.ok(m, `harness failure — no PATH in the plist:\n${xml}`);
  return m[1];
}

describe("SEC-31 — a service PATH carries no relative entry", () => {
  it("the launchd plist keeps only absolute PATH entries, in order, once each", () => {
    assert.equal(plistPath(renderWatchAgentPlist({ ...common, path: DIRTY })), CLEAN);
  });

  it("the systemd unit keeps only absolute PATH entries", () => {
    const unit = renderSystemdUnit({ ...common, path: DIRTY });
    const line = unit.split("\n").find((l) => /PATH=/.test(l));
    assert.ok(line, `harness failure — no PATH in the unit:\n${unit}`);
    assert.equal(line, `Environment="PATH=${CLEAN}"`);
  });

  it("a PATH with nothing absolute falls back to the launchd default, never to empty", () => {
    assert.equal(servicePath(".:bin:"), SERVICE_DEFAULT_PATH);
    assert.equal(servicePath(""), SERVICE_DEFAULT_PATH);
    assert.equal(servicePath(undefined), SERVICE_DEFAULT_PATH);
  });

  it("CONTROL — an all-absolute PATH is written unchanged", () => {
    assert.equal(plistPath(renderWatchAgentPlist({ ...common, path: "/a/b:/usr/bin:/bin" })), "/a/b:/usr/bin:/bin");
  });
});
