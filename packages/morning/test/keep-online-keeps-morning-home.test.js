/**
 * "KEEP THE COMPANY ONLINE" PUTS ON SHIFT A WORKER THAT READS THEIR LINK.
 *
 * `installLaunchdWatch` forwarded MORNING_CREDENTIAL_STORE and the two
 * same-uid names into the plist, and not MORNING_HOME. A companion run under
 * MORNING_HOME saves the link THERE (cloud.json, the file-store token); the
 * launchd worker it then installed read $HOME/.morning — a different link, or
 * none. `morning watch install` already forwards it, resolved by the one
 * resolver (bin/morning.js: `MORNING_HOME: morningHome()`); the companion now
 * does the same.
 *
 * The installer is injected, so no launchd is reached and no directory is
 * created. The MORNING_HOME string is absolute and not under a temp root, the
 * shape a real install carries (watch.js fences a temporary one at install).
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { installLaunchdWatch } from "../lib/companion.js";

const HER_STATE = "/Users/morning-keeps-home-test/.morning-elsewhere";

function capture() {
  const calls = [];
  return {
    calls,
    installer: (args) => {
      calls.push(args);
      return { ok: true, action: "installed", plist: "/nowhere/x.plist" };
    },
  };
}

describe("the launchd worker reads the link the companion saved", () => {
  it("MORNING_HOME travels into the plist env, resolved", () => {
    const c = capture();
    const r = installLaunchdWatch("/repo", {
      env: { PATH: "/x", MORNING_HOME: HER_STATE, MORNING_CREDENTIAL_STORE: "file", AWS_SECRET: "no" },
      installer: c.installer,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(c.calls.length, 1);
    assert.equal(c.calls[0].env.MORNING_HOME, HER_STATE,
      `the worker would read $HOME/.morning, not the link saved under MORNING_HOME: ${JSON.stringify(c.calls[0].env)}`);
    assert.deepEqual(c.calls[0].env, { MORNING_CREDENTIAL_STORE: "file", MORNING_HOME: HER_STATE });
  });

  it("a trailing slash is resolved, the way bin/morning.js resolves it", () => {
    const c = capture();
    installLaunchdWatch("/repo", { env: { MORNING_HOME: `${HER_STATE}/` }, installer: c.installer });
    assert.equal(c.calls[0].env.MORNING_HOME, HER_STATE);
  });

  it("a relative MORNING_HOME is refused, and nothing is installed", () => {
    const c = capture();
    const r = installLaunchdWatch("/repo", { env: { MORNING_HOME: "relative/morning" }, installer: c.installer });
    assert.equal(r.ok, false);
    assert.match(r.detail, /MORNING_HOME must be an absolute path/);
    assert.equal(c.calls.length, 0, "a worker was put on shift with a MORNING_HOME it would refuse at boot");
  });

  it("CONTROL — no MORNING_HOME, nothing is minted", () => {
    const c = capture();
    installLaunchdWatch("/repo", { env: { PATH: "/x" }, installer: c.installer });
    assert.deepEqual(c.calls[0].env, {});
  });
});
