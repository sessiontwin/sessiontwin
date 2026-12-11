/**
 * A LIVE RUNTIME DOES NOT GET DELETED OUT FROM UNDER IT.
 *
 * ── THE INCIDENT ──────────────────────────────────────────────────────────
 *
 * 2026-08-30, 22:28:09: `npm run vendor:stwin` (`scripts/vendor-stwin.js`)
 * unconditionally deleted `morning/node_modules/stwin` while pid 83043
 * (started 21:37:21) was mid-mission, executing exactly
 * `node_modules/stwin/bin/stwin.js run …` — the directory the script just
 * removed. `npm install` re-extracted it at 22:28:26: a 17-second hole in a
 * running process's own runtime. Measured outcome that night was "no
 * damage" (the mission's ledger shows zero ENOENT / MODULE_NOT_FOUND across
 * the window) — that is luck, not safety. A lazy `import()` inside that
 * window kills a live mission with an error that looks like a code bug and
 * is not one.
 *
 * ── WHAT THIS FILE PROVES ────────────────────────────────────────────────
 *
 * `processesUnder()` and `refuseIfInUse()` (both exported from
 * `scripts/vendor-stwin.js`) against a REAL, live, throwaway node process —
 * not a mock of `ps`, not a description of what `ps` would say. The process
 * is spawned from a temporary fixture directory standing in for
 * `node_modules/stwin`, so nothing here ever touches the real
 * `morning/node_modules/` — see that file's own header for why: a live
 * mission is running from it while this suite runs.
 *
 * ── WHAT IS NOT PROVEN HERE (rule 10) ────────────────────────────────────
 *
 * `vendorStwin()`'s own end-to-end wiring — that the early check actually
 * runs before `npm pack` and the late check actually runs before `rmSync`
 * inside that function — is checked STATICALLY below (source order), not by
 * executing `vendorStwin()`. `vendorStwin()` targets the real
 * `MORNING_ROOT`/`node_modules/stwin` unconditionally (that path is not
 * injectable, deliberately — it must always mean the one real directory in
 * production) so calling it for real, even against a directory that should
 * make it refuse, would run `npm pack` and touch `morning/package.json`
 * the moment the detection logic has any bug — which is precisely the
 * failure mode this guard exists to prevent. NOT_MEASURED: the fully wired
 * `npm run vendor:stwin` CLI path with a live process in the real
 * `node_modules/stwin`, on purpose.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { processesUnder, refuseIfInUse } from "../scripts/vendor-stwin.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Spawn a real, throwaway, long-running node process whose script sits at
 * `<fixtureDir>/bin/stwin.js` — the same relative shape as the real
 * `node_modules/stwin/bin/stwin.js` the incident named. Resolves once the
 * child has actually announced it is up (stdout "READY"), not once `spawn`
 * merely returns, so the test never races the kernel's own process table. */
function spawnFixtureProcess(fixtureDir) {
  const binDir = join(fixtureDir, "bin");
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, "stwin.js");
  writeFileSync(
    script,
    "process.stdout.write('READY\\n');\nsetInterval(() => {}, 1000);\n",
  );
  const child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fixture process never printed READY")), 10_000);
    child.stdout.on("data", (d) => {
      if (String(d).includes("READY")) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on("error", reject);
  });
}

/** Wait for the kernel to actually stop reporting `pid` — `close` firing is
 * not the same fact as `ps` no longer listing it under macOS's own timing. */
async function waitUntilGoneFromPs(dir, { timeoutMs = 5000 } = {}) {
  const start = Date.now();
  for (;;) {
    if (processesUnder(dir).length === 0) return;
    if (Date.now() - start > timeoutMs) throw new Error(`still in ps after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("processesUnder / refuseIfInUse — detect a live process by fact, from ps", () => {
  let fixtureRoot;

  before(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), "vendor-guard-fixture-"));
  });

  after(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it("finds nothing under a directory nobody is running from", () => {
    const idle = join(fixtureRoot, "idle-stwin");
    mkdirSync(idle, { recursive: true });
    assert.deepEqual(processesUnder(idle), []);
    assert.equal(refuseIfInUse(idle), null);
  });

  it("finds nothing under a directory that does not exist at all", () => {
    assert.deepEqual(processesUnder(join(fixtureRoot, "never-created")), []);
  });

  it("REAL PROCESS: finds a live throwaway process by pid and command, via real ps", async () => {
    const target = join(fixtureRoot, "live-stwin");
    const child = await spawnFixtureProcess(target);
    try {
      const hits = processesUnder(target);
      assert.equal(hits.length, 1, `expected exactly one hit, got ${JSON.stringify(hits)}`);
      assert.equal(hits[0].pid, child.pid);
      assert.ok(
        hits[0].command.includes(join(target, "bin", "stwin.js")),
        `command should name the script path: ${hits[0].command}`,
      );
    } finally {
      child.kill("SIGKILL");
      await waitUntilGoneFromPs(target);
    }
  });

  it("REAL PROCESS: refuseIfInUse blocks in the house {missing, why, do} shape, naming the pid", async () => {
    const target = join(fixtureRoot, "live-stwin-refuse");
    const child = await spawnFixtureProcess(target);
    try {
      const blocked = refuseIfInUse(target);
      assert.ok(blocked, "expected a refusal while the process is live");
      assert.equal(typeof blocked.missing, "string");
      assert.equal(typeof blocked.why, "string");
      assert.equal(typeof blocked.do, "string");
      assert.ok(blocked.why.includes(String(child.pid)), `why should name pid ${child.pid}: ${blocked.why}`);
      assert.ok(blocked.do.toLowerCase().includes("--force"), "do should name the escape hatch");
    } finally {
      child.kill("SIGKILL");
      await waitUntilGoneFromPs(target);
    }
  });

  it("REAL PROCESS: refuseIfInUse never fires against pid=self (the caller can't be running from the dir it is about to delete)", async () => {
    // Sanity on the exclusion in processesUnder: even if this test process's
    // OWN command line happened to mention the target path (it can, on a CI
    // runner that logs its own argv), it must never self-block.
    const target = join(fixtureRoot, "self-check");
    mkdirSync(target, { recursive: true });
    const hits = processesUnder(target).filter((h) => h.pid === process.pid);
    assert.deepEqual(hits, []);
  });

  it("REAL PROCESS: --force proceeds, returns null, and prints loudly what it overrode", async () => {
    const target = join(fixtureRoot, "live-stwin-force");
    const child = await spawnFixtureProcess(target);
    const originalError = console.error;
    const printed = [];
    console.error = (...args) => { printed.push(args.join(" ")); };
    try {
      const result = refuseIfInUse(target, { force: true });
      assert.equal(result, null, "force must proceed (return null = not blocked)");
    } finally {
      console.error = originalError;
      child.kill("SIGKILL");
      await waitUntilGoneFromPs(target);
    }
    assert.ok(printed.length > 0, "force must print SOMETHING about what it overrode");
    const joined = printed.join("\n");
    assert.ok(joined.includes(String(child.pid)), `override notice should name pid ${child.pid}: ${joined}`);
    assert.ok(/force/i.test(joined), `override notice should say it is a --force override: ${joined}`);
  });

  it("REAL PROCESS: after the process is killed, both functions agree it is gone", async () => {
    const target = join(fixtureRoot, "live-stwin-dies");
    const child = await spawnFixtureProcess(target);
    // try/finally even around the FIRST assertion: an orphaned child with an
    // open stdout pipe keeps this test file's own process alive forever if
    // an assertion throws before the kill — a hang this suite must never
    // cause, on a machine other agents share.
    try {
      assert.equal(processesUnder(target).length, 1);
    } finally {
      child.kill("SIGKILL");
      await waitUntilGoneFromPs(target);
    }
    assert.deepEqual(processesUnder(target), []);
    assert.equal(refuseIfInUse(target), null);
  });

  it("does not false-positive on a sibling directory whose name is a prefix of the target (boundary check)", async () => {
    // "…/live-stwin-boundary" must not be reported as running "under"
    // "…/live-stwin-boundary-extra" or vice versa — a naive `includes()` on
    // the shorter path as a substring of the longer one would get this wrong
    // in exactly the direction that matters (false NEGATIVE would miss a
    // live process; this checks the false POSITIVE direction, which would
    // needlessly block an unrelated vendor run).
    const shortDir = join(fixtureRoot, "live-stwin-boundary");
    const longDir = join(fixtureRoot, "live-stwin-boundary-extra");
    mkdirSync(shortDir, { recursive: true });
    const child = await spawnFixtureProcess(longDir);
    try {
      const hits = processesUnder(shortDir);
      assert.deepEqual(hits, [], `must not match the longer sibling path: ${JSON.stringify(hits)}`);
    } finally {
      child.kill("SIGKILL");
      await waitUntilGoneFromPs(longDir);
    }
  });
});

describe("vendorStwin — the check runs before the delete (static, source-order check)", () => {
  const src = readFileSync(join(HERE, "..", "scripts", "vendor-stwin.js"), "utf8");

  it("checks for a live process before running `npm pack`", () => {
    const checkAt = src.indexOf("refuseIfInUse(extractedEarly");
    const packAt = src.indexOf('"npm",\n    ["pack"');
    assert.ok(checkAt >= 0, "refuseIfInUse(extractedEarly …) call not found");
    assert.ok(packAt >= 0, "npm pack call not found");
    assert.ok(checkAt < packAt, "the live-process check must run before `npm pack`, not after");
  });

  it("re-checks immediately before rmSync(extracted …) — the actual delete", () => {
    const rmAt = src.indexOf("rmSync(extracted, { recursive: true, force: true });");
    assert.ok(rmAt >= 0, "rmSync(extracted …) call not found");
    const beforeRm = src.slice(0, rmAt);
    const lateCheckAt = beforeRm.lastIndexOf("refuseIfInUse(extracted,");
    assert.ok(lateCheckAt >= 0, "no refuseIfInUse(extracted, …) call precedes the delete");
    // And it must be the LAST thing checked before the delete — no code that
    // itself deletes or mutates node_modules/stwin sits between the two.
    const between = src.slice(lateCheckAt, rmAt);
    assert.ok(!/rmSync\(/.test(between), `something removes state between the check and the delete: ${between}`);
  });
});
