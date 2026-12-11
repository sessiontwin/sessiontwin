/**
 * `morning doctor --hosted` SAYS WHETHER THE PARTICIPANT CAN READ THE PLANE
 * TOKEN OUT OF /proc — MEASURED ON THE RUNNING PROCESS, NOT ASSUMED.
 *
 * Audit v2 (2026-10-20) F11, roadmap item 8. The worker image keeps the token
 * from the participant by starting its holders from execute-only binaries,
 * which the kernel marks non-dumpable. The verifier's second rejection: that
 * holds only while the host-global sysctl fs.suid_dumpable is not 1 (at 1, an
 * exec of an unreadable binary leaves the process dumpable), and a hosted
 * worker started any other way has a readable environ too — and nothing told
 * the operator which one the user was running. The README presented the closure
 * without its condition.
 *
 * The property itself is observable from inside the process: a non-dumpable
 * process's /proc entries belong to root. So the row reads the owner of
 * /proc/self/environ, and says pass only when that is root and this process
 * is not.
 *
 * Observables: the row's state for each owner (unit), the owner the kernel
 * actually gives a process started the recipe's way and the readable way
 * (Linux arm — the rule the row decides by, measured, both directions), and
 * that `morning doctor --hosted` prints the row at all (CLI).
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, chownSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
// uid 65534 must reach the probe binary; a 0700 TMPDIR made this a HARNESS failure (QA-34).
import { worldTraversableTmpdir } from "./helpers/world-traversable-tmp.mjs";
import { tokenEnvironCheck } from "../lib/hosted.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LINUX_PROC = process.platform === "linux" && existsSync("/proc/self/environ");

/** As uid 65534, through env, on a copy of node of `mode`: who owns /proc/self/environ? */
function environOwnerOnNode(mode) {
  const dir = mkdtempSync(join(worldTraversableTmpdir(), "environ-owner-"));
  try {
    chmodSync(dir, 0o755);
    const bin = join(dir, "node");
    copyFileSync(process.execPath, bin);
    chownSync(bin, 0, 0);
    chmodSync(bin, mode);
    const r = spawnSync("/usr/bin/env", [bin, "-e",
      `const fs = require("node:fs"); process.stdout.write(JSON.stringify({ ran: true, uid: process.getuid(), owner: fs.statSync("/proc/self/environ").uid }));`,
    ], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", cwd: dir, uid: 65534, gid: 65534 });
    let seen = null;
    try { seen = JSON.parse(r.stdout); } catch { seen = null; }
    assert.ok(seen?.ran, `HARNESS — the probe never ran (status ${r.status}, error ${r.error}): ${r.stdout} ${r.stderr}`);
    assert.equal(seen.uid, 65534, "HARNESS — the probe did not run as the unprivileged user");
    return seen;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("doctor --hosted says who can read the plane token", () => {
  test("pass only when the environ is root's and this process is not root; otherwise it says so, and why", () => {
    const linux = (uid, owner, sysctl = "0") => tokenEnvironCheck({ platform: "linux", uid, environOwner: () => owner, suidDumpable: () => sysctl });
    assert.equal(linux(1000, 0).state, "pass");
    const readable = linux(1000, 1000, "1");
    assert.equal(readable.state, "warn", "a readable environ was not reported");
    assert.match(readable.detail, /participant.*can read the plane token/);
    assert.match(readable.detail, /fs\.suid_dumpable=1/);
    assert.match(readable.fix, /deploy\/Dockerfile/);
    assert.match(readable.fix, /suid_dumpable/);
    assert.equal(linux(0, 0).state, "warn", "root reads every environ — that is not a pass");
    // Rule 11: the inputs that would turn the row into a pass by accident.
    assert.notEqual(linux(1000, undefined).state, "pass", "an owner that could not be read passed");
    assert.notEqual(linux(1000, Number.NaN).state, "pass", "a NaN owner passed");
    const unstat = tokenEnvironCheck({ platform: "linux", uid: 1000, environOwner: () => { throw Object.assign(new Error("x"), { code: "EACCES" }); }, suidDumpable: () => "0" });
    assert.equal(unstat.state, "skip", "an environ that could not be stat'd must say not measured");
    assert.equal(tokenEnvironCheck({ platform: "darwin" }).state, "skip", "no /proc is not measured, not passed");
    for (const c of [readable, unstat, linux(1000, 0)]) assert.equal(c.required, false, "the row must not fail doctor");
  });

  test("on Linux: the kernel gives a process the recipe's way a root-owned environ, and a readable one its own — the rule the row decides by", { skip: LINUX_PROC && process.getuid?.() === 0 ? false : "needs Linux /proc and root (to start the probe as another user) — NOT run here" }, () => {
    const control = environOwnerOnNode(0o755);
    assert.equal(control.owner, 65534, `CONTROL — a process on a readable node does not own its environ, so this arm cannot tell anything apart: ${JSON.stringify(control)}`);
    assert.equal(tokenEnvironCheck({ platform: "linux", uid: control.uid, environOwner: () => control.owner, suidDumpable: () => "0" }).state, "warn");
    const recipe = environOwnerOnNode(0o711);
    assert.equal(recipe.owner, 0, `a process on an execute-only node owns its environ — not non-dumpable on this kernel (fs.suid_dumpable=${existsSync("/proc/sys/fs/suid_dumpable") ? spawnSync("cat", ["/proc/sys/fs/suid_dumpable"], { encoding: "utf8" }).stdout.trim() : "?"}): ${JSON.stringify(recipe)}`);
    assert.equal(tokenEnvironCheck({ platform: "linux", uid: recipe.uid, environOwner: () => recipe.owner, suidDumpable: () => "0" }).state, "pass");
  });

  test("the CLI prints the row", () => {
    const home = mkdtempSync(join(tmpdir(), "doctor-hosted-environ-"));
    try {
      mkdirSync(join(home, "morning"), { mode: 0o700 });
      const r = spawnSync(process.execPath, [join(ROOT, "bin", "morning.js"), "doctor", "--hosted", "--repo", home], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          MORNING_HOME: join(home, "morning"),
          MORNING_HOSTED: "1",
          MORNING_CREDENTIAL_STORE: "file",
          SESSIONTWIN_WORKER_TOKEN: "stsa_doctor_environ_fixture_0123456789",
          MORNING_API_BASE: "http://127.0.0.1:9/api/functions",
          MORNING_CLOUD_TIMEOUT_MS: "500",
          MORNING_DOCTOR_NO_NETWORK: "1",
        },
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.equal(r.error, undefined, `HARNESS — the CLI never ran: ${r.error}`);
      assert.equal(typeof r.status, "number", `HARNESS — the CLI did not exit: ${JSON.stringify(r)}`);
      assert.match(r.stdout, /Plane credential/, `HARNESS — this was not doctor --hosted: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /^. Plane token in \/proc — /m, `doctor --hosted does not say who can read the token:\n${r.stdout}`);
      assert.ok(!r.stdout.includes("doctor_environ_fixture"), "doctor printed the token");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
