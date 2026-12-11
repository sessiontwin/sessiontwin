/**
 * "UNREADABLE" WHEN THE FILE WAS SIMPLY GIVEN BACK.
 *
 * `acquireManagementLease` (lib/watch.js) refuses a lease file that exists and
 * names no pid, by name, and tells the operator to remove it by hand. It decided
 * "exists" from one read of the file and "names no pid" from a SECOND read. When
 * the holder released the lease between the two reads — the ordinary shape of
 * two workers sharing one workspace, each taking and giving back the lease every
 * tick — the first read held a valid record, the second got ENOENT, and the
 * worker was told the lease was "unreadable (no pid in it)" and to delete a file
 * that was not there. Measured by the 2026-09-24 audit: 3 processes looping
 * acquire/release for 8s, 2 such refusals, and the lock directory empty
 * afterwards. `acquireRepoLock` never had this shape because it parses the same
 * bytes it assessed; the fix is that the lease does too.
 *
 * The race is injected deterministically: the lease file is unlinked right
 * after the first read returns, which is exactly what `releaseManagementLease`
 * does from another process.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WATCH_URL = `file://${join(ROOT, "lib", "watch.js")}`;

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

function sandboxHome(t) {
  const home = mkdtempSync(join(tmpdir(), "morning-leasegone-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = realHome;
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}

/** A pid that is certainly not running: a child that has already exited. */
function deadPid() {
  const r = spawnSync(process.execPath, ["-e", ""]);
  return r.pid;
}

/**
 * Write a valid lease naming `holderPid`, then acquire — with the holder giving
 * the lease back the instant after this process first reads it.
 */
async function acquireWhileHolderReleases(ws, holderPid) {
  const { acquireManagementLease, managementLeasePath } = await import(WATCH_URL);
  const p = managementLeasePath(ws);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ pid: holderPid, workspace_id: ws, acquired_at: new Date().toISOString() })}\n`);

  let released = false;
  const restore = patchFs("readFileSync", (real) => function (path, ...rest) {
    const out = real.call(this, path, ...rest);
    if (!released && String(path) === p) {
      released = true;
      fs.unlinkSync(p); // the holder's releaseManagementLease, landing between our two looks
    }
    return out;
  });
  try {
    const r = acquireManagementLease(ws);
    return { r, released, p };
  } finally {
    restore();
  }
}

test("a lease given back between two reads is never called unreadable (dead holder: it is taken)", async (t) => {
  sandboxHome(t);
  const { releaseManagementLease } = await import(WATCH_URL);
  const { r, released, p } = await acquireWhileHolderReleases("ws-gone-dead", deadPid());
  assert.equal(released, true, "the injected release never fired — this test measured nothing");
  assert.doesNotMatch(String(r.error || ""), /unreadable/,
    `a lease file that was released mid-read was reported as corrupt: ${r.error}`);
  assert.equal(r.ok, true, `the lease was free and was not taken: ${r.error}`);
  assert.equal(existsSync(p), true, "the lease was granted but no lease file names its holder");
  releaseManagementLease("ws-gone-dead");
});

test("a lease given back between two reads is never called unreadable (live holder: named, not 'remove by hand')", async (t) => {
  sandboxHome(t);
  const { releaseManagementLease } = await import(WATCH_URL);
  // process.ppid is the test runner: alive for the whole test, and not us.
  const { r, released } = await acquireWhileHolderReleases("ws-gone-live", process.ppid);
  assert.equal(released, true, "the injected release never fired — this test measured nothing");
  assert.doesNotMatch(String(r.error || ""), /unreadable|remove it by hand/,
    `the operator was told to delete a lease file that does not exist: ${r.error}`);
  if (!r.ok) {
    assert.match(String(r.error), new RegExp(`another worker drives the management tick \\(pid ${process.ppid}\\)`),
      `a refusal must name the holder whose record was read: ${r.error}`);
  } else {
    releaseManagementLease("ws-gone-live");
  }
});

test("a management lease that really names no pid is still refused by name (the guard did not move)", async (t) => {
  sandboxHome(t);
  const { acquireManagementLease, managementLeasePath } = await import(WATCH_URL);
  const p = managementLeasePath("ws-torn");
  mkdirSync(dirname(p), { recursive: true });
  for (const bytes of ["", '{"pid":', "\n", "{}"]) {
    writeFileSync(p, bytes);
    const r = acquireManagementLease("ws-torn");
    assert.equal(r.ok, false, `a lease holding ${JSON.stringify(bytes)} was taken over`);
    assert.match(String(r.error), /unreadable \(no pid in it\)/, `and it said: ${r.error}`);
    assert.equal(existsSync(p), true, `the lease holding ${JSON.stringify(bytes)} was unlinked`);
  }
});
