// Two streams cannot hold what only one may hold.
//
// The lease layer sat beside a ledger with fencing tokens, a staged-file lock
// and a post-write hash check — and had none of it. Every operation was
// read → mutate → write with nothing making the sequence atomic. Measured with
// six concurrent processes over eight runs, the write cap was violated in every
// run (up to six writers where the cap is two) and the merge lane — what
// serialises promotion into the real repository — was granted to two streams in
// three of eight. It survived only because one process ran every stream
// synchronously. A second `stwin fleet` on the same repo was all it took.
//
// These tests spawn real processes, because the defect does not exist in one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { loadLeases, saveLeases, resetActiveLeases, acquireWriteLease } from "../../src/fleet/leases.js";

const LEASES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "fleet", "leases.js");
const MAX_WRITERS = 2;

function fleetDir() {
  const d = mkdtempSync(join(tmpdir(), "stwin-leases-"));
  return { dir: join(d, "fleet"), root: d };
}

test("six processes racing for the leases respect the cap and the merge lane", async () => {
  const { dir, root } = fleetDir();
  try {
    mkdirSync(dir, { recursive: true });
    const worker = join(root, "worker.mjs");
    writeFileSync(worker, `
      const m = await import(${JSON.stringify(`file://${LEASES}`)});
      const [dir, me] = process.argv.slice(2);
      const merge = m.acquireMergeLane(dir, me);
      const write = m.acquireWriteLease(dir, me, "src/area-" + me);
      console.log(JSON.stringify({ merge: merge.ok, write: write.ok }));
    `);

    // They must run AT THE SAME TIME. Spawning them one after another proves
    // nothing: the first version of this test used execFileSync and passed
    // against the very code it was written to catch, because a sequence of
    // processes never races. `spawn` + await-all is the whole point.
    const results = await Promise.all(
      ["s1", "s2", "s3", "s4", "s5", "s6"].map((me) => new Promise((resolve, reject) => {
        const p = spawn(process.execPath, [worker, dir, me], { stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        p.stdout.on("data", (d) => { out += d; });
        p.on("error", reject);
        p.on("close", () => {
          try { resolve(JSON.parse(out)); } catch { resolve({ merge: false, write: false }); }
        });
      })),
    );

    const merges = results.filter((r) => r.merge).length;
    const writes = results.filter((r) => r.write).length;
    assert.equal(merges, 1, `the merge lane has depth 1; it was granted ${merges} times`);
    assert.ok(writes <= MAX_WRITERS, `the write cap is ${MAX_WRITERS}; ${writes} leases were granted`);

    const active = loadLeases(dir).writers.filter((w) => !w.released);
    assert.ok(active.length <= MAX_WRITERS,
      `the file records ${active.length} active writers, above the cap of ${MAX_WRITERS}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a torn leases file is named, and the recovery path survives it", () => {
  const { dir, root } = fleetDir();
  try {
    mkdirSync(dir, { recursive: true });
    saveLeases(dir, { writers: [], merge: { locked: false, holder: null } });
    // Exactly what a kill -9 mid-write leaves behind.
    writeFileSync(join(dir, "leases.json"), '{"writers":[{"stream_key":"s1","tok');

    assert.throws(() => loadLeases(dir), (err) => {
      assert.equal(err.code, "LEASES_CORRUPT", "a torn file must be named, not surfaced as a bare SyntaxError");
      assert.match(err.message, /torn by an interrupted write/);
      return true;
    });

    // The recovery path must survive the thing it recovers from.
    resetActiveLeases(dir);
    const state = loadLeases(dir);
    assert.deepEqual(state.writers, []);
    assert.equal(state.merge.locked, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the leases file is never left half-written", () => {
  const { dir, root } = fleetDir();
  try {
    mkdirSync(dir, { recursive: true });
    acquireWriteLease(dir, "s1", "src/a");
    const raw = readFileSync(join(dir, "leases.json"), "utf8");
    assert.doesNotThrow(() => JSON.parse(raw), "a lease write must land whole or not at all");
    // No temp file may be left behind beside it.
    const leftovers = execFileSync("ls", [dir], { encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], `temp files were left behind: ${leftovers.join(", ")}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
