// The host identity that decides whether a lock holder's pid is ours was
// COMPUTED on Linux, not read.
//
// `src/log.js` built `HOST_ID` by running `sysctl -n kern.boottime`, which exists
// on macOS and not on Linux. So on Linux every process importing the module
// printed `sysctl: cannot stat /proc/sys/kern/boottime` to stderr, and then fell
// back to `floor(Date.now()/1000 - os.uptime())` — two clocks read microseconds
// apart, floored. Most seconds they agree. At a second boundary they differ by
// one, and `breakIfStale` compares `holder.host === HOST_ID` to decide whether a
// pid may be asked at all: a holder whose string is off by one is FOREIGN, its
// live pid is never checked, and its lock is broken on age alone — a stale-lock
// steal against a live writer, the 2026-08-25 lock incident class.
//
// The kernel publishes the boot time once, as `btime` in /proc/stat. A read of
// that number is the same in every process; a computation is not. These tests
// drive the two apart on purpose, because on a quiet machine they agree so
// often that "HOST_ID equals btime" alone would stay green through the exact
// regression it is meant to catch — the skewed-clock test below is the one that
// can only pass if the value was READ.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { bootIdentity, HOST_ID, HOST_BOOT_SOURCE } from "../../src/log.js";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const LOG_JS = pathToFileURL(resolve("src/log.js")).href;
const LINUX = process.platform === "linux";

/** The kernel's own answer, read by the test and not by the product. */
function btimeFromProcStat() {
  const m = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"));
  assert.ok(m, "harness failure - this Linux box has no btime line in /proc/stat");
  return m[1];
}

/** A recorder for the dependencies `bootIdentity` may or may not touch. */
function probe({ platform, procStat = null, sysctl = null, computed = 1_700_000_001 }) {
  const calls = { readFile: [], exec: [], warn: [] };
  const deps = {
    platform,
    readFile(p, enc) { calls.readFile.push([p, enc]); if (procStat === null) throw new Error("ENOENT"); return procStat; },
    exec(cmd, args) { calls.exec.push([cmd, args]); if (sysctl === null) throw new Error("ENOENT"); return sysctl; },
    // The computed formula is floor(now/1000 - uptime): choose inputs so its
    // answer is one second AWAY from the read answer, which is the exact
    // disagreement the lock cannot afford.
    now: () => computed * 1000 + 999, uptime: () => 0,
    warn(m) { calls.warn.push(m); },
  };
  return { deps, calls };
}

describe("bootIdentity reads the platform's published boot time and never computes one it could read", () => {

  test("linux: the btime line of /proc/stat is the answer, and sysctl is never spawned", () => {
    const { deps, calls } = probe({ platform: "linux", procStat: "cpu  1 2 3\nbtime 1700000000\nprocesses 9\n" });
    const id = bootIdentity(deps);
    assert.deepEqual(id, { boot: "1700000000", source: "proc-stat" },
      "the read answer is 1700000000 and the computed one is 1700000001 - a computed path shows here");
    assert.deepEqual(calls.readFile, [["/proc/stat", "utf8"]]);
    assert.deepEqual(calls.exec, [], "Linux has no kern.boottime sysctl; spawning it is where the stderr noise came from");
    assert.deepEqual(calls.warn, [], "a read identity is not a degraded one and must not warn");
  });

  test("linux without a readable /proc/stat: computed, said once, and still no sysctl", () => {
    const { deps, calls } = probe({ platform: "linux", procStat: null });
    const id = bootIdentity(deps);
    assert.equal(id.source, "computed");
    assert.equal(id.boot, "1700000001", "the fallback is the floor of now/1000 - uptime");
    assert.deepEqual(calls.exec, [], "the fallback must not try a tool this platform does not have");
    assert.equal(calls.warn.length, 1, "a computed identity is weaker and must be said exactly once");
    assert.match(calls.warn[0], /\/proc\/stat/, "the warning must name the source that gave no answer");
    assert.match(calls.warn[0], /1700000001/, "the warning must carry the value it fell back to");
  });

  test("linux: a /proc/stat with no btime line is the same as no /proc/stat", () => {
    const { deps, calls } = probe({ platform: "linux", procStat: "cpu  1 2 3\nprocesses 9\n" });
    assert.equal(bootIdentity(deps).source, "computed");
    assert.equal(calls.warn.length, 1);
  });

  test("darwin: sysctl -n kern.boottime, byte-for-byte, and /proc/stat is never read", () => {
    const { deps, calls } = probe({ platform: "darwin", sysctl: "{ sec = 1700000000, usec = 0 } Tue Nov 14 22:13:20 2023\n" });
    const id = bootIdentity(deps);
    assert.deepEqual(id, { boot: "{ sec = 1700000000, usec = 0 } Tue Nov 14 22:13:20 2023", source: "sysctl" });
    assert.deepEqual(calls.exec, [["sysctl", ["-n", "kern.boottime"]]]);
    assert.deepEqual(calls.readFile, [], "macOS has no /proc");
    assert.deepEqual(calls.warn, []);
  });

  test("darwin without a sysctl answer: computed, and said once", () => {
    const { deps, calls } = probe({ platform: "darwin", sysctl: null });
    const id = bootIdentity(deps);
    assert.deepEqual(id, { boot: "1700000001", source: "computed" });
    assert.equal(calls.warn.length, 1);
    assert.match(calls.warn[0], /sysctl/);
  });
});

describe("HOST_ID on this machine is the kernel's boot time, read", { skip: !LINUX && "the read source under test is /proc/stat" }, () => {

  test("HOST_ID is hostname#btime, and the module says it was read from /proc/stat", () => {
    assert.equal(HOST_ID, `${hostname()}#${btimeFromProcStat()}`);
    assert.equal(HOST_BOOT_SOURCE, "proc-stat");
  });

  test("two processes agree, and neither prints anything to stderr while importing log.js", () => {
    const seen = [];
    for (let i = 0; i < 2; i++) {
      const r = must(process.execPath, ["-e", `import(${JSON.stringify(LOG_JS)}).then((m) => console.log(m.HOST_ID))`],
        { stdio: ["ignore", "pipe", "pipe"] }, { what: "a child importing src/log.js" });
      assert.equal(r.stderr, "",
        "importing the ledger module must be silent - `sysctl: cannot stat /proc/sys/kern/boottime` was printed once per process");
      seen.push(r.stdout.trim());
    }
    assert.equal(seen[0], `${hostname()}#${btimeFromProcStat()}`, "the child did not print a host identity");
    assert.equal(seen[0], seen[1], "two processes on one boot disagree about which boot they are on");
  });

  test("a process whose clock is 100s fast still reports the boot the kernel published", () => {
    // THE test that separates a read from a computation. A computed identity is
    // floor(now/1000 - uptime); skewing Date.now by +100s before log.js loads
    // moves that answer by 100 and moves /proc/stat by nothing. On an unskewed
    // process the two agree nearly every second, which is why every assertion
    // above would stay green through the regression this file exists to catch.
    const dir = scratch("stwin-skewed-clock-");
    const preload = join(dir, "skew.cjs");
    writeFileSync(preload, "const real = Date.now; Date.now = () => real() + 100_000;\n");
    const expected = `${hostname()}#${btimeFromProcStat()}`;

    const r = must(process.execPath, ["-r", preload, "-e",
        `import(${JSON.stringify(LOG_JS)}).then((m) => console.log(m.HOST_ID))`],
      { stdio: ["ignore", "pipe", "pipe"] }, { what: "a child importing src/log.js under a skewed clock" });
    assert.equal(r.stdout.trim(), expected,
      "HOST_ID moved with the process clock: it was computed from Date.now and uptime, not read from the kernel");

    // Rule 13, applied to the instrument: prove the skew REACHES the computed
    // path, so that "the value did not move" above is evidence about the source
    // and not about a preload that never took effect. The same child, the same
    // preload, the computed path forced by a /proc/stat that will not read.
    const c = must(process.execPath, ["-r", preload, "-e",
        `import(${JSON.stringify(LOG_JS)}).then((m) => console.log(m.bootIdentity({ platform: "linux", readFile() { throw new Error("forced"); }, warn() {} }).boot))`],
      { stdio: ["ignore", "pipe", "pipe"] }, { what: "the computed path under the same skewed clock" });
    const computed = Number(c.stdout.trim());
    const btime = Number(btimeFromProcStat());
    assert.ok(computed >= btime + 99 && computed <= btime + 101,
      `the control did not move: computed ${computed} vs btime ${btime} - the skew never reached the process, and the assertion above is vacuous`);
  });
});
