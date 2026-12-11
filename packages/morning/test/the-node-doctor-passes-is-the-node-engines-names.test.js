// The Node `morning doctor` passes is the Node `engines` names.
//
// CTO decision, 2026-10-21: Node 18 and 20 are end-of-life, so package.json
// `engines.node` is ">=22" and the CI matrix runs 22 and 24. That is a claim
// in package.json; what a founder's machine is actually told is `morning
// doctor`, and doctor checked a hard-coded "Node 18+" (`/^v(1[89]|[2-9]\d)/`).
// Raising the floor in one place left the other passing Node 18, 19, 20 and
// 21: an engines claim nothing on their machine enforces. So doctor reads its
// floor from package.json, and this file holds the two — and the advice watch
// prints when that check fails — to one number.
//
// The observable that separates a wired floor from a hard-coded one: the
// verdict doctor gives a Node one major below the floor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { NODE_FLOOR, NODE_CHECK, nodeMeetsFloor, doctor } from "../lib/doctor.js";
import { doctorWatchFailure } from "../lib/watch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING_BIN = join(ROOT, "bin", "morning.js");
const BELOW = `v${NODE_FLOOR - 1}.7.3`;
const AT = `v${NODE_FLOOR}.0.0`;

/**
 * Run `fn` while this process reports `version` as its Node. `process.version`
 * is a configurable own property, so this is the very value doctor() reads,
 * restored exactly afterwards.
 */
function asNode(version, fn) {
  const real = Object.getOwnPropertyDescriptor(process, "version");
  Object.defineProperty(process, "version", { ...real, value: version });
  try {
    assert.equal(process.version, version, "harness failure: process.version could not be set, so nothing below measures doctor");
    return fn();
  } finally {
    Object.defineProperty(process, "version", real);
  }
}
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));

test("engines.node is the CTO's floor, and the lockfile records the same one", () => {
  assert.equal(pkg.engines?.node, ">=22");
  assert.equal(lock.packages?.[""]?.engines?.node, pkg.engines.node, "package-lock.json's root engines disagrees with package.json");
});

test("doctor's floor is read from engines.node, not written beside it", () => {
  assert.equal(NODE_FLOOR, Number(/^>=\s*(\d+)$/.exec(pkg.engines.node)[1]));
  assert.equal(NODE_CHECK, `Node ${NODE_FLOOR}+`);
});

test("one major below the floor fails; the floor and above pass; a version it cannot read fails", () => {
  // Hard-coded at the CTO's numbers too, so a floor read as NaN or 0 cannot pass this file.
  for (const v of ["v18.20.8", "v20.20.2", "v21.7.3", `v${NODE_FLOOR - 1}.99.99`]) assert.equal(nodeMeetsFloor(v), false, v);
  for (const v of ["v22.0.0", "v22.22.0", "v24.1.0", "v100.0.0", `v${NODE_FLOOR}.0.0`]) assert.equal(nodeMeetsFloor(v), true, v);
  for (const v of ["", "22", "vX", undefined, null]) assert.equal(nodeMeetsFloor(v), false, String(v));
});

test("the check doctor runs is that check, judged on this process's Node", () => {
  const d = doctor(process.cwd(), { buildGraph: false, probeVersions: false, checkDisk: false });
  const c = d.checks.find((x) => x.name === NODE_CHECK);
  assert.ok(c, `doctor has no ${NODE_CHECK} check: ${d.checks.map((x) => x.name).join(", ")}`);
  assert.equal(c.ok, nodeMeetsFloor(process.version));
  assert.equal(c.detail, process.version);
});

// The test above cannot tell a wired check from a disconnected one: on the
// Node this suite runs on (22, 24), the hard-coded `/^v(1[89]|[2-9]\d)/` and
// the floor agree. Measured: doctor() rewritten to that regex, keeping the
// NODE_CHECK name, left the whole suite green while `morning doctor` on Node 21
// printed "✓ Node 22+ — v21.7.3". So the verdict is taken on a Node one major
// below the floor, which is the only input where the two differ.
test("doctor() fails the Node check on a Node one major below the floor, and passes it at the floor", () => {
  for (const [version, ok] of [[BELOW, false], ["v18.20.8", false], [AT, true]]) {
    const c = asNode(version, () =>
      doctor(process.cwd(), { buildGraph: false, probeVersions: false, checkDisk: false })
        .checks.find((x) => x.name === NODE_CHECK));
    assert.ok(c, `doctor has no ${NODE_CHECK} check on ${version}`);
    assert.equal(c.detail, version, `doctor judged a Node other than the one this process reports (${version})`);
    assert.equal(c.ok, ok, `doctor's ${NODE_CHECK} check said ok=${c.ok} on ${version}`);
  }
});

// The layer a founder sees: the CLI line, and the exit code. Node is spoofed
// with --import before morning's own code loads, so the CLI is the real one.
test("`morning doctor` on a Node below the floor prints ✗ for it and exits 1", () => {
  const home = mkdtempSync(join(tmpdir(), "morning-node-floor-home-"));
  const repo = mkdtempSync(join(tmpdir(), "morning-node-floor-repo-"));
  try {
    const spoof = `data:text/javascript,Object.defineProperty(process,"version",{value:${JSON.stringify(BELOW)},configurable:true,enumerable:true,writable:false})`;
    const r = spawnSync(process.execPath, ["--import", spoof, MORNING_BIN, "doctor"], {
      cwd: repo,
      encoding: "utf8",
      timeout: 90_000,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        HOME: home,
        MORNING_CREDENTIAL_STORE: "file",
        MORNING_DOCTOR_NO_NETWORK: "1",
        NO_COLOR: "1",
      },
    });
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.equal(r.error, undefined, `harness failure: morning doctor did not start: ${r.error}`);
    assert.equal(r.signal, null, `harness failure: morning doctor was killed (${r.signal}):\n${out}`);
    const line = out.split("\n").find((l) => l.includes(`${NODE_CHECK} — `));
    assert.ok(line, `harness failure: morning doctor printed no ${NODE_CHECK} line, so it never reached its checks:\n${out}`);
    assert.ok(line.endsWith(BELOW), `harness failure: the spoofed Node never reached doctor (${line}), so this measured the real one`);
    assert.equal(line, `✗ ${NODE_CHECK} — ${BELOW}`, "morning doctor passed a Node below the floor engines names");
    assert.equal(r.status, 1, `morning doctor exited ${r.status} with its Node check failed:\n${out}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a failed Node check tells watch what to install, at the floor doctor holds", () => {
  const f = doctorWatchFailure({ checks: [{ name: NODE_CHECK, ok: false, detail: "v20.20.2" }] });
  assert.equal(f.blocked.missing, NODE_CHECK);
  assert.match(f.blocked.do, new RegExp(`Install Node ${NODE_FLOOR}\\+`), "the remedy is the generic fallback, or names another floor");
});
