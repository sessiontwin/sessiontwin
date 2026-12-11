// The Keychain is asked through /usr/bin/security, never through PATH (SEC-31
// residual, audit 2026-11-13).
//
// SEC-31 cleaned the worker's PATH (absolute entries only, none inside them
// repository), but credential-store.js (and its read-only copy here, mcp/src/config.js keychainGet) still spawned `security` by bare name,
// so whatever `security` came first on PATH was handed their CLI token on every
// link (`security -i` reads the secret on stdin) and asked for it on every
// read. On macOS the real one is /usr/bin/security (SIP-protected).
//
// The test seam stays: a process whose home is NOT the account's own (HOME
// moved, or MORNING_HOME under a temp root — `isolatedHome`, the same rule
// that keeps a test off the real login keychain) still resolves `security`
// through PATH, which is how the suites that fake it work. Only a process
// running as the account itself is pinned to the system binary.
//
//   1. the account's own home: the binary is /usr/bin/security
//   2. (not darwin) the account's own home, a fake `security` first on PATH,
//      keychain forced: a read never runs the fake
//   control 3. an isolated home: the binary is `security` from PATH, and the
//      same read runs the fake — the seam the other suites use is intact
//
// SAFETY: arm 2 runs only off darwin, where there is no /usr/bin/security to
// reach, so no real keychain is ever asked. On darwin it is skipped by name:
// asking /usr/bin/security there as the account would read their real keychain.

import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, existsSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const STORE_URL = pathToFileURL(join(HERE, "..", "src", "config.js")).href;

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function fakeOnPath() {
  const dir = mkdtempSync(join(tmpdir(), "fake-security-"));
  roots.push(dir);
  const marker = join(dir, "RAN");
  const bin = join(dir, "security");
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${marker}'\nexit 44\n`);
  chmodSync(bin, 0o755);
  return { dir, marker };
}

/** Which binary a child with this HOME/MORNING_HOME would spawn. */
function binaryInChild(env) {
  const code = `const s = await import(${JSON.stringify(STORE_URL)});
process.stdout.write(s.securityBinary(process.env));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...env },
  });
  assert.equal(r.status, 0, `HARNESS: the child failed: ${r.stderr}`);
  return r.stdout;
}

/** A read in a child whose PATH is exactly the fake's directory. */
function readInChild(fake, env) {
  const code = `const s = await import(${JSON.stringify(STORE_URL)});
process.stdout.write(JSON.stringify(s.loadMorningCliToken("ws-1", process.env)));`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    env: { PATH: fake.dir, MORNING_CREDENTIAL_STORE: "keychain", ...env },
  });
}

function ownHome() {
  try { return userInfo().homedir || null; } catch { return null; }
}

describe("the Keychain is asked through the system security binary", () => {
  test("1. as the account itself, the binary is /usr/bin/security", () => {
    const home = ownHome();
    assert.ok(home, "HARNESS: this uid has no passwd home");
    assert.equal(binaryInChild({ HOME: home }), "/usr/bin/security");
  });

  test("2. as the account itself, a fake `security` first on PATH is never run", {
    skip: process.platform === "darwin" ? "darwin: the real /usr/bin/security would read their keychain" : false,
  }, () => {
    const home = ownHome();
    assert.ok(home, "HARNESS: this uid has no passwd home");
    const fake = fakeOnPath();
    const r = readInChild(fake, { HOME: home });
    assert.equal(r.status, 0, `HARNESS: the child failed: ${r.stderr}`);
    assert.equal(existsSync(fake.marker), false, "the `security` first on PATH was handed the Keychain read");
  });

  test("control 3. an isolated home still resolves the fake on PATH (the test seam)", () => {
    const fake = fakeOnPath();
    const mh = mkdtempSync(join(tmpdir(), "morning-home-"));
    roots.push(mh);
    assert.equal(binaryInChild({ HOME: mh, MORNING_HOME: mh }), "security");
    const r = readInChild(fake, { HOME: mh, MORNING_HOME: mh });
    assert.equal(r.status, 0, `HARNESS: the child failed: ${r.stderr}`);
    assert.equal(existsSync(fake.marker), true, "the fake was not asked: the seam the keychain suites rely on is gone");
  });
});
