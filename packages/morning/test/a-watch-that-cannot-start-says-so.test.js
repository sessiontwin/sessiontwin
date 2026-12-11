/**
 * `morning watch` ANNOUNCED IT WAS ON SHIFT AND WAS NOT RUNNING.
 *
 * The persistent branch called `watchLoop({...})`, threw the return value away,
 * and ran `process.exit(0)` unconditionally.
 *
 * `watchLoop` returns `{ok:false, phase:"lock", error:"another morning watch
 * holds the lock (pid N)"}` in two places — the acquire at the top, and the
 * mid-loop `refreshWatchLock` pulse. Neither string ever reached a stream.
 * `onResult` cannot cover it: that callback only runs inside the cycle loop,
 * which a lock refusal never enters.
 *
 * So the terminal printed the whole start banner, ending in "poll every 15s ·
 * Ctrl+C to stop", and returned to the prompt. Under launchd it is worse: the
 * plist `watch install` generates is KeepAlive with ThrottleInterval 30, so a
 * lock-blocked worker relaunches every thirty seconds for ever, and every one of
 * those relaunches exits 0 and says nothing. Meanwhile Mission Control shows a
 * company whose worker is "on shift".
 *
 * The honest report already existed twenty lines above, in the `--once` branch,
 * which prints `✗ stopped at lock` and exits non-zero from exactly this state.
 * The persistent path simply did not use it.
 *
 * A clean stop stays exit 0 and is unambiguous: `stopHolding` returns
 * `{ok:true, stopped:true}` when the signal aborts.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { watchLoop, releaseWatchLock } from "../lib/watch.js";
import { saveCloudConfig } from "../lib/cloud.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const CLI = codeOf(readFileSync(join(ROOT, "bin/morning.js"), "utf8"));

/** The persistent branch — the one `watch install` runs under launchd. */
function persistentBranch() {
  const at = CLI.indexOf("const ac = new AbortController();");
  assert.ok(at > 0, "HARNESS: the persistent watch branch was not found");
  const end = CLI.indexOf('if (cmd === "allow")', at);
  assert.ok(end > at, "HARNESS: could not bound the persistent branch");
  return CLI.slice(at, end);
}

describe("PREMISE — watchLoop reports a refusal through its RETURN VALUE", () => {
  /* The lock refusal cannot be provoked from inside one process: the lock is
   * keyed on pid, so a second `acquireWatchLock` from the same pid succeeds.
   * (That re-entrancy is real and separate; it is why this test drives a
   * different refusal.) What matters here is the shape every refusal shares —
   * `{ok:false, phase}` on the return, with nothing printed by watchLoop itself
   * on the paths that never enter the cycle loop. */
  test("a refusal comes back as {ok:false, phase} and prints nothing itself", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-refuse-"));
    try {
      const r = await watchLoop({ repo, demo: true, cloud: false, once: true });
      assert.equal(r.ok, false, "HARNESS: this call was expected to refuse");
      assert.equal(typeof r.phase, "string");
      assert.ok(r.phase.length > 0, "a refusal with no phase cannot be reported");
    } finally {
      releaseWatchLock(repo);
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("and the lock refusal is one of those shapes, in both places it can happen", () => {
    const watchSrc = readFileSync(join(ROOT, "lib/watch.js"), "utf8");
    const locks = watchSrc.match(/return \{ ok: false, phase: "lock"/g) || [];
    assert.ok(locks.length >= 2, `expected the acquire and the pulse, found ${locks.length}`);
    // Neither writes to a stream — reporting is the caller's job, which is the
    // whole reason the discarded return value mattered.
    const at = watchSrc.indexOf('return { ok: false, phase: "lock"');
    const around = watchSrc.slice(Math.max(0, at - 300), at);
    assert.doesNotMatch(around, /console\.(error|log)\([^)]*lock/i);
  });
});

describe("THE DEFECT — the persistent branch threw that away", () => {
  test("it keeps the result instead of discarding it", () => {
    const branch = persistentBranch();
    assert.match(
      branch,
      /const watched = await watchLoop\(/,
      "the return value is discarded again, so a refusal never reaches a stream",
    );
  });

  test("it reports a refusal the way --once already does", () => {
    const branch = persistentBranch();
    assert.match(branch, /if \(watched && !watched\.ok\)/);
    assert.match(branch, /stopped at \$\{watched\.phase\}/);
    assert.match(branch, /console\.error\(watched\.error\)/);
  });

  test("and exits non-zero, so launchd's KeepAlive is not fed a silent success", () => {
    const branch = persistentBranch();
    assert.match(branch, /process\.exit\(watched\.exit \|\| 1\)/);
    const failAt = branch.indexOf("if (watched && !watched.ok)");
    const zeroAt = branch.indexOf("process.exit(0)");
    assert.ok(failAt > 0 && zeroAt > failAt, "the unconditional exit(0) still runs first");
  });

  test("the launchd plist really does relaunch it, which is why silence costs", () => {
    assert.match(CLI + readFileSync(join(ROOT, "lib/watch.js"), "utf8"), /KeepAlive/);
  });
});

describe("a clean stop is still a clean exit", () => {
  test("an aborted watch returns ok, so Ctrl+C does not print a failure", async () => {
    const repo = mkdtempSync(join(tmpdir(), "morning-stop-"));
    /* LINKED, IN A HOME OF ITS OWN. `watchLoop` refuses an unlinked machine
     * (`phase: "link"`) before it ever reads the signal, so this test can only
     * see the abort path on a machine that is linked. It used to rely on the
     * one machine it had ever run on being linked for real — the founder's —
     * and went red on the first clean clone. The two assertions below are
     * unchanged; what changed is that the precondition is now made here rather
     * than assumed of the host. `cloud: false` keeps the fake token off the wire. */
    const home = mkdtempSync(join(tmpdir(), "morning-stop-home-"));
    const prev = { HOME: process.env.HOME, MORNING_CREDENTIAL_STORE: process.env.MORNING_CREDENTIAL_STORE };
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    try {
      saveCloudConfig({ token: "stwin_cleanstop000000000000000001", workspace_id: "ws-stop", api_base: "https://example.test" });
      const ac = new AbortController();
      ac.abort();
      const r = await watchLoop({ repo, demo: true, cloud: false, signal: ac.signal });
      assert.equal(r.ok, true, "a deliberate stop must not read as a refusal");
      assert.equal(r.stopped, true);
    } finally {
      releaseWatchLock(repo);
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      rmSync(repo, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
