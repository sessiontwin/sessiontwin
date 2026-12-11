// `security` can wait for a human. An unattended night cannot.
//
// The CLI token is stored in the macOS Keychain, via `spawnSync("security", …)`
// with no timeout. That is fine until `security` decides to ask permission: a
// locked keychain, or an item whose ACL no longer matches the calling binary, puts
// up a GUI authorization dialog and blocks until somebody clicks it. `spawnSync`
// blocks with it, forever.
//
// On the product's own headline use — close the laptop, `morning watch` keeps
// working — that is not a slow path. It is a freeze with no message, no ledger
// entry and no timeout, and the operator finds it in the morning having done
// nothing all night. It is the exact failure this runtime exists to make
// impossible, sitting in the credential layer.
//
// Found 2026-08-10 the way these things usually are: the suite wedged, and two
// `security add-generic-password` processes had been stuck for minutes.
//
// The fix bounds the call. The file store (0600, already the documented
// non-macOS path) is the fallback, so the credential layer degrades instead of
// stopping. This test proves the bound by putting a `security` on PATH that never
// returns, and asserting the call comes back anyway — a plain unit test cannot
// distinguish "fast because the keychain was quick" from "fast because it is
// bounded", so the fake has to actually hang.

import { test, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync, readdirSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { storeCliToken, loadCliToken, fileSecretPath } from "../lib/credential-store.js";

const isDarwin = process.platform === "darwin";
/**
 * WHAT THIS GUARD CAN AND CANNOT DO — measured 2026-08-10, not assumed.
 *
 * Removing `timeout: KEYCHAIN_TIMEOUT_MS` from `security()` does NOT turn this
 * file red. It wedges it. `spawnSync` blocks the thread for the fake's full
 * 300s per call, so the `elapsed < 15_000` assertion below is never reached —
 * and, because the thread is blocked, `node --test`'s own per-test `timeout`
 * option cannot fire either (it needs the event loop). Both were tried: the
 * full suite was still running with nothing reported when it was killed at 10
 * minutes, twice.
 *
 * So the honest statement is: this guard proves the bound is PRESENT and
 * working (the run completes in seconds and falls back to the file store), and
 * it detects the bound's removal only by hanging. There is no test-level
 * mechanism that can bound a synchronous `spawnSync` — the `timeout` option on
 * the call itself is the only one, which is exactly why it must never be
 * removed from `security()`.
 */
let sandbox;
let savedPath;
let savedHome;

before(() => {
  sandbox = mkdtempSync(join(tmpdir(), "morning-keychain-"));
  // A `security` that never answers — precisely the authorization-prompt case.
  // `exec`: the process a bound kills must be the one that hangs. A plain
  // `sleep` under sh outlives the SIGKILLed shell (see the last test).
  const fake = join(sandbox, "security");
  writeFileSync(fake, "#!/bin/sh\nexec sleep 300\n");
  chmodSync(fake, 0o755);
  savedPath = process.env.PATH;
  savedHome = process.env.HOME;
  process.env.PATH = `${sandbox}:${savedPath}`;
  process.env.HOME = sandbox; // keep ~/.morning out of it
});

after(() => {
  process.env.PATH = savedPath;
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(sandbox, { recursive: true, force: true });
});

describe("a hung keychain cannot wedge the night", () => {
  test("storeCliToken returns even when `security` never does", { skip: !isDarwin }, () => {
    const started = Date.now();
    const r = storeCliToken("ws-hang", "stwin_test_token", {
      ...process.env,
      MORNING_CREDENTIAL_STORE: "keychain",
    });
    const elapsed = Date.now() - started;

    // Two `security` calls happen (delete, then add), each bounded at 2s.
    assert.ok(elapsed < 15_000, `took ${elapsed}ms — the keychain call is not bounded`);
    assert.equal(r.ok, true, "the token must still be stored somewhere");
    assert.equal(r.store, "file", "a keychain that will not answer must fall back to the file store");
  });

  test("the fallback really wrote a file, and it is readable", { skip: !isDarwin }, () => {
    assert.ok(existsSync(fileSecretPath("ws-hang")), "no file secret was written");
    const got = loadCliToken("ws-hang", { ...process.env, MORNING_CREDENTIAL_STORE: "file" });
    assert.equal(got, "stwin_test_token");
  });

  test("loadCliToken also returns when `security` hangs", { skip: !isDarwin }, () => {
    const started = Date.now();
    // keychain mode: the keychain read times out, then the file store answers.
    const got = loadCliToken("ws-hang", { ...process.env, MORNING_CREDENTIAL_STORE: "keychain" });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 15_000, `took ${elapsed}ms — the keychain read is not bounded`);
    assert.equal(got, "stwin_test_token", "the file fallback must still answer");
  });

  test("the fake `security` really does hang — otherwise this suite proves nothing", () => {
    // Guards the guard (CLAUDE.md rule 4: name the observable). If PATH lookup
    // silently missed the fake, every assertion above would pass for the wrong
    // reason and the bound would be untested.
    const started = Date.now();
    const r = spawnSync("security", ["find-generic-password"], { timeout: 1500, killSignal: "SIGKILL" });
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 1000, `fake security returned in ${elapsed}ms — PATH shadowing did not take`);
    assert.notEqual(r.status, 0, "the fake must not report success");
  });

  // B5, 2026-10-31. The fake used to be `sleep 300` under /bin/sh. The bounded
  // spawn SIGKILLs the shell, and the shell's `sleep` child was orphaned: it
  // outlived this file and the whole suite for five minutes, and a verifier saw
  // it as an unexplained leftover ("sleep 106s") from an earlier suite. A test
  // may not leave a process outside its own tree (stwin/CLAUDE.md rule 8). The
  // fake now `exec`s, so the process the bound kills IS the one that hangs.
  //
  // THE OBSERVABLE: a process whose working directory is this sandbox, after
  // the bounded spawn returned.
  //   broken   one is still running (the orphaned `sleep`)
  //   healthy  none is
  test("the fake that hangs leaves nothing running once the bound kills it", { skip: !existsSync("/proc/self/cwd") && "needs /proc to see a process's working directory" }, () => {
    const started = Date.now();
    const r = spawnSync("security", ["find-generic-password"], { cwd: sandbox, timeout: 1500, killSignal: "SIGKILL" });
    const elapsed = Date.now() - started;
    // It ran, and it hung until the bound killed it (rule 5): otherwise "nothing
    // left running" would pass for a fake that never started.
    assert.ok(elapsed >= 1000, `fake security returned in ${elapsed}ms — it did not run, or did not hang`);
    assert.equal(r.signal, "SIGKILL", `the bound did not kill the fake: status ${r.status}, signal ${r.signal}`);
    const inSandbox = () => readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((pid) => {
      try { return readlinkSync(`/proc/${pid}/cwd`) === sandbox; } catch { return false; }
    });
    let left = inSandbox();
    for (let i = 0; i < 20 && left.length; i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      left = inSandbox();
    }
    for (const pid of left) { try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ } }
    assert.deepEqual(left, [], `the killed fake left process(es) ${left.join(", ")} running in ${sandbox}`);
  });
});
