/**
 * A STAGING FILE LEFT BEHIND WHEN THE WRITE FAILS.
 *
 * `writeLockAtomic` and `claimLockExclusive` (lib/repo-lock.js) write a staging
 * file, fsync it, and only then make it reachable under the lock name. They
 * removed the staging file when the rename/link failed, but not when the write
 * or the fsync did — a full disk, which this machine has reached. The refresh
 * path runs every cycle, for the durable lock AND the mirror inside
 * `<repo>/.stwin/`, so each failed refresh left a stray file in both places.
 *
 * The failure is injected by replacing `writeSync` / `fsyncSync` for every ESM
 * importer (`syncBuiltinESMExports`), which is what ENOSPC looks like to the
 * caller; the real thing was reproduced under `ulimit -f 0`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_LOCK_URL = `file://${join(ROOT, "lib", "repo-lock.js")}`;

/** Replace one `node:fs` function for every ESM importer, and give back a restore. */
function patchFs(name, replacement) {
  const real = fs[name];
  fs[name] = replacement(real);
  syncBuiltinESMExports();
  return () => {
    fs[name] = real;
    syncBuiltinESMExports();
  };
}

for (const failing of ["writeSync", "fsyncSync"]) {
  test(`a lock write that fails in ${failing} leaves no staging file behind`, async (t) => {
    const { writeLockAtomic, claimLockExclusive } = await import(REPO_LOCK_URL);
    const dir = mkdtempSync(join(tmpdir(), "morning-stagingleak-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const restore = patchFs(failing, () => () => {
      const e = new Error(`ENOSPC: no space left on device, ${failing}`);
      e.code = "ENOSPC";
      throw e;
    });
    let atomicThrew = false;
    let claimThrew = false;
    try {
      try { writeLockAtomic(join(dir, "watch.lock"), { pid: process.pid }); } catch (e) { atomicThrew = e?.code === "ENOSPC"; }
      try { claimLockExclusive(join(dir, "other.lock"), { pid: process.pid }); } catch (e) { claimThrew = e?.code === "ENOSPC"; }
    } finally {
      restore();
    }
    assert.equal(atomicThrew, true, "writeLockAtomic swallowed a failed write — the caller must hear it");
    assert.equal(claimThrew, true, "claimLockExclusive swallowed a failed write — the caller must hear it");
    assert.deepEqual(readdirSync(dir), [],
      `a failed lock write left files behind in the lock directory: ${readdirSync(dir).join(", ")}`);
  });
}
