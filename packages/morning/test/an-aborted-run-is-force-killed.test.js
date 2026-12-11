// An aborted run is force-killed when it cannot honour SIGTERM.
//
// runMission aborts a run when its lease is lost, on Ctrl+C, on watch stop.
// stwinAsync sends SIGTERM, then promised a SIGKILL three seconds later "if
// child ignores SIGTERM" — guarded by `!child.killed`. But `child.killed` is
// true the moment SIGTERM is SENT, not when the child dies, so the fallback
// could never fire. A stwin blocked in a spawnSync verifier (default budget ten
// minutes) cannot run its own SIGTERM handler, and kept running after morning
// had decided to stop — possibly after another Mac claimed the mission. Audit
// F219.
//
// The fake stwin below does what bin/stwin.js does (installs a SIGTERM
// handler) and then blocks its event loop the way a spawnSync'd predicate does.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { stwinAsync } from "../lib/stwin.js";

const BLOCK_MS = 8000;
let dir;
let fakeBin;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "morning-abort-"));
  fakeBin = join(dir, "stwin.js");
  writeFileSync(fakeBin, [
    'process.on("SIGTERM", () => process.exit(130));',
    `const until = Date.now() + ${BLOCK_MS};`,
    "const sab = new Int32Array(new SharedArrayBuffer(4));",
    "while (Date.now() < until) Atomics.wait(sab, 0, 0, 100);",
    "process.exit(0);",
  ].join("\n"));
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("an aborted child that cannot honour SIGTERM is SIGKILLed within ~3 s", async () => {
  const ac = new AbortController();
  const t0 = Date.now();
  const p = stwinAsync(["run"], { repo: dir, inherit: false, signal: ac.signal, bin: fakeBin });
  setTimeout(() => ac.abort(), 300);
  const r = await p;
  const took = Date.now() - t0;
  assert.equal(r.aborted, true);
  assert.equal(r.ok, false);
  assert.ok(took < 6000, `abort took ${took} ms — the SIGKILL fallback never fired`);
});

test("a child that could not be spawned resolves as a failure instead of crashing", async () => {
  const r = await stwinAsync(["run"], { repo: join(dir, "does-not-exist"), inherit: false, bin: fakeBin });
  assert.equal(r.ok, false);
  assert.match(r.stderr, /ENOENT|spawn/i);
});
